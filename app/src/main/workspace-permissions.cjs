const {isDeepStrictEqual}=require('node:util');

const record=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
const keys=(value,allowed)=>record(value)&&Object.keys(value).every(key=>allowed.includes(key));
const text=value=>typeof value==='string'&&value.length>0&&value.length<=10000&&!value.includes('\0');

function validPermissions(value) {
  if(!keys(value,['network','fileSystem']))return false;
  if(value.network!=null&&(!keys(value.network,['enabled'])||value.network.enabled!=null&&typeof value.network.enabled!=='boolean'))return false;
  const fs=value.fileSystem;if(fs==null)return true;
  if(!keys(fs,['read','write','entries','globScanMaxDepth']))return false;
  if(fs.globScanMaxDepth!=null&&(!Number.isSafeInteger(fs.globScanMaxDepth)||fs.globScanMaxDepth<1))return false;
  for(const key of ['read','write'])if(fs[key]!=null&&(!Array.isArray(fs[key])||fs[key].length>100||!fs[key].every(text)||new Set(fs[key]).size!==fs[key].length))return false;
  if(fs.entries!=null){
    if(!Array.isArray(fs.entries)||fs.entries.length>100)return false;
    for(const entry of fs.entries){
      if(!keys(entry,['access','path'])||!['read','write','deny'].includes(entry.access))return false;
      const path=entry.path;if(!record(path))return false;
      if(path.type==='path'){if(!keys(path,['type','path'])||!text(path.path))return false;}
      else if(path.type==='glob_pattern'){if(!keys(path,['type','pattern'])||!text(path.pattern))return false;}
      else if(path.type==='special'){if(!keys(path,['type','value'])||!record(path.value)||!text(path.value.kind))return false;try{if(JSON.stringify(path.value).length>10000)return false;}catch{return false;}}
      else return false;
    }
  }
  return true;
}

function grantPermissions(requested,selected) {
  if(!validPermissions(requested)||!validPermissions(selected))throw new Error('요청된 권한 형식을 확인해주세요.');
  const result={};
  if(selected.network?.enabled){if(requested.network?.enabled!==true)throw new Error('요청하지 않은 네트워크 권한입니다.');result.network={enabled:true};}
  const source=requested.fileSystem||{},choice=selected.fileSystem||{},fs={};
  for(const key of ['read','write']){
    const values=choice[key]||[];if(values.some(path=>!source[key]?.includes(path)))throw new Error('요청하지 않은 파일 접근 범위입니다.');
    if(values.length)fs[key]=[...values];
  }
  const entries=choice.entries||[];
  if(entries.some(entry=>!(source.entries||[]).some(original=>isDeepStrictEqual(original,entry))))throw new Error('요청하지 않은 파일 접근 규칙입니다.');
  if(entries.some((entry,index)=>entries.slice(0,index).some(previous=>isDeepStrictEqual(previous,entry))))throw new Error('같은 파일 접근 규칙을 중복 선택할 수 없습니다.');
  if(choice.globScanMaxDepth!=null&&choice.globScanMaxDepth!==source.globScanMaxDepth)throw new Error('요청한 파일 검색 깊이를 변경할 수 없습니다.');
  const grants=entries.filter(entry=>entry.access!=='deny');
  if(grants.length||Object.keys(fs).length){
    const restrictions=(source.entries||[]).filter(entry=>entry.access==='deny');
    if(grants.length||restrictions.length)fs.entries=structuredClone([...grants,...restrictions]);
    if(source.globScanMaxDepth!=null)fs.globScanMaxDepth=source.globScanMaxDepth;
    result.fileSystem=fs;
  }
  return result;
}

function permissionWritePaths(granted){
  if(!validPermissions(granted))throw new Error('허용할 파일 권한을 확인해주세요.');
  const fs=granted.fileSystem||{},files=[...(fs.write||[])];
  for(const entry of fs.entries||[]){
    if(entry.access!=='write')continue;
    if(entry.path.type!=='path')throw new Error('쓰기 권한은 소유권을 확인할 개별 파일 경로로만 허용할 수 있습니다. 패턴·특수 경로 대신 개별 파일을 요청하세요.');
    files.push(entry.path.path);
  }
  return [...new Set(files)];
}

module.exports={validPermissions,grantPermissions,permissionWritePaths};
