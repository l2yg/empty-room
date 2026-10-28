const test=require('node:test');
const assert=require('node:assert/strict');
const {WorkspaceMessageLoad}=require('../app/src/renderer/workspace-message-load.js');
const message=(id,body,updatedAt,conversationId='chat')=>({id,body,updatedAt,createdAt:1,conversationId});

test('events received while loading retain new messages and the latest streamed body',()=>{
  const load=new WorkspaceMessageLoad(),token=load.begin('chat');
  load.record(message('answer','first',2));load.record(message('answer','finished',4));load.record(message('new','new response',3));
  load.record(message('foreign','private',9,'other'));
  const result=load.resolve(token,[message('answer','snapshot',1)]);
  assert.deepEqual([...result.keys()],['answer','new']);assert.equal(result.get('answer').body,'finished');
  assert.equal(token.pending,false);assert.equal(token.messages.size,0);
  load.record(message('later','not buffered',5));assert.equal(token.messages.size,0);
});

test('newer snapshots beat older events and late old events do not replace recent ones',()=>{
  const load=new WorkspaceMessageLoad(),token=load.begin('chat');
  load.record(message('a','recent',5));load.record(message('a','old',2));load.record(message('b','old event',2));
  const result=load.resolve(token,[message('a','older snapshot',3),message('b','new snapshot',6)]);
  assert.equal(result.get('a').body,'recent');assert.equal(result.get('b').body,'new snapshot');
});

test('rapid selections cannot render old responses or mix conversation buffers',()=>{
  const load=new WorkspaceMessageLoad(),first=load.begin('chat');load.record(message('a','first',2));
  const second=load.begin('other');load.record(message('b','second',3,'other'));load.record(message('c','old chat',4));
  assert.equal(load.resolve(first,[message('a','old response',1)]),null);
  assert.equal(load.isCurrent(first),false);assert.equal(load.isCurrent(second),true);
  assert.deepEqual([...load.resolve(second,[]).keys()],['b']);
});

test('a failed old selection does not clear the current stream and retries start cleanly',()=>{
  const load=new WorkspaceMessageLoad(),old=load.begin('chat'),current=load.begin('other');
  load.record(message('b','current',3,'other'));load.fail(old);assert.equal(current.messages.size,1);
  load.fail(current);assert.equal(current.pending,false);assert.equal(current.messages.size,0);
  const retry=load.begin('other');assert.deepEqual([...load.resolve(retry,[]).keys()],[]);
});
