const fs=require('node:fs');
const path=require('node:path');
const {containedFile}=require('./local-files.cjs');

function registerProjectFiles(agent,files,{home,attachments,withStatus=false}) {
  const root=agent.projectRoot||home,registered=[];
  const unique=Array.isArray(files)?[...new Set(files)]:[];
  const result=()=>withStatus?{attachments:registered,requested:unique.length,failed:Math.max(0,unique.length-registered.length)}:registered;
  if(!Array.isArray(files)||!fs.existsSync(root))return result();
  for(const value of unique){
    if(typeof value!=='string'||value.length>4096)continue;
    try{
      const file=containedFile(root,path.resolve(root,value));
      if(!file||!fs.statSync(file).isFile())continue;
      registered.push(...attachments.register([file]));
    }catch{}
  }
  return result();
}

module.exports={registerProjectFiles};
