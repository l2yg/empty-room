const fs=require('node:fs');
const path=require('node:path');
const {containedFile}=require('./local-files.cjs');

function registerProjectFiles(agent,files,{home,attachments}) {
  const root=agent.projectRoot||home,registered=[];
  if(!Array.isArray(files)||!fs.existsSync(root))return registered;
  for(const value of [...new Set(files)]){
    if(typeof value!=='string'||value.length>4096)continue;
    try{
      const file=containedFile(root,path.resolve(root,value));
      if(!file||!fs.statSync(file).isFile())continue;
      registered.push(...attachments.register([file]));
    }catch{}
  }
  return registered;
}

module.exports={registerProjectFiles};
