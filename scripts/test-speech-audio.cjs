const test=require('node:test');
const assert=require('node:assert/strict');
const {segments,pcm16,progress,addPart}=require('../app/src/renderer/workspace-speech-audio.js');
test('segment plans cover the full duration in order without truncating at two minutes',()=>{
  for(const duration of [0.001,119.999,120,120.001,240,599.999,600]){
    const result=segments(duration);assert.equal(result.length,Math.ceil(duration/120));
    assert.equal(result[0].offset,0);assert.equal(result.at(-1).offset+result.at(-1).duration,duration);
    result.forEach((part,index)=>{assert.equal(part.offset,index*120);assert.ok(part.duration>0&&part.duration<=120);assert.ok(part.frames>0&&part.frames<=1920000);assert.equal(part.frames,Math.ceil(part.duration*16000));});
  }
  for(const duration of [0,-1,600.001,Infinity,NaN,'120',null])assert.throws(()=>segments(duration));
});
test('PCM output is bounded signed little endian mono with clipping and finite samples',()=>{
  const result=pcm16(new Float32Array([-2,-1,0,1,2])),view=new DataView(result.buffer);
  assert.equal(result.length,10);assert.deepEqual(Array.from({length:5},(_,index)=>view.getInt16(index*2,true)),[-32768,-32768,0,32767,32767]);
  for(const value of [[],new Uint8Array(2),new Float32Array(0),new Float32Array([NaN]),new Float32Array([Infinity]),new Float32Array(1920001)])assert.throws(()=>pcm16(value));
  assert.equal(pcm16(new Float32Array(1920000)).length,3840000);
});
test('completed segments resume only for the same input language and decoded duration',()=>{
  const input={},initial=progress(null,input,'ko-KR',240),first=addPart(initial,0,'첫 구간');
  assert.deepEqual(initial.parts,[]);assert.equal(progress(first,input,'ko-KR',240),first);
  for(const changed of [progress(first,{},'ko-KR',240),progress(first,input,'en-US',240),progress(first,input,'ko-KR',241)])assert.deepEqual(changed.parts,[]);
  const complete=addPart(first,1,'다음 구간');assert.deepEqual(complete.parts,['첫 구간','다음 구간']);assert.deepEqual(first.parts,['첫 구간']);
  assert.throws(()=>addPart(first,0,'중복'));assert.throws(()=>addPart(initial,1,'역순'));assert.throws(()=>addPart(complete,2,'초과'));assert.throws(()=>addPart(first,1,null));
});
test('overflow cannot advance a completed segment or replace the prior recovery state',()=>{
  const input={},initial=progress(null,input,'ko-KR',240),first=addPart(initial,0,'x'.repeat(20000));
  assert.throws(()=>addPart(first,1,''));assert.equal(first.parts.length,1);assert.equal(first.parts[0].length,20000);assert.equal(progress(first,input,'ko-KR',240),first);
  assert.deepEqual(progress({...first,parts:[null]},input,'ko-KR',240).parts,[]);
});
test('explicit restart creates a new plan without mutating the retained completed segments',()=>{
  const input={},first=addPart(progress(null,input,'ko-KR',240),0,'기존 결과');
  const fresh=progress(first,input,'ko-KR',240,true);assert.notEqual(fresh,first);assert.deepEqual(fresh.parts,[]);assert.deepEqual(first.parts,['기존 결과']);
  assert.equal(progress(first,input,'ko-KR',240,false),first);
  assert.equal(progress(first,input,'ko-KR',240,{}),first);
});
