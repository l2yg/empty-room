const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {performance}=require('node:perf_hooks');
const {WorkspaceArtifactOutbox}=require('../app/src/main/workspace-artifact-outbox.cjs');

async function fingerprintFixture(options={},action){
  const original={lstat:fs.promises.lstat,open:fs.promises.open};
  const bytes=Buffer.from('artifact'),metadata={dev:1,ino:2,size:bytes.length,mtimeMs:3,ctimeMs:4,isFile:()=>true,isSymbolicLink:()=>false};
  const attachment={path:path.resolve('fixture-artifact.txt'),size:bytes.length};
  const budget={remaining:1024,deadline:performance.now()+30000};
  let stats=0,closed=0;
  fs.promises.lstat=async()=>{
    stats++;
    if(stats===2){
      assert.equal(closed,1);
      if(options.finalError)throw new Error('fixture final lookup');
      if(options.finalExpired)budget.deadline=-1;
      return {...metadata,...options.current};
    }
    return metadata;
  };
  fs.promises.open=async()=>({
    stat:async()=>metadata,
    read:async(buffer,offset,length,position)=>{if(options.readError)throw new Error('fixture read');const count=bytes.copy(buffer,offset,position,Math.min(position+length,bytes.length));return {bytesRead:count};},
    close:async()=>{closed++;if(options.closeExpired)budget.deadline=-1;if(options.closeError)throw new Error('fixture close');}
  });
  try{
    const outbox=new WorkspaceArtifactOutbox({getPath:()=>path.resolve('fixture-store')});
    await action({outbox,attachment,budget,bytes,counts:()=>({stats,closed})});
  }finally{fs.promises.lstat=original.lstat;fs.promises.open=original.open;}
}

test('artifact fingerprint returns the digest only after closing and rechecking its path',async()=>{
  await fingerprintFixture({},async({outbox,attachment,budget,bytes,counts})=>{
    assert.deepEqual(await outbox.fingerprint(attachment,budget),{sha256:crypto.createHash('sha256').update(bytes).digest('hex'),size:bytes.length});
    assert.deepEqual(counts(),{stats:2,closed:1});assert.equal(budget.remaining,1024-bytes.length);
  });
});

test('artifact fingerprint refuses path replacement metadata changes and symbolic links',async()=>{
  for(const current of [{dev:9},{ino:9},{size:9},{mtimeMs:9},{ctimeMs:9},{isFile:()=>false},{isSymbolicLink:()=>true}]){
    await fingerprintFixture({current},async({outbox,attachment,budget,counts})=>{
      await assert.rejects(outbox.fingerprint(attachment,budget),/원본 파일 경로/);assert.equal(counts().closed,1);
    });
  }
});

test('artifact fingerprint keeps close and final lookup inside its overall deadline',async()=>{
  for(const option of ['closeExpired','finalExpired'])await fingerprintFixture({[option]:true},async({outbox,attachment,budget,counts})=>{
    await assert.rejects(outbox.fingerprint(attachment,budget),/대기 한도/);assert.equal(counts().closed,1);
  });
});

test('artifact fingerprint propagates read close and final lookup failure without returning a digest',async()=>{
  for(const option of ['readError','closeError','finalError'])await fingerprintFixture({[option]:true},async({outbox,attachment,budget,counts})=>{
    await assert.rejects(outbox.fingerprint(attachment,budget),/fixture/);assert.equal(counts().closed,1);
  });
});

test('verified artifact restore cannot bypass a changed final path with allowUnverified',async()=>{
  await fingerprintFixture({current:{ino:9}},async({outbox,attachment,bytes})=>{
    const stored={sha256:crypto.createHash('sha256').update(bytes).digest('hex'),size:bytes.length};
    await assert.rejects(outbox.verify({attachment},stored,true),/원본 파일 경로/);
  });
});
