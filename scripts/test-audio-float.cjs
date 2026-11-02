const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {EventEmitter}=require('node:events');
const {readWave,inspectAudio,exportAudio}=require('../app/src/main/workspace-audio-trim.cjs');
const {WorkspaceSpeechWav}=require('../app/src/main/workspace-speech-wav.cjs');

function wave(samples,{extended=false,channels=1,mask=0,fact=true,bits=32,validBits=32,tag=3}={}){
  const formatSize=extended?40:18,dataHeader=20+formatSize+(fact?12:0),bytes=Buffer.alloc(dataHeader+8+samples.length*4);
  bytes.write('RIFF');bytes.writeUInt32LE(bytes.length-8,4);bytes.write('WAVEfmt ',8);bytes.writeUInt32LE(formatSize,16);
  bytes.writeUInt16LE(extended?65534:tag,20);bytes.writeUInt16LE(channels,22);bytes.writeUInt32LE(8000,24);bytes.writeUInt32LE(8000*channels*4,28);bytes.writeUInt16LE(channels*4,32);bytes.writeUInt16LE(bits,34);
  if(extended){bytes.writeUInt16LE(22,36);bytes.writeUInt16LE(validBits,38);bytes.writeUInt32LE(mask,40);Buffer.from('0300000000001000800000aa00389b71','hex').copy(bytes,44);}
  if(fact){bytes.write('fact',dataHeader-12);bytes.writeUInt32LE(4,dataHeader-8);bytes.writeUInt32LE(samples.length/channels,dataHeader-4);}
  bytes.write('data',dataHeader);bytes.writeUInt32LE(samples.length*4,dataHeader+4);
  samples.forEach((sample,index)=>bytes.writeFloatLE(sample,dataHeader+8+index*4));return bytes;
}

async function fixture(t,bytes){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'empty-room-float-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const filename=path.join(root,'source.wav');await fs.writeFile(filename,bytes);
  return {root,filename,attachments:{get:id=>({id,path:filename,name:'source.wav'})}};
}

test('float WAV inspection preserves unclipped peaks and extended channel metadata',async t=>{
  for(const extended of [false,true]){
    const bytes=wave([0,-0,.5,-.5,2,-2],{extended,channels:2,mask:extended?3:0}),value=await fixture(t,bytes);
    const info=await inspectAudio(value.attachments,{id:'source'});
    assert.equal(info.floating,true);assert.equal(info.extended,extended);assert.equal(info.channels,2);assert.equal(info.bitsPerSample,32);assert.equal(info.frames,3);assert.deepEqual(info.peaks,[0,.5,2]);
  }
});

test('float trim copies sample bytes and writes the selected frame count into fact',async t=>{
  const original=wave([0,-0,.5,-.5,2,-2],{extended:true,channels:2,mask:3}),value=await fixture(t,original),source=await readWave(value.attachments,'source');
  let saved;
  const result=await exportAudio({attachments:value.attachments,showSaveDialog:async()=>({filePath:path.join(value.root,'copy.wav')}),writeFile:async(filename,bytes)=>{saved=Buffer.from(bytes);}},
    {id:'source',revision:source.revision,startFrame:1,endFrame:3});
  assert.equal(result.saved,true);assert.equal(saved.readUInt32LE(68),2);
  assert.deepEqual(saved.subarray(20,60),original.subarray(20,60));
  assert.deepEqual(saved.subarray(80),original.subarray(source.info.dataStart+8));
  await fs.writeFile(path.join(value.root,'copy.wav'),saved);
  const reopened=await readWave({get:()=>({path:path.join(value.root,'copy.wav'),name:'copy.wav'})},'copy');
  assert.equal(reopened.info.frames,2);assert.equal(reopened.info.channelMask,3);assert.equal(reopened.info.floating,true);
  assert.deepEqual(await fs.readFile(value.filename),original);
});

test('float gain keeps floating point precision and does not clip amplitudes to unity',async t=>{
  const original=wave([4,-4,.5,-.5]),value=await fixture(t,original),source=await readWave(value.attachments,'source');let saved;
  await exportAudio({attachments:value.attachments,showSaveDialog:async()=>({filePath:path.join(value.root,'gain.wav')}),writeFile:async(filename,bytes)=>{saved=Buffer.from(bytes);}},
    {id:'source',revision:source.revision,startFrame:0,endFrame:4,gain:.5});
  const data=58;assert.deepEqual(Array.from({length:4},(_,index)=>saved.readFloatLE(data+index*4)),[2,-2,.25,-.25]);
  assert.equal(saved.readUInt16LE(20),3);assert.equal(saved.readUInt16LE(34),32);
});

