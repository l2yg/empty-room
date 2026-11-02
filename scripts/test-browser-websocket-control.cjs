const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {createRequire}=require('node:module');
const {EventEmitter}=require('node:events');

async function fixture({deferUpgrade=false}={}){
  const clients=[],upstreams=[],servers=[],filename=path.join(__dirname,'../app/src/main/embedded-browser.cjs'),localRequire=createRequire(filename);
  class Socket extends EventEmitter{
    static CONNECTING=0;static OPEN=1;
    constructor(remote){super();this.readyState=remote?0:1;this.sent=[];this.terminated=false;if(remote)upstreams.push(this);}
    send(value){this.sent.push(value);}
    terminate(){if(this.terminated)return;this.terminated=true;this.readyState=3;this.emit('close');}
    close(){this.terminate();}
  }
  class SocketServer{
    handleUpgrade(_request,_socket,_head,callback){const client=new Socket();clients.push(client);this.finish=()=>callback(client);if(!deferUpgrade)this.finish();}
  }
  const http={createServer:()=>{const server=new EventEmitter();server.listen=(_port,_host,ready)=>ready();server.address=()=>({port:31234});servers.push(server);return server;}};
  const module={exports:{}};
  vm.runInNewContext(fs.readFileSync(filename,'utf8'),{module,exports:module.exports,require:name=>name==='node:http'?http:name==='ws'?{WebSocket:Socket,WebSocketServer:SocketServer}:name==='electron'?{ipcMain:{}}:localRequire(name),process,Buffer,URL,AbortSignal,setTimeout,clearTimeout},{filename});
  const browser=new module.exports.EmbeddedBrowsers({getPath:()=>'/unused-browser-websocket-data'}),key='workspace:chat:agent';
  await browser.endpoint({threadId:key,runId:key,workerId:'agent',workspace:true});
  const entry=browser.sessions.get(key),route='/devtools/fixture';entry.child={};entry.exited=false;entry.routes=new Map([[route,'ws://127.0.0.1:9222/devtools/page/fixture']]);
  const socket={destroyed:false,destroy(){this.destroyed=true;}};
  const upgrade=()=>servers[0].emit('upgrade',{url:route,headers:{}},socket,Buffer.alloc(0));
  const message=async value=>{const client=clients[0];for(const listener of client.listeners('message'))await listener(Buffer.from(JSON.stringify(value)));};
  const resumeRound=()=>{entry.userControl=false;entry.controlVersion=(entry.controlVersion||0)+2;};
  return {browser,entry,key,route,socket,upgrade,clients,upstreams,message,resumeRound,open:()=>{upstreams[0].readyState=1;upstreams[0].emit('open');}};
}

test('current websocket queues commands and relays responses only on its own control round',async()=>{
  const f=await fixture();f.upgrade();await f.message({id:1,method:'Runtime.enable'});assert.equal(f.upstreams[0].sent.length,0);
  f.open();assert.equal(JSON.parse(f.upstreams[0].sent[0]).id,1);f.upstreams[0].emit('message',Buffer.from('{"id":1,"result":{}}'));assert.equal(JSON.parse(f.clients[0].sent[0]).id,1);
});

test('control change during upgrade prevents creating the upstream connection',async()=>{
  const f=await fixture({deferUpgrade:true});f.upgrade();f.resumeRound();f.entry.websockets.finish();assert.equal(f.upstreams.length,0);assert.equal(f.clients[0].terminated,true);
});

test('queued commands are discarded after takeover and resume before upstream open',async()=>{
  const f=await fixture();f.upgrade();await f.message({id:1,method:'Runtime.enable'});f.resumeRound();f.open();assert.equal(f.upstreams[0].sent.length,0);assert.equal(f.clients[0].terminated,true);assert.equal(f.entry.sockets.size,0);
});

test('a stale child route session or closing app cannot send a command or event',async()=>{
  for(const change of [f=>{f.entry.child={};},f=>{f.entry.routes.clear();},f=>{f.browser.sessions.set(f.key,{});},f=>{f.browser.closing=true;},f=>{f.entry.exited=true;}]){
    const f=await fixture();f.upgrade();f.open();change(f);await f.message({id:1,method:'Runtime.enable'});f.upstreams[0].emit('message',Buffer.from('{"method":"Page.event"}'));
    assert.equal(f.upstreams[0].sent.length,0);assert.equal(f.clients[0].sent.length,0);assert.equal(f.clients[0].terminated,true);
  }
});

test('late create-page completion is not reported through an earlier control round',async()=>{
  const f=await fixture();f.upgrade();let resolve;f.browser.createPage=()=>new Promise(done=>{resolve=done;});const pending=f.message({id:2,method:'Target.createTarget',params:{url:'about:blank'}});
  f.resumeRound();resolve({targetId:'created-before-takeover'});await pending;assert.equal(f.clients[0].sent.length,0);assert.equal(f.clients[0].terminated,true);
});

test('late create-page errors do not write a response after control has changed',async()=>{
  const f=await fixture();f.upgrade();let reject;f.browser.createPage=()=>new Promise((_resolve,fail)=>{reject=fail;});const pending=f.message({id:2,method:'Target.createTarget'});
  f.resumeRound();reject(new Error('fixture error'));await pending;assert.equal(f.clients[0].sent.length,0);assert.equal(f.clients[0].terminated,true);
});
