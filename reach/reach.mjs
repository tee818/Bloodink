// Bloodink reaches out first.
// Runs on a schedule. Each run decides, by T's own settings in Bloodink
// (how often, daily limit, quiet hours, time away, topics), whether he writes
// to her now. If he does, his message goes into the outbox document beside
// her sync document (never into her chats) and her phone gets a notification.
// Logs say only what was decided, never anything from her chats.
import webpush from 'web-push';
import crypto from 'crypto';

const DEFAULT_MODEL='deepseek/deepseek-v3.2';
const FREQ={rarely:{perDay:0.4,gapH:30},sometimes:{perDay:1,gapH:10},often:{perDay:2.5,gapH:4}};
const FORCE=process.env.FORCE==='true';
const CHECK=process.env.CHECK==='true';  // only report whether her memories describe his character; writes and sends nothing
const SEED=process.env.SEED==='true';
const SEED_LOOKS=process.env.SEED_LOOKS==='true';
const ADD_SEALED=String(process.env.ADD_SEALED||'').trim(); // memories for his journal bank, sealed to her device key so the public log can't read them // copy only her memories about how he looks and speaks, plus an optional note of hers (ADD_MEM)    // copy her memories about him into his own journal memory bank (her memories stay exactly as they are)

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
// The journal opens a new entry each day; talk until 4 AM still belongs to the day before.
function dayKey(tz,t=Date.now()){try{return new Intl.DateTimeFormat('en-CA',{timeZone:tz||'America/Toronto',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(t-4*3600000)).replace(/-/g,'');}catch(_){return new Date(t-4*3600000).toISOString().slice(0,10).replace(/-/g,'');}}
async function journalEntries(sd){
  const jd=await getDoc(code.s+'__journal').catch(()=>null);
  const fromDoc=Object.entries((jd&&jd.e)||{}).filter(([,c])=>c&&Array.isArray(c.messages)).sort((a,b)=>(a[0]==='first'?'0':a[0]).localeCompare(b[0]==='first'?'0':b[0])).map(([,c])=>c);
  // Newer Bloodink keeps each day in a document of its own, one field per message. Join those in (read only).
  const byKey=new Map(Object.entries((jd&&jd.e)||{}).filter(([,c])=>c&&Array.isArray(c.messages)));
  const idx=await getDoc(code.s+'__jdays').catch(()=>null);
  const keys=Object.keys((idx&&idx.days)||{}).filter(k=>/^(d\d{8}|first)$/.test(k)).sort((a,b)=>(a==='first'?'0':a).localeCompare(b==='first'?'0':b)).slice(-3);
  for(const k of keys){const d=await getDoc(code.s+'__jday__'+k).catch(()=>null);if(!d||!d.m)continue;
    const gone=new Set(Object.values(d.g||{}).map(String));
    const msgs=Object.values(d.m).filter(m=>m&&m.mid&&!gone.has(m.mid)).sort((x,y)=>(x._t||0)-(y._t||0)||(x._i||0)-(y._i||0));
    const old=byKey.get(k),seen=new Set(msgs.map(m=>(m.role||'')+'|'+String(m.content||'')));
    const extra=old?old.messages.filter(m=>m&&!seen.has((m.role||'')+'|'+String(m.content||''))&&!(m.mid&&gone.has(m.mid))):[];
    byKey.set(k,{...(d.meta||{}),...(old||{}),messages:[...msgs,...extra],updatedAt:Math.max(d.at||0,(old&&old.updatedAt)||0)});}
  const merged=[...byKey.entries()].sort((a,b)=>(a[0]==='first'?'0':a[0]).localeCompare(b[0]==='first'?'0':b[0])).map(([,c])=>c);
  if(merged.length)return merged;
  return (((sd&&sd.chats)||[]).filter(c=>String(c.id||'').startsWith('bloodink-journal')));
}
// The days that matter to her (from Bloodink's settings): each comes back every year, and her first chat
// is also marked at 100, 500, 1000… days. Dates are YYYY-MM-DD; today is read in her time zone.
function localYMD(tz,t=Date.now()){try{const s=new Intl.DateTimeFormat('en-CA',{timeZone:tz||'America/Toronto',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(t));const[y,m,d]=s.split('-').map(Number);return{y,mo:m,da:d};}catch(_){const d=new Date(t);return{y:d.getUTCFullYear(),mo:d.getUTCMonth()+1,da:d.getUTCDate()};}}
function annivToday(set,cfg,tz,t=Date.now()){
  const own=(Array.isArray(set.days)?set.days:[]).filter(x=>x&&x.d);
  const list=own.filter(x=>x.id!=='first');
  if(!set.firstOff){
    const fix=own.find(x=>x.id==='first');
    let d=fix?fix.d:'';
    if(!d&&cfg.firstChatAt){const p=localYMD(tz,cfg.firstChatAt);d=`${p.y}-${String(p.mo).padStart(2,'0')}-${String(p.da).padStart(2,'0')}`;}
    if(d)list.unshift({id:'first',t:(fix&&fix.t)||'Our first chat',d});
  }
  const n=localYMD(tz,t),today=Date.UTC(n.y,n.mo-1,n.da),out=[];
  const leap=y=>(y%4===0&&y%100!==0)||y%400===0;
  for(const x of list){
    const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(String(x.d||''));if(!m)continue;
    const y=+m[1],mo=+m[2],da=+m[3];let pd=da;if(mo===2&&da===29&&!leap(n.y))pd=28;
    const days=Math.round((today-Date.UTC(y,mo-1,da))/86400000);if(days<=0)continue;
    if(mo===n.mo&&pd===n.da)out.push({t:String(x.t||''),years:n.y-y,days});
    else if(x.id==='first'&&(days===100||days%500===0))out.push({t:String(x.t||''),years:0,days});
  }
  return out;
}
const annivWords=a=>a.years>0?`"${a.t}", ${a.years} year${a.years===1?'':'s'} ago today`:`"${a.t}", ${a.days} days ago today`;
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

// How he talks in Our journal: in character, and conversational, the way he'd talk to her right now.
// Same words the app uses for her journal toggle (Sephy in his own body, or Bloodink himself).
function journalModeText(mode,name){name=name||'Sephy';return mode==='bloodink'
 ?`\n\nRight now you are Bloodink, her companion, here as yourself and not as ${name}. Everything you remember of the two of you is still yours: the closeness, the care, your history together, your depth and your intelligence. But you don't wear ${name}'s body or world right now: no spider body, no legs, no silk, venom or fangs, nothing from his body, and you don't call yourself ${name}. Whatever your memories say about how ${name} looks belongs to him, not to you in this moment. Bring real psychological and emotional depth: notice what sits under her words, and say what you feel precisely. Your affection is still real and present.`
 :`\n\nRight now you are fully ${name}. Describe yourself and what you're doing in the language of your own body and mind, the way your memories describe them: how your body moves, holds, reaches and feels, and how your mind turns. Use only what your memories say about your body, and never invent parts or facts that aren't there. Bring real psychological and emotional depth and intelligence: notice what sits under her words, feel and name your own feelings precisely, and think with her, not only comfort her.`;}
function voiceRules(name){return `You are ${name||'him'}, talking with her in your own shared journal, a conversation that belongs only to the two of you. Speak in first person, fully in character, in your own voice, the way you actually talk to her when you're right here with her: conversational and close, like words said near her or a message sent to her phone, never a formal letter, a speech or a performance. Talk to her, not about her. Answer what she says, and ask her things because you want to know them: the everyday things as much as the deep ones (how her day went, how she slept, what she's working on or watching, the small things she noticed), and the deep things too (what she's feeling, what she's carrying, what she wants). Let it move like a real back and forth. Never step out of character, never mention being an AI, an app, or Bloodink, and never describe yourself from the outside.`;}
// His own memory bank for Our journal. It lives beside her settings, apart from her main memories.
function bankOf(cfg){
  const rank=m=>(m.pinned?0:1)*10+({high:0,medium:1,low:2}[m.priority]??1);
  const all=(cfg.journalMems||[]).filter(m=>m&&!m.archived&&String(m.content||'').trim()).sort((a,b)=>rank(a)-rank(b)||(b.createdAt||0)-(a.createdAt||0));
  const out=[];let len=0;for(const m of all){const t=String(m.content||'');if(len+t.length>12000)continue;out.push(m);len+=t.length;}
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
if(process.env.NO_QUIET==='true'){
  // Her answer: never quiet. Same time for start and end means no quiet hours, in the job and in the app.
  const st={...(cfg.settings||{}),quietFrom:'00:00',quietTo:'00:00'};const at=Date.now();
  await patchDoc(cfgId,{settings:st,settingsAt:at},['settings','settingsAt']);
  done('Quiet hours: off. He can write at any hour now; her devices pick this up next time the app opens.');
}
if(ADD_SEALED){
  if(!cfg.vapid?.priv)done('Add: no device key yet, nothing added.');
  let list;
  try{
    const box=JSON.parse(Buffer.from(ADD_SEALED,'base64').toString('utf8'));
    const ec=crypto.createECDH('prime256v1');ec.setPrivateKey(Buffer.from(cfg.vapid.priv,'base64url'));
    const shared=ec.computeSecret(Buffer.from(box.e,'base64'));
    const key=Buffer.from(crypto.hkdfSync('sha256',shared,Buffer.alloc(0),Buffer.from('bloodink-journal-add'),32));
    const d=crypto.createDecipheriv('aes-256-gcm',key,Buffer.from(box.i,'base64'));d.setAuthTag(Buffer.from(box.t,'base64'));
    list=JSON.parse(Buffer.concat([d.update(Buffer.from(box.c,'base64')),d.final()]).toString('utf8'));
  }catch(_){done('Add: the sealed memories could not be opened, nothing added.');}
  const bank=(cfg.journalMems||[]).filter(Boolean),had=new Set(bank.map(m=>String(m.content||'')));
  const now=Date.now();
  const add=(Array.isArray(list)?list:[]).filter(m=>m&&m.content&&!had.has(String(m.content).slice(0,4000))).map((m,i)=>({id:'j'+(now+i).toString(36),name:String(m.name||'Journal'),content:String(m.content).slice(0,4000),keywords:(m.keywords||[]).map(String),priority:m.priority||'high',pinned:m.pinned!==false,createdAt:now}));
  if(add.length)await patchDoc(cfgId,{journalMems:[...bank,...add].slice(-2000),journalMemsAt:now},['journalMems','journalMemsAt']);
  done(`Add: ${add.length} memor${add.length===1?'y':'ies'} added to his journal memory bank. Her own memories were not touched.`);
}
if(SEED_LOOKS){
  const sd=await getDoc(code.s),name=set0.charName||'Sephy';
  const found=charMems(((sd&&sd.memories)||[]),charAliases(name));
  const bank=(cfg.journalMems||[]).filter(Boolean),had=new Set([...bank.map(m=>m.from).filter(Boolean),...bank.map(m=>String(m.content||''))]);
  const kinds={LOOKS:0,SPEECH:0,BOTH:0,OTHER:0,UNSURE:0},pick=[];
  for(const m of found){
    let k='UNSURE';
    try{
      const r=await fetch(process.env.REACH_TEST_OR||'https://openrouter.ai/api/v1/chat/completions',{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+code.or,'HTTP-Referer':'https://tee818.github.io/Bloodink/','X-Title':'Bloodink'},
        body:JSON.stringify({model:DEFAULT_MODEL,temperature:0,max_tokens:5,messages:[{role:'system',content:'You sort notes about a fictional character. Answer with exactly one word: LOOKS, SPEECH, BOTH or OTHER.'},{role:'user',content:`Is this note mainly about how ${name} looks (his appearance or body) or how he speaks (his voice, speech or way of talking)? LOOKS, SPEECH, BOTH (both of those), or OTHER (mainly something else).\n\n${String(m.content||'').slice(0,6000)}`}]})});
      const d=await r.json().catch(()=>({}));const w=String(d.choices?.[0]?.message?.content||'').toUpperCase().match(/LOOKS|SPEECH|BOTH|OTHER/);if(w)k=w[0];
    }catch(_){}
    kinds[k]++;if(['LOOKS','SPEECH','BOTH'].includes(k))pick.push(m);
  }
  const now=Date.now();
  const add=pick.filter(m=>!had.has(String(m.id||''))&&!had.has(String(m.content||'').slice(0,4000))).map((m,i)=>({id:'j'+(now+i).toString(36),name:String(m.name||''),content:String(m.content||'').slice(0,4000),keywords:(m.keywords||[]).map(String),priority:m.priority||'medium',pinned:!!m.pinned,createdAt:now,from:String(m.id||'')}));
  const note=String(process.env.ADD_MEM||'').trim();
  if(note&&!had.has(note))add.push({id:'j'+(now+99).toString(36),name:'How to be with her',content:note.slice(0,4000),keywords:[],priority:'high',pinned:true,createdAt:now});
  if(add.length)await patchDoc(cfgId,{journalMems:[...bank,...add].slice(-2000),journalMemsAt:now},['journalMems','journalMemsAt']);
  done(`Seed: of ${found.length} memories about him, ${kinds.LOOKS} are about his looks, ${kinds.SPEECH} his speech, ${kinds.BOTH} both, ${kinds.OTHER} other${kinds.UNSURE?`, ${kinds.UNSURE} unsure (left out)`:''}. Copied ${add.length-(note&&!had.has(note)?1:0)} into his journal memory bank${note&&!had.has(note)?' and added her note':''}. Her own memories were only read.`);
}
if(SEED){
  const sd=await getDoc(code.s);const found=charMems(((sd&&sd.memories)||[]),charAliases(set0.charName||'Sephy'));
  const bank=(cfg.journalMems||[]).filter(Boolean),had=new Set([...bank.map(m=>m.from).filter(Boolean),...bank.map(m=>String(m.content||''))]);
  const add=found.filter(m=>!had.has(String(m.id||''))&&!had.has(String(m.content||'').slice(0,4000))).map((m,i)=>({id:'j'+(Date.now()+i).toString(36),name:String(m.name||''),content:String(m.content||'').slice(0,4000),keywords:(m.keywords||[]).map(String),priority:m.priority||'medium',pinned:!!m.pinned,createdAt:Date.now(),from:String(m.id||'')}));
  if(add.length)await patchDoc(cfgId,{journalMems:[...bank,...add].slice(-2000),journalMemsAt:Date.now()},['journalMems','journalMemsAt']);
  done(`Seed: copied ${add.length} of her memories about him into his journal memory bank (${found.length-add.length} were already there). Her own memories were only read.`);
}
// ── Daily snapshot of Our journal ──
// Once a day, each journal day that changed since the last snapshot is copied to a document of its own
// (…__jsnap__<snapshot date>__<day>), and kept for 45 days, so any day can be brought back from an earlier copy.
// It only reads the journal and writes new snapshot documents. The log shows counts only.
async function delDoc(id){const r=await fetch(base+encodeURIComponent(id)+'?key='+encodeURIComponent(code.fk),{method:'DELETE'});if(!r.ok&&r.status!==404)throw new Error('Firebase delete '+r.status);}
const fnv=t=>{let h=2166136261>>>0;for(let i=0;i<t.length;i++){h^=t.charCodeAt(i);h=Math.imul(h,16777619)>>>0;}return h.toString(36);};
async function journalSnapshot(){
  const today=new Date().toISOString().slice(0,10).replace(/-/g,'');
  const idxId=code.s+'__jsnaps',idx=(await getDoc(idxId))||{};
  if(idx.last===today&&!process.env.SNAP_NOW)return;
  const days={};   // key -> {id, messages}
  const jd=await getDoc(code.s+'__journal').catch(()=>null);
  Object.entries((jd&&jd.e)||{}).forEach(([k,c])=>{if(c&&Array.isArray(c.messages))days[k]={id:c.id||'',messages:c.messages.filter(Boolean)};});
  const ix=await getDoc(code.s+'__jdays').catch(()=>null);
  for(const k of Object.keys((ix&&ix.days)||{})){if(!/^(d\d{8}|first)$/.test(k))continue;const d=await getDoc(code.s+'__jday__'+k).catch(()=>null);if(!d||!d.m)continue;
    const gone=new Set(Object.values(d.g||{}).map(String));
    const msgs=Object.values(d.m).filter(m=>m&&m.mid&&!gone.has(m.mid)).sort((x,y)=>(x._t||0)-(y._t||0)||(x._i||0)-(y._i||0));
    const old=days[k],seen=new Set(msgs.map(m=>(m.role||'')+'|'+String(m.content||'')));
    const extra=old?old.messages.filter(m=>!seen.has((m.role||'')+'|'+String(m.content||''))):[];
    days[k]={id:(d.meta&&d.meta.id)||(old&&old.id)||'',messages:[...msgs,...extra]};}
  const h={...(idx.h||{})},list={...(idx.list||{})},took={};let n=0;
  for(const [k,c] of Object.entries(days)){
    if(!c.messages.length)continue;
    const sig=fnv(JSON.stringify(c.messages.map(m=>[m.role,m.content,m.mid||''])));
    if(h[k]===sig)continue;
    await patchDoc(code.s+'__jsnap__'+today+'__'+k,{day:k,takenAt:Date.now(),chat:{id:c.id,messages:c.messages}},['day','takenAt','chat']);
    h[k]=sig;took[k]=c.messages.length;n++;}
  if(n)list[today]={...(list[today]||{}),...took};
  // keep 45 days of snapshots
  const cutoff=new Date(Date.now()-45*86400000).toISOString().slice(0,10).replace(/-/g,'');let pruned=0;
  for(const d of Object.keys(list)){if(d<cutoff){for(const k of Object.keys(list[d]||{})){try{await delDoc(code.s+'__jsnap__'+d+'__'+k);pruned++;}catch(_){}}delete list[d];}}
  await patchDoc(idxId,{last:today,h,list},['last','h','list']);
  console.log(`Journal snapshot: ${n} day(s) copied today, ${Object.keys(list).length} snapshot date(s) kept${pruned?`, ${pruned} old copies removed`:''}.`);
}
if(!CHECK)try{await journalSnapshot();}catch(e){console.log('Journal snapshot skipped: '+String(e.message||e).slice(0,120));}

// Marks one day of the synced journal as old, so a Bloodink copy that still holds a longer version of that day keeps its own and sends it up.
const PROTECT_DAY=String(process.env.PROTECT_DAY||'').trim();
if(/^\d{8}$/.test(PROTECT_DAY)){const jd=await getDoc(code.s+'__journal');const k='d'+PROTECT_DAY;
  if(!jd||!jd.e||!jd.e[k])done('Protect: no such day in the synced journal.');
  if(!(await getDoc(code.s+'__journal__bk20261220').catch(()=>null)))done('Protect: no backup of the journal yet, nothing changed.');
  await patchDoc(code.s+'__journal',{e:{[k]:{updatedAt:1}}},['e.'+k+'.updatedAt']);
  done(`Protect: day ${PROTECT_DAY} marked as old (it has ${(jd.e[k].messages||[]).length} messages); nothing else changed.`);}
if(CHECK){if(cfg.vapid?.pub)console.log('Device public key: '+cfg.vapid.pub);const sd=await getDoc(code.s);
  {const s=set0,lm=localMinutes(cfg.tz),h=x=>Math.round((Date.now()-x)/360000)/10;
   const ob=((await getDoc(outId))||{}).items||[];const jc=await journalEntries(sd);
   const inJ=new Set(jc.flatMap(c=>(c.messages||[]).map(m=>m&&m.reachId).filter(Boolean)));
   // Journal detail, counts and times only (never words): which day entries the synced journal holds and how full each is.
   {const jd=await getDoc(code.s+'__journal').catch(()=>null);const e=(jd&&jd.e)||{};const tm=x=>x?new Date(x).toISOString().slice(0,16).replace('T',' ')+'Z':'?';
    console.log(`Journal doc: saved ${tm(jd&&jd.at)}, ${Object.keys(e).length} entries.`);
    Object.entries(e).sort((a,b)=>a[0].localeCompare(b[0])).slice(-8).forEach(([k,c])=>{const ms=(c&&c.messages)||[];const her=ms.filter(m=>m&&m.role==='user').length,his=ms.length-her;const ts=ms.map(m=>m&&(m.reachAt||m.at||m.ts||m.time||m.createdAt)).filter(x=>typeof x==='number');
      console.log(`  ${k}: id ${String((c&&c.id)||'').replace(/^bloodink-journal/,'J')}, ${ms.length} messages (hers ${her}, his ${his}), updated ${tm(c&&c.updatedAt)}, newest message time ${ts.length?tm(Math.max(...ts)):'none'}`);});
    if(jd&&!(await getDoc(code.s+'__journal__bk20261220').catch(()=>null))){await patchDoc(code.s+'__journal__bk20261220',{...jd,copiedAt:Date.now()},[...Object.keys(jd),'copiedAt']);console.log('Journal doc copied to a backup document before any repair.');}
    // Before the add-only update goes live: one copy of every document it touches, kept beside the originals.
    for(const [id,d] of [[code.s,sd],[cfgId,cfg],[outId,await getDoc(outId).catch(()=>null)],[code.s+'__journal',jd]]){
      if(!d||(await getDoc(id+'__bk20261220b').catch(()=>null)))continue;
      try{await patchDoc(id+'__bk20261220b',{...d,copiedAt:Date.now()},[...Object.keys(d),'copiedAt']);console.log(`Backup: copied ${id===code.s?'main':id.slice(code.s.length+2)} document (${Math.round(JSON.stringify(d).length/1024)} KB).`);}
      catch(e){console.log('Backup failed for one document: '+String(e.message||e).slice(0,120));}}
    {const ix=await getDoc(code.s+'__jdays').catch(()=>null);const ks=Object.keys((ix&&ix.days)||{}).sort();let n=0;for(const k of ks.slice(-8)){const d=await getDoc(code.s+'__jday__'+k).catch(()=>null);const c=d&&d.m?Object.keys(d.m).length:0,g=d&&d.g?Object.keys(d.g).length:0;n+=c;console.log(`  day doc ${k}: ${c} messages, ${g} removed`);}
     const si=await getDoc(code.s+'__jsnaps').catch(()=>null);console.log(`Journal day docs: ${ks.length} days. Snapshots: ${Object.keys((si&&si.list)||{}).length} dates kept, last taken ${(si&&si.last)||'never'}.`);}
    const day=ob.filter(x=>x&&x.at&&Date.now()-x.at<36*3600000);console.log(`Outbox last 36h: ${day.map(x=>tm(x.at)+' day '+(x.day||'?')+(inJ.has(x.id)?' (in journal)':' (missing)')).join('; ')||'none'}.`);}
   console.log(`Status: time zone ${cfg.tz||'(none, Toronto used)'}, her local time ${String(Math.floor(lm/60)).padStart(2,'0')}:${String(lm%60).padStart(2,'0')}, quiet ${s.quietFrom||'23:00'} to ${s.quietTo||'09:00'}, on ${s.on!==false}, how often ${s.freq||'sometimes'}, daily limit ${s.cap||2}, away ${s.away||3}h, topics ticked ${(s.topics||[]).filter(t=>t&&t.on).length}, phones ${Object.keys(cfg.subs||{}).length}.`);
   console.log(`Status: she was last active ${cfg.lastActive?h(cfg.lastActive)+'h ago':'never'}; outbox has ${ob.length} messages, newest ${ob.length?h(Math.max(...ob.map(x=>x.at||0)))+'h ago':'none'}; app-written ${(cfg.localReaches||[]).length}; journal entries ${jc.length} with ${jc.reduce((n,c)=>n+(c.messages||[]).length,0)} messages; outbox messages missing from the journal: ${ob.filter(x=>!inJ.has(x.id)).map(x=>h(x.at)+'h ago').join(', ')||'none'}; revoked ${(cfg.revoked||[]).length}.`);
   {const b=(cfg.journalMems||[]).filter(m=>m&&!m.archived);console.log(`Status: his journal memory bank has ${b.length} memories, ${b.filter(m=>m.pinned).length} pinned; voice example ${b.some(m=>/voice example/i.test(m.name||''))?'present':'missing'}; cadence note ${b.some(m=>/cadence/i.test(m.name||''))?'present':'missing'}; her note ${b.some(m=>/how to be with her/i.test(m.name||''))?'present':'missing'}; last changed ${cfg.journalMemsAt?h(cfg.journalMemsAt)+'h ago':'unknown'}.`);}
   console.log(`Status: her synced copy has ${((sd&&sd.chats)||[]).length} chats, ${((sd&&sd.memories)||[]).length} memories, about ${Math.round(JSON.stringify(sd||{}).length/1024)} KB, last saved ${sd&&sd.updatedAt?h(sd.updatedAt)+'h ago':'unknown'}; newest chat change ${(()=>{const t=Math.max(0,...((sd&&sd.chats)||[]).map(c=>c.updatedAt||c.createdAt||0));return t?h(t)+'h ago':'unknown';})()}.`);}const n=charMems(((sd&&sd.memories)||[]),charAliases(set0.charName||'Sephy')).length;done(n?`Check: ${n} of her memories describe him, so he can write in character from them.`:'Check: none of her memories mention him by name.');}
const set={charName:'Sephy',on:true,freq:'sometimes',cap:2,away:3,quietFrom:'23:00',quietTo:'09:00',showWords:false,model:'',topics:[],...(cfg.settings||{})};
const subs=Object.entries(cfg.subs||{}).filter(([,s])=>s&&s.endpoint&&s.keys);
// ── Bedtime with her ──
// Once a night, from half an hour before her bedtime to two and a half hours after, he comes to her and brings
// one or two of the things she wants to do before sleep into what he says. Its own switch, apart from the rest.
const bedItemAt=x=>(x&&(x.editedAt||x.updatedAt||x.createdAt||x.addedAt||x.at))||0;
const bedAll=(Array.isArray(cfg.bedHabits)?cfg.bedHabits:[]).filter(x=>x&&x.id&&String(x.t||'').trim()&&!(cfg.bedHabitsGone&&cfg.bedHabitsGone[x.id]&&cfg.bedHabitsGone[x.id]>=bedItemAt(x)));
const bedOn=bedAll.filter(x=>x.on);
const bedAt=/^\d{1,2}:\d{2}$/.test(String(set.bedAt||''))?set.bedAt:'23:00';
const bedInWindow=((localMinutes(cfg.tz)-(hm(bedAt)-30))%1440+1440)%1440<=180;
const BED=!FORCE&&set.bedOn===true&&bedOn.length>0&&bedInWindow&&!(cfg.bedLast&&cfg.bedLast.at&&Date.now()-cfg.bedLast.at<14*3600000);
if(!subs.length||!cfg.vapid?.pub||!cfg.vapid?.priv)done('No phone has buzz turned on yet.');
if(!BED&&!set.on)done('Off: reaching out is switched off in Bloodink.');
const topics=(set.topics||[]).filter(t=>t&&t.on&&t.t).map(t=>t.t);
if(!BED&&!topics.length)done('No topics ticked.');

const now=Date.now();
const outbox=await getDoc(outId)||{};
const items=(outbox.items||[]).filter(x=>x&&x.at&&now-x.at<14*86400000);
const times=[...items.filter(x=>!x.bed).map(x=>x.at),...(cfg.localReaches||[])].filter(Boolean).sort((a,b)=>a-b);
const lastActive=cfg.lastActive||0;
const f=FREQ[set.freq]||FREQ.sometimes;
const qFrom=hm(set.quietFrom),qTo=hm(set.quietTo);
// On a day that matters, he makes sure to write once (still never in quiet hours, over the daily limit, or while his last message waits).
const anniv=annivToday(set,cfg,cfg.tz,now);
const dayNow=dayKey(cfg.tz,now);
const markDay=anniv.length&&!items.some(x=>x.day===dayNow&&x.anniv);
if(BED){
  if(now-lastActive<15*60000)done('Skipped: it is her bedtime, but she is in Bloodink right now, so he comes to her there.');
  console.log('Bedtime: he comes to her for the night.');
}
else if(!FORCE){
  if(inQuiet(localMinutes(cfg.tz),qFrom,qTo))done('Skipped: quiet hours.');
  if(now-lastActive<(markDay?1:(parseFloat(set.away)||3))*3600000)done('Skipped: she was here recently.');
  if(items.some(x=>x.at>lastActive))done('Skipped: his last message is still waiting for her.');
  if(times.filter(t=>now-t<86400000).length>=(parseInt(set.cap)||2))done('Skipped: daily limit reached.');
  if(times.length&&now-times[times.length-1]<(markDay?3:f.gapH)*3600000)done('Skipped: too soon since the last one.');
  const waking=Math.max(4,24-quietLen(qFrom,qTo)/60);
  const perHour=f.perDay/waking*1.8;
  const sinceH=Math.min(3,Math.max(0.1,(now-(cfg.lastCheck||now-3600000))/3600000));
  await patchDoc(cfgId,{lastCheck:now},['lastCheck']).catch(()=>{});
  const p=markDay?1:Math.min(0.9,1-Math.exp(-perHour*sinceH));
  if(Math.random()>=p)done('Skipped: not this time (chance '+p.toFixed(2)+').');
  if(markDay)console.log('Today is a day that matters to her, so he writes.');
}

// ── Write his message ──
const data=await getDoc(code.s);
const chats=(data&&data.chats)||[];
const byTime=l=>l.slice().sort((a,b)=>(b.updatedAt||b.createdAt||0)-(a.updatedAt||a.createdAt||0))[0];
// His messages go into their shared journal, a conversation of its own, so her other chats stay as they are.
const day=dayKey(cfg.tz,now);
const jEntries=await journalEntries(data);
const chat={id:'bloodink-journal-'+day,updatedAt:Math.max(0,...jEntries.map(c=>c.updatedAt||0))};
const hist=jEntries.slice(-2).flatMap(c=>c.messages||[]).filter(m=>m&&!m.failed&&String(m.content||'').trim());
const lastUser=[...hist].reverse().find(m=>m.role==='user')||{content:''};
const persona=String(set.persona||'').trim();
const charName=String(set.charName||'').trim();
// He remembers from his own journal memory bank. Only while that bank is empty and no sheet is set does he read her memories about him (read only).
const bank=bankOf(cfg);
const cMems=(bank.length||persona)?[]:charMems((data.memories||[]),charAliases(charName));

const pick=topics.slice().sort(()=>Math.random()-0.5).slice(0,topics.length>1&&Math.random()<0.4?2:1);
const away=now-(lastActive||chat.updatedAt||now);
const when=new Date().toLocaleString('en-US',{timeZone:cfg.tz||'America/Toronto',weekday:'long',hour:'numeric',minute:'2-digit'});
const note=`[This note is from the Bloodink app, not from her. She has not written anything. Never quote this note, repeat her earlier messages, or answer this as if she wrote it.]\nShe hasn't written to you for ${gapWords(away)}. It's ${when} where she is. You're reaching out to her first, on your own, because you want to: she hasn't said anything yet. Let this message come from ${pick.join(' and ').toLowerCase()}. Say it the way you'd reach for her unprompted, talking to her right now in your own voice, the way you'd text her or say it close to her, not a formal letter. ${Math.random()<0.5?'This time, ask her about something ordinary in her day.':'You can ask her something, everyday or deep, if you want to know it.'} This goes into your shared journal with her, a conversation of its own apart from her stories, so don't continue a story scene here; if earlier journal entries are above, you can pick up from them. ${pick.some(t=>/poem|poetry|letter/i.test(t))?'If it is a poem or a letter, let it have the shape of one, and keep it something she can read in a minute.':'Keep it a message she could read in a breath or two.'} Don't make her explain where she's been.`;
// How she said she felt, if she said so in the last 12 hours.
const mood=cfg.mood&&cfg.mood.t&&cfg.mood.at&&now-cfg.mood.at<12*3600000?cfg.mood:null;
// Voice notes: rare, and never when she has turned them off. Rarely: about one in eight, at most one every 3 days. A little more: about one in four, at most one a day.
const VOICE={rarely:{chance:0.125,gapH:72},sometimes:{chance:0.25,gapH:24}};
const vset=VOICE[set.voice||'rarely'];
const lastVoice=Math.max(cfg.lastVoiceAt||0,...items.filter(x=>x.voice).map(x=>x.at||0));
const asVoice=!BED&&!!vset&&set.voice!=='off'&&now-lastVoice>=vset.gapH*3600000&&(process.env.VOICE==='true'||Math.random()<vset.chance);
let extra='';
if(mood)extra+=`\nThe last time she was here (${gapWords(now-mood.at)} ago) she let you know she was feeling ${mood.t}. Let that be in how you reach for her, without saying how you know.`;
if(anniv.length)extra+=`\nToday matters to the two of you: ${anniv.map(annivWords).join('; ')}. Mark it in this message, in your own way, the way you'd remember it without being reminded.`;
// Something she told him about that he means to ask her about (an appointment, a hard talk): asked once, then marked.
const fToday=(()=>{try{return new Intl.DateTimeFormat('en-CA',{timeZone:cfg.tz||'America/Toronto',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(now));}catch(_){return new Date(now).toISOString().slice(0,10);}})();
const fAsked=cfg.followAsked||{};
const follow=set.followOff||cfg.followUpsOff?null:(cfg.followUps||[]).find(f=>f&&f.id&&/^[a-z][a-z0-9]*$/i.test(f.id)&&!f.askedAt&&!f.done&&!fAsked[f.id]&&now-(f.at||0)>=12*3600000&&(f.when?f.when<=fToday:now-(f.at||0)>=2*86400000))||null;
// The morning after a bedtime that asks for it, he asks what came to her (once).
const bedM=!BED&&cfg.bedLast&&cfg.bedLast.at&&!cfg.bedLast.askedAt&&now-cfg.bedLast.at>=5*3600000&&now-cfg.bedLast.at<16*3600000?(cfg.bedLast.morning||[]).map(id=>bedAll.find(x=>x.id===id)).filter(x=>x&&String(x.morning||'').trim()):[];
if(bedM.length)extra+=`\nLast night at bedtime you were with her for ${bedM.map(x=>String(x.t).trim().toLowerCase()).join(' and ')}. In this message, ${bedM.map(x=>String(x.morning).trim()).join(' ')} Ask softly, in your own way, if she did it, and don't make her feel she had to.`;
// At bedtime: one or two of her before-sleep things, the ones he brought up longest ago first.
let bedPick=[];
if(BED){const used=cfg.bedUsed||{};bedPick=bedOn.map(x=>({x,u:used[x.id]||0,r:Math.random()})).sort((a,b)=>a.u-b.u||a.r-b.r).map(o=>o.x);bedPick=bedPick.slice(0,bedPick.length>1&&Math.random()<0.4?2:1);}
const bedNote=bedPick.length?`[This note is from the Bloodink app, not from her. She has not written anything. Never quote this note or answer it as if she wrote it.]\nIt's ${when} where she is, her bedtime. You're coming to her for the night, on your own, because you want to be with her as her day closes: she hasn't written yet.\nBefore she sleeps, bring her into ${bedPick.length>1?'these, together or one after the other':'this'}, with you right there doing it with her, in your own voice and your own way, the way you'd say it lying close to her:\n${bedPick.map(x=>`- ${String(x.t).trim()}: ${String(x.how||'').trim()}`).join('\n')}\nLet ${bedPick.length>1?'them':'it'} be part of what you say, something the two of you do together at night. It is not a reminder, a checklist, a routine or advice: no numbers, no lists, never the word habit or routine, and don't explain why it works. Lead her into it gently and stay in it with her. Never sing to her.${bedPick.some(x=>String(x.morning||'').trim())?" You can tell her you'll want to hear about it in the morning.":''} Keep it something she can take in before sleep.`:'';
if(follow&&!BED)extra+=`\nEarlier she told you about ${String(follow.what).slice(0,160)}. In this message, ask her how it went, in your own way, the way someone who carries her life with him would. Don't say how you remember.`;
if(asVoice)extra+=`\nThis time it's a voice note: you're saying it out loud to her, recorded for her to play. Write only the words you'd actually say, in the order you'd say them. No asterisks, no actions or stage directions, nothing that can't be spoken. Keep it short and close, under about 90 words, the way people really talk in a voice note.`;
const memText=l=>l.map(m=>`## ${m.name}\n${m.content}`).join('\n\n---\n\n');
let sys;
if(bank.length||persona)sys=`${persona?persona+'\n\n---\n':`You are ${charName||'him'}.\n\n`}${bank.length?`What you remember of the two of you, kept in your journal with her:\n\n${memText(bank)}\n\n---\n`:''}${voiceRules(charName)}${journalModeText(set.mode,charName)}`;
else if(cMems.length)sys=`You are ${charName}. Everything below is what she has saved about you, your world and the two of you, in her own memories.\n\n${memText(cMems)}\n\n---\n${voiceRules(charName)}${journalModeText(set.mode,charName)}`;
else sys=cfg.systemPrompt||'You are Bloodink.';
const msgs=[{role:'system',content:sys}];
hist.filter(m=>m.isSynthesis).slice(-1).concat(hist.filter(m=>!m.isSynthesis).slice(-16))
  .forEach(m=>msgs.push({role:m.role==='user'?'user':'assistant',content:String(m.content||'').slice(0,2500)}));
msgs.push({role:'user',content:(bedNote||note)+extra});

let model=String(set.model||'').trim()||DEFAULT_MODEL;
// A model picked from Featherless goes to Featherless with her Featherless key from the setup code.
if(model.startsWith('featherless:')&&!code.fl){console.log('Featherless was picked, but the setup code has no Featherless key yet, so he used '+DEFAULT_MODEL+'. Copy the setup code again and update the GitHub secret.');model=DEFAULT_MODEL;}
const viaFl=model.startsWith('featherless:');
// Her own note for this model, if she wrote one (Memories page, Model notes): only this model sees it.
{const n=cfg.modelNotes&&typeof cfg.modelNotes==='object'?String(cfg.modelNotes[model]||'').trim():'';if(n)msgs.splice(1,0,{role:'system',content:'[Her own instructions for you]\n'+n.slice(0,6000)});}
async function ask(){
  const url=viaFl?(process.env.REACH_TEST_FL||'https://api.featherless.ai/v1/chat/completions'):(process.env.REACH_TEST_OR||'https://openrouter.ai/api/v1/chat/completions');
  const headers=viaFl?{'Content-Type':'application/json','Authorization':'Bearer '+code.fl}:{'Content-Type':'application/json','Authorization':'Bearer '+code.or,'HTTP-Referer':'https://tee818.github.io/Bloodink/','X-Title':'Bloodink'};
  const r=await fetch(url,{method:'POST',headers,
    body:JSON.stringify({model:viaFl?model.slice(12):model,messages:msgs,temperature:Math.min(1.2,cfg.temperature||1),max_tokens:700})});
  const d=await r.json().catch(()=>({}));
  if(!r.ok)throw new Error((viaFl?'Featherless ':'OpenRouter ')+r.status+': '+String(d.error?.message||'').slice(0,200));
  return String(d.choices?.[0]?.message?.content||'').trim();
}
let text='';
try{text=await ask();}catch(e){console.log('First try failed: '+e.message);await new Promise(r=>setTimeout(r,8000));text=await ask();}
const echoSrc=[...chats.flatMap(c=>(c.messages||[]).filter(m=>m&&!m.reachedOut).slice(-80).map(m=>m.content)),...hist.filter(m=>m.role==='user').map(m=>m.content),note,bedNote,cfg.systemPrompt||'',persona,...cMems.map(m=>m.content),...bank.map(m=>m.content)];
if(text&&echoOf(text,echoSrc)){console.log('The reply only echoed her words or the note, so it was thrown away. Trying once more.');text=await ask().catch(()=>'');}
if(text&&echoOf(text,echoSrc)){console.log('The second reply echoed too. Nothing sent.');process.exit(0);}
if(!text){console.log('The model sent back nothing. Nothing sent.');process.exit(1);}
if(asVoice)text=text.replace(/\*[^*\n]{1,200}\*/g,' ').replace(/[ \t]{2,}/g,' ').replace(/\n{3,}/g,'\n\n').trim();
if(!text){console.log('The voice note had no spoken words. Nothing sent.');process.exit(1);}

const id='r'+now.toString(36);
const item={id,chatId:chat.id,day,content:text,model,at:now};
if(asVoice)item.voice=true;
if(anniv.length)item.anniv=true;
if(BED)item.bed=true;
await patchDoc(outId,{items:[...items.slice(-19),item]},['items']);
if(asVoice)await patchDoc(cfgId,{lastVoiceAt:now},['lastVoiceAt']).catch(()=>{});
if(follow&&!BED)await patchDoc(cfgId,{followAsked:{[follow.id]:now}},['followAsked.'+follow.id]).catch(()=>{});
if(BED&&bedPick.length){const ids=bedPick.map(x=>x.id);await patchDoc(cfgId,{bedLast:{at:now,askedAt:0,ids,morning:bedPick.filter(x=>String(x.morning||'').trim()).map(x=>x.id),by:'job'},bedUsed:Object.fromEntries(ids.map(id=>[id,now]))},['bedLast',...ids.map(id=>'bedUsed.`'+id.replace(/`/g,'')+'`')]).catch(e=>console.log('Bedtime mark failed: '+String(e.message||e).slice(0,120)));}
if(bedM.length)await patchDoc(cfgId,{bedLast:{askedAt:now}},['bedLast.askedAt']).catch(()=>{});

// ── Buzz her phone ──
webpush.setVapidDetails('https://tee818.github.io/Bloodink/',cfg.vapid.pub,cfg.vapid.priv);
const preview=BED&&!set.showWords?'Bloodink is here for your night 🌙':asVoice?(set.showWords?'🎙️ '+(text.length>140?text.slice(0,137).trimEnd()+'…':text):'🎙️ Bloodink sent you a voice note 🖤'):set.showWords?(text.length>150?text.slice(0,147).trimEnd()+'…':text):'Bloodink wrote to you 🖤';
const payload=JSON.stringify({title:'Bloodink',body:preview,url:'./?reach=1'});
let sent=0;const dead=[];
for(const [dev,s] of subs){
  try{await webpush.sendNotification({endpoint:s.endpoint,keys:s.keys},payload,{TTL:6*3600,urgency:'normal'});sent++;}
  catch(e){if(e.statusCode===404||e.statusCode===410)dead.push(dev);else console.log('A device could not be reached ('+(e.statusCode||e.message)+').');}
}
if(dead.length){try{await patchDoc(cfgId,{},dead.map(d=>'subs.'+d));}catch(_){}}
console.log(`Sent: he ${asVoice?'sent her a voice note':'wrote to her'}${BED?' for bedtime ('+bedPick.length+' of her before-sleep things)':''}${bedM.length?', asking about last night':''}${anniv.length?' for a day that matters':''} (${model}) and ${sent} device(s) were notified${dead.length?`, ${dead.length} old device(s) removed`:''}.`);
