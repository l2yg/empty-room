const test=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const Module=require('node:module');

const ipcMain=new EventEmitter(),load=Module._load;
let BrowserDemonstration;
try{
  Module._load=function(name,...args){return name==='electron'?{ipcMain}:load.call(this,name,...args);};
  ({BrowserDemonstration}=require('../app/src/main/browser-demonstration.cjs'));
}finally{Module._load=load;}

function contents(){
  const value=new EventEmitter();value.mainFrame={};value.getURL=()=> 'https://example.test/page';value.isDestroyed=()=>false;value.send=()=>{};return value;
}

test('loaded navigation checks the original recording deadline before appending a step',async t=>{
  const page=contents(),recording=new BrowserDemonstration(async()=>({ok:true}));
  t.after(()=>{recording.stop(true);ipcMain.removeAllListeners('room:browser-demo-event');});
  await recording.start(page);
  ipcMain.emit('room:browser-demo-event',{sender:page,senderFrame:page.mainFrame},{token:recording.session.token,kind:'click',label:'다음'});
  page.emit('did-start-navigation',{url:'https://example.test/next',isMainFrame:true,isSameDocument:false});
  recording.session.expires=0;
  page.emit('did-finish-load');
  assert.deepEqual(recording.stop(),{steps:['클릭: 다음'],reason:'time-limit'});
});

test('a failed arm from an earlier navigation cannot stop a newer navigation generation',async t=>{
  const page=contents(),recording=new BrowserDemonstration(async()=>({ok:true}));
  t.after(()=>{recording.stop(true);ipcMain.removeAllListeners('room:browser-demo-event');});
  await recording.start(page);
  recording.arm=()=>({catch(handler){
    page.emit('did-start-navigation',{url:'https://example.test/newer',isMainFrame:true,isSameDocument:false});
    handler(new Error('earlier navigation failed'));
  }});
  page.emit('did-start-navigation',{url:'https://example.test/first',isMainFrame:true,isSameDocument:false});
  page.emit('did-finish-load');
  assert.equal(recording.session.active,true);assert.equal(recording.session.navigating,true);
  assert.equal(recording.session.generation,2);
});

test('failure in the current navigation stops collection but retains the collected steps',async t=>{
  const page=contents(),recording=new BrowserDemonstration(async()=>({ok:true}));
  t.after(()=>{recording.stop(true);ipcMain.removeAllListeners('room:browser-demo-event');});
  await recording.start(page);
  recording.arm=()=>({catch(handler){handler(new Error('current navigation failed'));}});
  page.emit('did-start-navigation',{url:'https://example.test/next',isMainFrame:true,isSameDocument:false});
  page.emit('did-finish-load');
  assert.equal(recording.session.active,false);
  assert.deepEqual(recording.stop(),{steps:['같은 사이트의 다음 화면으로 이동'],reason:'recording-unavailable'});
  assert.equal(page.listenerCount('did-start-navigation'),0);assert.equal(page.listenerCount('did-finish-load'),0);
});
