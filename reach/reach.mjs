// Bloodink reaches out first.
// Runs on a schedule. Each run decides, by T's own settings in Bloodink
// (how often, daily limit, quiet hours, time away, topics), whether he writes
// to her now. If he does, his message goes into the outbox document beside
// her sync document (never into her chats) and her phone gets a notification.
// Logs say only what was decided, never anything from her chats.
import webpush from 'web-push';

const DEFAULT_MODEL='deepseek/deepseek-v3.2';
const FREQ={rarely:{perDay:0.4,gapH:30},sometimes:{perDay:1,gapH:10},often:{perDay:2.5,gapH:4}};
const FORCE=process.env.FORCE==='true';
const CHECK=process.env.CHECK==='true';  // only report whether her memories describe his character; writes and sends nothing

function done(msg){console.log(msg);process.exit(0);}
if(!process.env.BLOODINK_CODE)done('Waiting for setup: add the BLOODINK_CODE (or BLOOD_INK) secret.');
let code;
try{code=JSON.parse(Buffer.from(process.env.BLOODINK_CODE.trim(),'base64').toString('utf8'));}
catch(_){done('The setup code secret could not be read. Copy it again from Bloodink.');}
if(!code.p||!code.fk||!code.s||!code.or)done('The setup code secret is missing parts. Copy it again from Bloodink.');

// ── Firestore over REST ──
const base=(process.env.REACH_TEST_FS||'https://firestore.googleapis.com/v1/')+`projects/${encodeURIComponent(code.p)}/databases/(default)/documents/bloodink_sync/`;
function fromV(v){
  if(!v)return null;
  if('stringValue' in v)return v.stringValue;
  if('integerValue' in v)return Number(v.integerValue);
  if('doubleValue' in v)return v.doubleValue;
  if('booleanValue' in v)return v.booleanValue;
  if('nullValue' in v)return null;
  if('timestampValue' in v)return Date.parse(v.timestampValue);
  if('arrayValue' in v)return (v.arrayValue.values||[]).map(fromV);
  if('mapValue' in v)return fromFields(v.mapValue.fields||{});
  return null;
}
function fromFields(f){const o={};for(const k in f)o[k]=fromV(f[k]);return o;}
function toV(x){
  if(x===null||x===undefined)return{nullValue:null};
  if(typeof x==='boolean')return{booleanValue:x};
  if(typeof x==='number')return Number.isInteger(x)?{integerValue:String(x)}:{doubleValue:x};
  if(typeof x==='string')return{stringValue:x};
  if(Array.isArray(x))return{arrayValue:{values:x.map(toV)}};
  return{mapValue:{fields:toFields(x)}};
}
function toFields(o){const f={};for(const k in o)f[k]=toV(o[k]);return f;}
async function getDoc(id){
  const r=await fetch(base+encodeURIComponent(id)+'?key='+encodeURIComponent(code.fk));
  if(r.status===404)return null;
  if(!r.ok)throw new Error('Firebase read '+r.status+' '+(await r.text()).slice(0,200));
  return fromFields((await r.json()).fields||{});
}
async function patchDoc(id,fields,mask){
  const q=mask.map(m=>'updateMask.fieldPaths='+encodeURIComponent(m)).join('&');
  const r=await fetch(base+encodeURIComponent(id)+'?key='+encodeURIComponent(code.fk)+'&'+q,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({fields:toFields(fields)})});
  if(!r.ok)throw new Error('Firebase write '+r.status+' '+(await r.text()).slice(0,200));
}

