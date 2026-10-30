const fs=require('node:fs');
const path=require('node:path');
const {spawn}=require('node:child_process');

class WorkspaceSpeech{
  constructor(){this.jobs=new Map();this.closed=false;}
  run(owner,params){
    if(this.closed||process.platform!=='win32')return Promise.reject(new Error('로컬 전사는 Windows 음성 인식 엔진을 사용합니다. 현재 환경에서는 지원하지 않습니다.'));
    if(!params||typeof params.jobId!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(params.jobId)||!['status','transcribe'].includes(params.action)||owner.isDestroyed())return Promise.reject(new Error('음성 처리 요청과 실행 창을 확인해주세요.'));
    if(this.jobs.size)return Promise.reject(new Error('진행 중인 로컬 음성 처리를 먼저 마치거나 중단해주세요.'));
    let audio;
    if(params.action==='transcribe'){
      if(typeof params.culture!=='string'||!/^[A-Za-z0-9-]{2,40}$/.test(params.culture)||!(params.bytes instanceof Uint8Array)||!params.bytes.length||params.bytes.length>3840000||params.bytes.length%2)return Promise.reject(new Error('선택한 인식 언어와 최대 2분의 16kHz 모노 음성을 확인해주세요.'));
      audio=Buffer.from(params.bytes).toString('base64');
    }
    const program=fs.readFileSync(path.join(__dirname,'workspace-speech.ps1'),'utf8'),executable=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
    return new Promise((resolve,reject)=>{
      const child=spawn(executable,['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-EncodedCommand',Buffer.from(program,'utf16le').toString('base64')],{windowsHide:true,stdio:['pipe','pipe','pipe']});
      const job={child,owner:owner.id,cancelled:false,exited:false},chunks=[];let size=0,finished=false,exitResolve;
      job.exit=new Promise(resolve=>{exitResolve=resolve;});
      this.jobs.set(params.jobId,job);
      const cancel=()=>{if(job.exited)return;job.cancelled=true;finish(new Error('로컬 음성 처리를 중단했거나 응답 기한이 지났습니다. 기존 음성은 유지합니다.'));child.kill();};job.cancel=cancel;owner.once('destroyed',cancel);
      const timer=setTimeout(cancel,params.action==='status'?10000:135000);
      const finish=(error,result)=>{if(finished)return;finished=true;clearTimeout(timer);if(error)reject(error);else resolve(result);};
      const cleanup=()=>{if(job.exited)return;job.exited=true;clearTimeout(timer);owner.removeListener('destroyed',cancel);if(this.jobs.get(params.jobId)===job)this.jobs.delete(params.jobId);exitResolve();};
      child.stdin.on('error',()=>{});child.stderr.on('data',()=>{});
      child.stdout.on('data',chunk=>{if(job.cancelled)return;size+=chunk.length;if(size>1024*1024){cancel();return;}chunks.push(chunk);});
      child.on('error',()=>{finish(new Error('Windows 음성 인식 도우미를 실행하거나 종료하지 못했습니다.'));if(!child.pid)cleanup();});
      child.once('close',(code)=>{
        cleanup();
        if(job.cancelled)return finish(new Error('로컬 음성 처리를 중단했거나 응답 기한이 지났습니다. 녹음은 유지합니다.'));
        try{const result=JSON.parse(Buffer.concat(chunks).toString('utf8').trim());if(code!==0||result?.ok!==true)throw new Error();
          if(params.action==='status'){if(!Array.isArray(result.languages)||result.languages.length>100||result.languages.some(item=>!item||typeof item.culture!=='string'||!/^[A-Za-z0-9-]{2,40}$/.test(item.culture)||typeof item.label!=='string'||item.label.length>300))throw new Error();}
          else if(typeof result.text!=='string'||result.text.length>20000||result.culture!==params.culture)throw new Error();
          finish(null,result);
        }catch{finish(new Error('Windows 음성 인식을 완료하지 못했습니다. 설치된 인식 언어와 녹음을 확인해주세요.'));}
      });
      child.stdin.end(JSON.stringify({action:params.action,culture:params.culture,audio}));audio=null;
    });
  }
  cancel(owner,id){const job=this.jobs.get(id),requested=!!job&&job.owner===owner.id&&!job.exited;if(requested)job.cancel();return {cancelRequested:requested};}
  close(){this.closed=true;return Promise.all([...this.jobs.values()].map(job=>new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('로컬 음성 도우미의 종료를 확인하지 못했습니다.')),5000);job.exit.then(()=>{clearTimeout(timer);resolve();});job.cancel();})));}
}
module.exports={WorkspaceSpeech};
