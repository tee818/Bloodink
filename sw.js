// Bloodink's service worker. It only shows his reach-out notifications and
// opens Bloodink when one is tapped. It caches nothing and never touches
// chats or memories: the page itself still loads fresh from the web.
self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));

self.addEventListener('push',e=>{
  let d={};
  try{d=e.data?e.data.json():{};}catch(_){d={body:e.data?e.data.text():''};}
  e.waitUntil(self.registration.showNotification(d.title||'Bloodink',{
    body:d.body||'Bloodink wrote to you',
    icon:'reach-icon-192.png',
    badge:'reach-badge-96.png',
    tag:'bloodink-reach',
    renotify:true,
    data:{url:d.url||'./?reach=1'}
  }));
});

self.addEventListener('notificationclick',e=>{
  e.notification.close();
  e.waitUntil((async()=>{
    const url=new URL((e.notification.data&&e.notification.data.url)||'./?reach=1',self.registration.scope).href;
    const wins=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    for(const w of wins){
      if(w.url.startsWith(self.registration.scope)){
        try{await w.focus();}catch(_){}
        w.postMessage({type:'reach-open'});
        return;
      }
    }
    await self.clients.openWindow(url);
  })());
});
