const test=require('node:test');
const assert=require('node:assert/strict');
const {EmbeddedBrowsers}=require('../app/src/main/embedded-browser.cjs');

const first='a'.repeat(32),second='b'.repeat(32);
function fixture(){
  const browser=new EmbeddedBrowsers({getPath:()=>'/unused-browser-test-data'}),key='workspace:chat:agent',entry={runId:key,workerId:'agent',packet:{threadId:key,workspace:true},browserReady:true,exited:false,closed:false,userControl:false,child:{},sockets:new Set(),routes:new Map()};
  browser.sessions.set(key,entry);browser.request=async()=>({});
  const act=(action,handoffId)=>browser.workspace({conversationId:'chat',agentId:'agent',name:'담당',action,handoffId});
  return {browser,key,entry,act};
}

test('a current handoff can resume only through its matching host card',async()=>{
  const {browser,key,entry,act}=fixture();await act('handoff',first);assert.equal(entry.userControl,true);assert.equal(entry.browserHandoffPending,true);
  await assert.rejects(browser.control(key,'agent',false),/인계 카드/);await assert.rejects(act('resume',second),/인계 카드/);assert.equal(entry.userControl,true);
  await act('resume',first);assert.equal(entry.userControl,false);assert.equal(entry.browserHandoffPending,false);
  // A failed response to the current card can still reblock its own resume.
  await act('pause',first);assert.equal(entry.userControl,true);
});

test('an old handoff cleanup cannot pause a newer handoff or a later manual resume',async()=>{
  const {browser,key,entry,act}=fixture();await act('handoff',first);await act('pause',first);await act('handoff',second);
  const stale=await act('pause',first);assert.equal(stale.stale,true);assert.equal(entry.browserHandoffPending,true);assert.equal(entry.browserHandoffId,second);
  await act('pause',second);await browser.control(key,'agent',false);assert.equal(entry.browserHandoffId,null);assert.equal(entry.userControl,false);
  assert.equal((await act('pause',second)).stale,true);assert.equal(entry.userControl,false);
});

test('a resume waiting for demonstration stop cannot overwrite a later scoped pause',async()=>{
  const {browser,entry,act}=fixture();await act('handoff',first);entry.demoSession={};let release;
  browser.request=async(_entry,action)=>action==='demonstration-pause'?new Promise(resolve=>{release=resolve;}):{};
  const resumed=act('resume',first),rejected=assert.rejects(resumed,/다른 제어 요청/);await act('pause',first);release({});await rejected;
  assert.equal(entry.userControl,true);assert.equal(entry.browserHandoffPending,false);
});

test('handoff preparation does not report success after its window-show control version changes',async()=>{
  const {browser,key,entry,act}=fixture();let release,shows=0;
  browser.request=async()=>++shows===1?new Promise(resolve=>{release=resolve;}):{};
  const handoff=act('handoff',first),rejected=assert.rejects(handoff,/제어 상태가 변경/);
  await browser.control(key,'agent',true);release({});await rejected;assert.equal(entry.userControl,true);
  await act('pause',first);assert.equal(entry.browserHandoffPending,false);
});