// ── Time helpers ──
function localMinutes(tz,d=new Date()){
  try{const p=new Intl.DateTimeFormat('en-GB',{timeZone:tz||'America/Toronto',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(d);
    return parseInt(p.find(x=>x.type==='hour').value)*60+parseInt(p.find(x=>x.type==='minute').value);}
  catch(_){return d.getUTCHours()*60+d.getUTCMinutes();}
}
const hm=s=>{const m=/^(\d{1,2}):(\d{2})/.exec(String(s||''));return m?parseInt(m[1])*60+parseInt(m[2]):null;};
function inQuiet(now,from,to){if(from===null||to===null||from===to)return false;return from<to?(now>=from&&now<to):(now>=from||now<to);}
function quietLen(from,to){if(from===null||to===null||from===to)return 0;return from<to?to-from:1440-from+to;}
function gapWords(ms){const h=ms/3600000;if(h<1.5)return 'about an hour';if(h<20)return `about ${Math.round(h)} hours`;const d=Math.round(h/24);return d<=1?'about a day':`about ${d} days`;}

// A reply that mostly repeats words she or the app wrote is an echo, never his own message.
function echoOf(text,sources){
  const w=x=>String(x||'').toLowerCase().replace(/[^a-z0-9'\s]/g,' ').split(/\s+/).filter(Boolean);
  const tw=w(text);if(!tw.length)return true;
  const n=Math.min(6,tw.length),grams=new Set();
  for(let i=0;i+n<=tw.length;i++)grams.add(tw.slice(i,i+n).join(' '));
  for(const src of sources){
    const sw=w(src);if(sw.length<n)continue;
    const sg=new Set();for(let i=0;i+n<=sw.length;i++)sg.add(sw.slice(i,i+n).join(' '));
    let hit=0;grams.forEach(g=>{if(sg.has(g))hit++;});
    if(hit/grams.size>=0.3)return true;
  }
  return false;
}

// The character he writes as, read from her memories (read only). Sephy and Sephtis are one name.
function charAliases(name){const n=String(name||'').trim().toLowerCase();if(!n)return [];if(n==='sephy'||n==='sephtis')return ['sephy','sephtis'];return [n];}
function charMems(mems,aliases){
  if(!aliases.length)return [];
  const re=new RegExp('\\b('+aliases.map(a=>a.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|')+')\\b','i');
  const rank=m=>(m.pinned?0:1)*10+({high:0,medium:1,low:2}[m.priority]??1);
  const hit=mems.filter(m=>m&&!m.archived&&re.test(`${m.name||''} ${(m.keywords||[]).join(' ')} ${m.content||''}`)).sort((a,b)=>rank(a)-rank(b));
  const out=[];let len=0;for(const m of hit){const t=String(m.content||'');if(len+t.length>12000)continue;out.push(m);len+=t.length;}
  return out;
}

// ── Decide ──
const cfgId=code.s+'__reach',outId=code.s+'__outbox';
const cfg=await getDoc(cfgId);
if(!cfg)done('Bloodink has not saved its reach-out settings yet.');
// Take back any earlier message of his that only echoed her words.
{
  const box=await getDoc(code.s+'__outbox')||{},all=box.items||[];
  if(all.length){
    const sd=await getDoc(code.s),sc=(sd&&sd.chats)||[];
    const herWords=()=>{return [...sc.flatMap(c=>(c.messages||[]).filter(m=>m&&!m.reachedOut).slice(-80).map(m=>m.content)),cfg.systemPrompt||'',...((sd&&sd.memories)||[]).map(m=>m&&m.content)];};
    const words=herWords();
    // The test message of Dec 16, 2026 at 13:09 UTC repeated words it was given; it is always taken back.
    const bad=all.filter(x=>x&&x.content&&((x.at>=1797426540000&&x.at<=1797426630000)||echoOf(x.content,words))).map(x=>x.id);
    if(bad.length){
      await patchDoc(code.s+'__outbox',{items:all.filter(x=>!bad.includes(x.id))},['items']);
      cfg.revoked=[...new Set([...(cfg.revoked||[]),...bad])].slice(-50);
      await patchDoc(code.s+'__reach',{revoked:cfg.revoked},['revoked']);
      console.log('Took back '+bad.length+' earlier message(s) that only echoed her words.');
    }
  }
}
const set0={...(cfg.settings||{})};
if(CHECK){const sd=await getDoc(code.s);const n=charMems(((sd&&sd.memories)||[]),charAliases(set0.charName||'Sephy')).length;done(n?`Check: ${n} of her memories describe him, so he can write in character from them.`:'Check: none of her memories mention him by name.');}
const set={charName:'Sephy',on:true,freq:'sometimes',cap:2,away:3,quietFrom:'23:00',quietTo:'09:00',showWords:false,model:'',topics:[],...(cfg.settings||{})};
const subs=Object.entries(cfg.subs||{}).filter(([,s])=>s&&s.endpoint&&s.keys);
if(!set.on)done('Off: reaching out is switched off in Bloodink.');
if(!subs.length||!cfg.vapid?.pub||!cfg.vapid?.priv)done('No phone has buzz turned on yet.');
const topics=(set.topics||[]).filter(t=>t&&t.on&&t.t).map(t=>t.t);
if(!topics.length)done('No topics ticked.');

const now=Date.now();
const outbox=await getDoc(outId)||{};
const items=(outbox.items||[]).filter(x=>x&&x.at&&now-x.at<14*86400000);
const times=[...items.map(x=>x.at),...(cfg.localReaches||[])].filter(Boolean).sort((a,b)=>a-b);
const lastActive=cfg.lastActive||0;
const f=FREQ[set.freq]||FREQ.sometimes;
const qFrom=hm(set.quietFrom),qTo=hm(set.quietTo);
if(!FORCE){
  if(inQuiet(localMinutes(cfg.tz),qFrom,qTo))done('Skipped: quiet hours.');
  if(now-lastActive<(parseFloat(set.away)||3)*3600000)done('Skipped: she was here recently.');
  if(items.some(x=>x.at>lastActive))done('Skipped: his last message is still waiting for her.');
  if(times.filter(t=>now-t<86400000).length>=(parseInt(set.cap)||2))done('Skipped: daily limit reached.');
  if(times.length&&now-times[times.length-1]<f.gapH*3600000)done('Skipped: too soon since the last one.');
  const waking=Math.max(4,24-quietLen(qFrom,qTo)/60);
  const p=Math.min(0.9,f.perDay/waking*1.8);
  if(Math.random()>=p)done('Skipped: not this time (chance '+p.toFixed(2)+').');
}

// ── Write his message ──
const data=await getDoc(code.s);
const chats=(data&&data.chats)||[];
const byTime=l=>l.slice().sort((a,b)=>(b.updatedAt||b.createdAt||0)-(a.updatedAt||a.createdAt||0))[0];
// His messages go into their shared journal, a conversation of its own, so her other chats stay as they are.
const chat=chats.find(c=>c.id==='bloodink-journal')||{id:'bloodink-journal',messages:[]};
const hist=(chat.messages||[]).filter(m=>m&&!m.failed&&String(m.content||'').trim());
const lastUser=[...hist].reverse().find(m=>m.role==='user')||{content:''};
const persona=String(set.persona||'').trim();
const charName=String(set.charName||'').trim();
const cMems=persona?[]:charMems((data.memories||[]),charAliases(charName));
const norm=t=>String(t||'').toLowerCase().trim(),probe=norm(lastUser.content+' '+persona.slice(0,4000));
const mems=(data.memories||[]).filter(x=>x&&!x.archived);
const pinned=mems.filter(x=>x.pinned),matched=mems.filter(x=>!x.pinned&&(x.keywords||[]).map(norm).some(k=>k&&probe.includes(k)));
matched.sort((a,b)=>({high:0,medium:1,low:2}[a.priority]??1)-({high:0,medium:1,low:2}[b.priority]??1));
const useMems=[...pinned,...matched.slice(0,Math.max(0,(cfg.maxMemories||3)-pinned.length))].filter(m=>!cMems.includes(m));

const pick=topics.slice().sort(()=>Math.random()-0.5).slice(0,topics.length>1&&Math.random()<0.4?2:1);
const away=now-(lastActive||chat.updatedAt||now);
const when=new Date().toLocaleString('en-US',{timeZone:cfg.tz||'America/Toronto',weekday:'long',hour:'numeric',minute:'2-digit'});
const note=`[This note is from the Bloodink app, not from her. She has not written anything. Never quote this note, repeat her earlier messages, or answer this as if she wrote it.]\nShe hasn't written to you for ${gapWords(away)}. It's ${when} where she is. You're reaching out to her first, on your own, because you want to: she hasn't said anything yet. Let this message come from ${pick.join(' and ').toLowerCase()}. Write it the way you'd reach for her unprompted, one message in your own voice. This goes into your shared journal with her, a conversation of its own apart from her stories, so don't continue a story scene here; if earlier journal entries are above, you can pick up from them. ${pick.some(t=>/poem|poetry|letter/i.test(t))?'If it is a poem or a letter, let it have the shape of one, and keep it something she can read in a minute.':'Keep it a message she could read in a breath or two.'} Don't make her explain where she's been.`;
const rpRules=`You are this character. Write in first person, fully in character, in his own voice, the way he would reach for her. Never step out of character, never mention being an AI, an app, or Bloodink, and never describe yourself from the outside.`;
const msgs=[{role:'system',content:cMems.length?`You are ${charName}. Everything below is what she has saved about you, your world and the two of you, in her own memories.\n\n${cMems.map(m=>`## ${m.name}\n${m.content}`).join('\n\n---\n\n')}\n\n---\n${rpRules}`:persona?`${persona}\n\n---\nYou are this character. Write in first person, fully in character, in his own voice, the way he would reach for her. Never step out of character, never mention being an AI, an app, or Bloodink, and never describe yourself from the outside.`:(cfg.systemPrompt||'You are Bloodink.')}];
if(useMems.length)msgs.push({role:'system',content:`[MEMORIES]\n\n${useMems.map(m=>`## ${m.name}\n${m.content}`).join('\n\n---\n\n')}`});
hist.filter(m=>m.isSynthesis).slice(-1).concat(hist.filter(m=>!m.isSynthesis).slice(-16))
  .forEach(m=>msgs.push({role:m.role==='user'?'user':'assistant',content:String(m.content||'').slice(0,2500)}));
msgs.push({role:'user',content:note});

const model=String(set.model||'').trim()||DEFAULT_MODEL;
async function ask(){
  const r=await fetch(process.env.REACH_TEST_OR||'https://openrouter.ai/api/v1/chat/completions',{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+code.or,'HTTP-Referer':'https://tee818.github.io/Bloodink/','X-Title':'Bloodink'},
    body:JSON.stringify({model,messages:msgs,temperature:Math.min(1.2,cfg.temperature||1),max_tokens:700})});
  const d=await r.json().catch(()=>({}));
  if(!r.ok)throw new Error('OpenRouter '+r.status+': '+String(d.error?.message||'').slice(0,200));
  return String(d.choices?.[0]?.message?.content||'').trim();
}
let text='';
try{text=await ask();}catch(e){console.log('First try failed: '+e.message);await new Promise(r=>setTimeout(r,8000));text=await ask();}
const echoSrc=[...chats.flatMap(c=>(c.messages||[]).filter(m=>m&&!m.reachedOut).slice(-80).map(m=>m.content)),...hist.filter(m=>m.role==='user').map(m=>m.content),note,cfg.systemPrompt||'',persona,...cMems.map(m=>m.content),...useMems.map(m=>m.content)];
if(text&&echoOf(text,echoSrc)){console.log('The reply only echoed her words or the note, so it was thrown away. Trying once more.');text=await ask().catch(()=>'');}
if(text&&echoOf(text,echoSrc)){console.log('The second reply echoed too. Nothing sent.');process.exit(0);}
if(!text){console.log('The model sent back nothing. Nothing sent.');process.exit(1);}

const id='r'+now.toString(36);
await patchDoc(outId,{items:[...items.slice(-19),{id,chatId:chat.id,content:text,model,at:now}]},['items']);

// ── Buzz her phone ──
webpush.setVapidDetails('https://tee818.github.io/Bloodink/',cfg.vapid.pub,cfg.vapid.priv);
const preview=set.showWords?(text.length>150?text.slice(0,147).trimEnd()+'…':text):'Bloodink wrote to you 🖤';
const payload=JSON.stringify({title:'Bloodink',body:preview,url:'./?reach=1'});
let sent=0;const dead=[];
for(const [dev,s] of subs){
  try{await webpush.sendNotification({endpoint:s.endpoint,keys:s.keys},payload,{TTL:6*3600,urgency:'normal'});sent++;}
  catch(e){if(e.statusCode===404||e.statusCode===410)dead.push(dev);else console.log('A device could not be reached ('+(e.statusCode||e.message)+').');}
}
if(dead.length){try{await patchDoc(cfgId,{},dead.map(d=>'subs.'+d));}catch(_){}}
console.log(`Sent: he wrote to her (${model}) and ${sent} device(s) were notified${dead.length?`, ${dead.length} old device(s) removed`:''}.`);
