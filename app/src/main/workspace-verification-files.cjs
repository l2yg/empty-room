const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {performance}=require('node:perf_hooks');

async function verificationFile(root,value,isCurrent=()=>true,capture=null){
  if(typeof root!=='string'||!path.isAbsolute(root)||typeof value!=='string'||!value||value.length>2000||path.isAbsolute(value)||path.win32.isAbsolute(value)||/^[a-z]:/i.test(value)||value.replaceAll('\\','/').split('/').includes('..')||/[\0*?]/.test(value))throw new Error('검증 대상은 현재 프로젝트 내부의 개별 상대 파일 경로로 지정해주세요.');
  if(value.includes(':'))throw new Error('검증 파일의 특수 스트림 경로는 지원하지 않습니다.');
  const base=path.basename(value).toLowerCase();
  if((base==='.env'||base.startsWith('.env.'))&&!['.env.sample','.env.example'].includes(base))throw new Error('환경 비밀 파일은 검증 해시 도구로 읽지 않습니다. 예제 설정을 사용하세요.');
  const started=performance.now(),check=()=>{if(!isCurrent())throw new Error('검증 파일을 확인하는 동안 작업이 중단되거나 연결이 변경됐습니다.');if(performance.now()-started>10000)throw new Error('검증 파일 읽기 시간 한도를 넘었습니다.');};check();
  const directory=await fs.promises.realpath(root),requested=path.resolve(directory,value),before=await fs.promises.lstat(requested),filename=await fs.promises.realpath(requested),relative=path.relative(directory,filename);
  if(!relative||relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative)||before.isSymbolicLink()||!before.isFile()||!Number.isSafeInteger(before.size)||before.size<0)throw new Error('검증 파일의 프로젝트 범위·일반 파일 여부·정확한 크기 정보를 확인해주세요.');
  check();const handle=await fs.promises.open(filename,'r');let result;
  try{
    const opened=await handle.stat();
    if(opened.dev!==before.dev||opened.ino!==before.ino||opened.size!==before.size||opened.mtimeMs!==before.mtimeMs||opened.ctimeMs!==before.ctimeMs)throw new Error('검증 파일을 여는 동안 원본이 변경됐습니다.');
    const hash=crypto.createHash('sha256'),buffer=Buffer.alloc(65536);let offset=0;
    while(true){check();const result=await handle.read(buffer,0,buffer.length,offset);if(!result.bytesRead)break;offset+=result.bytesRead;if(offset>opened.size)throw new Error('검증 파일 크기가 변경됐습니다.');hash.update(buffer.subarray(0,result.bytesRead));}
    const after=await handle.stat(),current=await fs.promises.lstat(requested);check();
    if(offset!==opened.size||after.size!==opened.size||after.mtimeMs!==opened.mtimeMs||after.ctimeMs!==opened.ctimeMs||current.dev!==opened.dev||current.ino!==opened.ino||current.size!==opened.size||current.mtimeMs!==opened.mtimeMs||current.ctimeMs!==opened.ctimeMs||current.isSymbolicLink()||await fs.promises.realpath(requested)!==filename)throw new Error('검증 파일을 읽는 동안 원본이나 경로가 변경됐습니다.');
    if(await fs.promises.realpath(root)!==directory)throw new Error('검증 파일을 읽는 동안 프로젝트 경로가 변경됐습니다.');
    check();
    if(capture)capture({requested,filename,dev:opened.dev,ino:opened.ino,size:opened.size,mtimeMs:opened.mtimeMs,ctimeMs:opened.ctimeMs});
    result={type:'project_file',path:relative.split(path.sep).join('/'),identity:crypto.createHash('sha256').update(filename.toLowerCase()).digest('hex'),sha256:hash.digest('hex'),size:offset,capturedAt:Date.now()/1000};
  }finally{await handle.close();}
  check();return result;
}
async function verificationFiles(root,values,isCurrent=()=>true){
  if(!Array.isArray(values)||!values.length||values.length>100||values.some(value=>typeof value!=='string'))throw new Error('검증 파일 묶음은 개별 상대 경로 1~100개로 지정해주세요.');
  const started=performance.now(),files=[],states=[];let size=0;
  const check=()=>{if(!isCurrent())throw new Error('검증 파일 묶음을 확인하는 동안 작업이 중단되거나 연결이 변경됐습니다.');if(performance.now()-started>10000)throw new Error('검증 파일 묶음의 읽기 시간 한도를 넘었습니다.');};
  if(typeof root!=='string'||!path.isAbsolute(root))throw new Error('검증 파일의 프로젝트 경로를 확인해주세요.');
  check();const directory=await fs.promises.realpath(root);check();
  for(const value of values){
    if(performance.now()-started>10000)throw new Error('검증 파일 묶음의 읽기 시간 한도를 넘었습니다.');
    if(await fs.promises.realpath(root)!==directory)throw new Error('검증 파일 묶음을 읽는 동안 프로젝트 경로가 변경됐습니다.');
    check();let state;const item=await verificationFile(directory,value,()=>isCurrent()&&performance.now()-started<=10000,value=>{state=value;});
    if(files.some(file=>file.identity===item.identity))throw new Error('같은 실제 경로의 파일을 묶음에 중복 지정할 수 없습니다.');
    if(state.ino&&states.some(previous=>previous.dev===state.dev&&previous.ino===state.ino))throw new Error('같은 실제 파일의 하드링크를 묶음에 중복 지정할 수 없습니다.');
    states.push(state);
    size+=item.size;if(!Number.isSafeInteger(size))throw new Error('검증 파일 묶음의 전체 크기를 정확하게 표시할 수 없습니다.');files.push(item);
  }
  for(const state of states){
    check();const current=await fs.promises.lstat(state.requested),filename=await fs.promises.realpath(state.requested);check();
    if(current.isSymbolicLink()||!current.isFile()||filename!==state.filename||current.dev!==state.dev||current.ino!==state.ino||current.size!==state.size||current.mtimeMs!==state.mtimeMs||current.ctimeMs!==state.ctimeMs)throw new Error('검증 파일 묶음을 읽는 동안 앞서 확인한 원본이나 경로가 변경됐습니다. 다시 확인해주세요.');
  }
  if(await fs.promises.realpath(root)!==directory)throw new Error('검증 파일 묶음을 읽는 동안 프로젝트 경로가 변경됐습니다.');
  check();files.sort((a,b)=>a.identity<b.identity?-1:a.identity>b.identity?1:0);
  const identity=crypto.createHash('sha256').update(JSON.stringify(files.map(file=>file.identity))).digest('hex'),sha256=crypto.createHash('sha256').update(JSON.stringify(files.map(file=>[file.identity,file.sha256,file.size]))).digest('hex');
  return {type:'project_files',path:'프로젝트 파일 '+files.length+'개 묶음',identity,sha256,size,capturedAt:Date.now()/1000,files};
}
module.exports={verificationFile,verificationFiles};
