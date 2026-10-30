const cacheName='empty-room-remote-shell-__SHELL_VERSION__';
const manifest=__SHELL_MANIFEST__;
const assets=Object.keys(manifest);
self.addEventListener('install',event=>{
  event.waitUntil((async()=>{
    const cache=await caches.open(cacheName);
    const verified=await Promise.all(assets.map(async asset=>{
      const response=await fetch(new Request(asset,{cache:'reload',credentials:'omit',redirect:'error'}));
      if(!response.ok)throw new Error('Offline shell download failed');
      const bytes=await response.clone().arrayBuffer(),hash=await crypto.subtle.digest('SHA-256',bytes),hex=[...new Uint8Array(hash)].map(value=>value.toString(16).padStart(2,'0')).join('');
      if(hex!==manifest[asset])throw new Error('Offline shell changed during installation');
      return [asset,response];
    }));
    for(const [asset,response]of verified)await cache.put(asset,response);
    await self.skipWaiting();
  })());
});
self.addEventListener('activate',event=>{
  event.waitUntil((async()=>{
    for(const name of await caches.keys())if(name.startsWith('empty-room-remote-shell-')&&name!==cacheName)await caches.delete(name);
    await self.clients.claim();
  })());
});
self.addEventListener('fetch',event=>{
  const request=event.request,url=new URL(request.url);
  // No API, credential-bearing request, private response, or arbitrary URL is
  // ever handled here. Offline mode caches only the public application shell.
  if(request.method!=='GET'||url.origin!==self.location.origin||url.search||!assets.includes(url.pathname)||request.headers.has('Authorization'))return;
  event.respondWith((async()=>{
    const cache=await caches.open(cacheName),stored=await cache.match(url.pathname);
    return stored||fetch(request);
  })());
});
