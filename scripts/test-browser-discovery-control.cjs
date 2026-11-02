const test=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const {EventEmitter}=require('node:events');
const {EmbeddedBrowsers}=require('../app/src/main/embedded-browser.cjs');

async function fixture(options,action){
  const createServer=http.createServer,fetch=global.fetch,browser=new EmbeddedBrowsers({getPath:()=>'/unused-browser-discovery-data'});
  let handler,entry,fetches=0,reads=0;
  const server=new EventEmitter();server.listen=(_port,_host,ready)=>ready();server.address=()=>({port:31234});
  http.createServer=listener=>{handler=listener;return server;};
  try{
    const packet={threadId:'workspace:chat:agent',runId:'workspace:chat:agent',workerId:'agent',workspace:true};
    await browser.endpoint(packet);entry=browser.sessions.get(packet.threadId);entry.child={};entry.exited=false;
    const metadata=()=>options.metadata??[{id:'page',webSocketDebuggerUrl:'ws://127.0.0.1:9222/devtools/page/page'}];
    browser.launch=async()=>{options.launch?.(entry,browser);return 'http://127.0.0.1:9222';};
    global.fetch=async()=>{fetches++;options.fetch?.(entry,browser);return {status:200,json:async()=>{reads++;options.json?.(entry,browser);return metadata();}};};
    const response={status:null,body:null,writeHead(status){this.status=status;return this;},end(body){this.body=body;return this;}};
    await handler({method:'GET',url:'/json/list',headers:{}},response);
    await action({entry,response,fetches,reads});
  }finally{http.createServer=createServer;global.fetch=fetch;entry?.websockets.close();}
}

test('current browser discovery rewrites and registers only the accepted metadata routes',async()=>{
  await fixture({},async({entry,response})=>{
    assert.equal(response.status,200);const result=JSON.parse(response.body);assert.equal(result[0].id,'page');assert.match(result[0].webSocketDebuggerUrl,/^ws:\/\/127\.0\.0\.1:31234\//);assert.equal(entry.routes.size,1);
  });
});

test('takeover during launch or metadata fetch cannot restore automation routes',async()=>{
  for(const stage of ['launch','fetch','json'])await fixture({[stage]:entry=>{entry.userControl=true;entry.controlVersion=(entry.controlVersion||0)+1;}},async({entry,response,fetches,reads})=>{
    assert.equal(response.status,503);assert.match(JSON.parse(response.body).error,/조작 상태/);assert.equal(entry.routes?.size||0,0);
    assert.equal(fetches,stage==='launch'?0:1);assert.equal(reads,stage==='json'?1:0);
  });
});

test('a takeover followed by resume still invalidates the earlier discovery round',async()=>{
  await fixture({json:entry=>{entry.userControl=false;entry.controlVersion=(entry.controlVersion||0)+2;}},async({entry,response})=>{
    assert.equal(response.status,503);assert.equal(entry.routes?.size||0,0);
  });
});

test('process replacement or shutdown while decoding metadata rejects stale discovery',async()=>{
  for(const change of [entry=>{entry.child={};},entry=>{entry.exited=true;},entry=>{entry.closed=true;},(_entry,browser)=>{browser.closing=true;}])await fixture({json:change},async({entry,response})=>{
    assert.equal(response.status,503);assert.equal(entry.routes?.size||0,0);
  });
});

test('one malformed metadata route cannot leave earlier routes partially registered',async()=>{
  await fixture({metadata:[{webSocketDebuggerUrl:'ws://127.0.0.1:9222/devtools/page/valid'},{webSocketDebuggerUrl:'ws://example.invalid/devtools/page/rejected'}]},async({entry,response})=>{
    assert.equal(response.status,503);assert.equal(entry.routes?.size||0,0);
  });
});