test('float WAV rejects nonfinite samples missing or inconsistent fact and invalid precision',async t=>{
  const invalid=[wave([NaN]),wave([Infinity]),wave([-Infinity]),wave([0],{fact:false}),wave([0],{bits:64}),wave([0],{extended:true,validBits:24})];
  const wrongFact=wave([0]);wrongFact.writeUInt32LE(2,46);invalid.push(wrongFact);
  for(const bytes of invalid){const value=await fixture(t,bytes);await assert.rejects(readWave(value.attachments,'source'));}
});

test('float fades operate per frame on every channel and keep extended eight-channel layout',async t=>{
  const original=wave(Array(32).fill(2),{extended:true,channels:8,mask:0x63f}),value=await fixture(t,original),source=await readWave(value.attachments,'source');let saved;
  await exportAudio({attachments:value.attachments,showSaveDialog:async()=>({filePath:path.join(value.root,'fade.wav')}),writeFile:async(filename,bytes)=>{saved=Buffer.from(bytes);}},
    {id:'source',revision:source.revision,startFrame:0,endFrame:4,fadeInFrames:2,fadeOutFrames:2});
  for(let frame=0;frame<4;frame++)for(let channel=0;channel<8;channel++)assert.equal(saved.readFloatLE(80+(frame*8+channel)*4),[0,2,2,0][frame]);
  assert.deepEqual(saved.subarray(20,60),original.subarray(20,60));
});

test('integer PCM keeps its original sample bytes and does not acquire a float fact chunk',async t=>{
  const original=Buffer.alloc(48);original.write('RIFF');original.writeUInt32LE(40,4);original.write('WAVEfmt ',8);original.writeUInt32LE(16,16);original.writeUInt16LE(1,20);original.writeUInt16LE(1,22);original.writeUInt32LE(8000,24);original.writeUInt32LE(8000,28);original.writeUInt16LE(1,32);original.writeUInt16LE(8,34);original.write('data',36);original.writeUInt32LE(3,40);Buffer.from([0,128,255]).copy(original,44);
  const value=await fixture(t,original),source=await readWave(value.attachments,'source');let saved;
  assert.equal(source.info.floating,false);
  await exportAudio({attachments:value.attachments,showSaveDialog:async()=>({filePath:path.join(value.root,'pcm.wav')}),writeFile:async(filename,bytes)=>{saved=Buffer.from(bytes);}},
    {id:'source',revision:source.revision,startFrame:0,endFrame:3});
  assert.deepEqual(saved,original);
});

test('speech float segments keep fmt samples and per-segment fact without exposing a source path',async t=>{
  for(const extended of [false,true]){
    const original=wave(Array(121).fill(.5),{extended});original.writeUInt32LE(1,24);original.writeUInt32LE(4,28);
    const value=await fixture(t,original),speech=new WorkspaceSpeechWav(),owner=new EventEmitter();owner.id=extended?2:1;owner.isDestroyed=()=>false;t.after(()=>speech.close());
    const selected=await speech.select(owner,async()=>({filePaths:[value.filename]}));
    assert.equal(selected.floating,true);assert.equal(selected.duration,121);assert.equal(Object.hasOwn(selected,'path'),false);
    for(const [index,frames]of [[0,120],[1,1]]){
      const segment=speech.segment(owner,{token:selected.token,index});
      assert.equal(segment.fingerprint,selected.fingerprint);assert.ok(segment.wave instanceof Uint8Array);assert.equal(segment.bytes,undefined);
      const bytes=Buffer.from(segment.wave),dataStart=extended?80:58;
      assert.deepEqual(bytes.subarray(20,extended?60:38),original.subarray(20,extended?60:38));
      assert.equal(bytes.readUInt32LE(dataStart-12),frames);
      assert.deepEqual(bytes.subarray(dataStart),original.subarray(dataStart+index*120*4,dataStart+(index*120+frames)*4));
      const filename=path.join(value.root,'segment-'+index+'.wav');await fs.writeFile(filename,bytes);
      const reopened=await readWave({get:()=>({path:filename,name:'segment.wav'})},'segment');assert.equal(reopened.info.frames,frames);assert.equal(reopened.info.floating,true);
    }
    assert.throws(()=>speech.segment(owner,{token:selected.token,index:2}));
    assert.throws(()=>speech.segment({...owner,id:99,isDestroyed:()=>false},{token:selected.token,index:0}));
    speech.release(owner,selected.token);assert.throws(()=>speech.segment(owner,{token:selected.token,index:0}));
  }
});
