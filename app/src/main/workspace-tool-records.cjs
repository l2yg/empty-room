function clipText(value,maximum){
  let result=value.slice(0,maximum);
  if(result.length<value.length&&/[\uD800-\uDBFF]/.test(result.at(-1)||''))result=result.slice(0,-1);
  return result;
}

function toolDetails(type,title,description,files){
  const original=typeof description==='string'?description:JSON.stringify(description)??'';
  const details={type,title,description:clipText(original,12000),files:[],totalFiles:files.length,filesTruncated:false,descriptionTruncated:original.length>12000};
  const size=()=>Buffer.byteLength(JSON.stringify(details),'utf8');
  while(size()>20000&&details.description.length){details.description=clipText(details.description,Math.floor(details.description.length*0.75));details.descriptionTruncated=true;}
  for(const file of files){
    if(details.files.length>=100){details.filesTruncated=true;break;}
    const originalPath=String(file.path??''),path=clipText(originalPath,4096);
    const candidate={path,kind:clipText(String(file.kind??'update'),30),...(path.length<originalPath.length?{pathTruncated:true}:{})};
    details.files.push(candidate);
    if(size()>20000){details.files.pop();details.filesTruncated=true;break;}
    if(candidate.pathTruncated)details.filesTruncated=true;
  }
  if(details.files.length<files.length)details.filesTruncated=true;
  return details;
}

function fileChangeBody(files){
  const lines=[];let length=0;
  for(const file of files){
    const path=String(file.path??''),shown=clipText(path,5000),line=clipText(String(file.kind??'update'),30)+' · '+shown+(shown.length<path.length?' …':'');
    if(length+line.length+1>100000)break;
    lines.push(line);length+=line.length+1;
  }
  if(lines.length<files.length)lines.push('파일 목록에서 나머지 '+(files.length-lines.length)+'개를 생략했습니다.');
  return lines.join('\n');
}
module.exports={toolDetails,fileChangeBody};
