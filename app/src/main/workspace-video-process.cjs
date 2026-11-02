const fs=require('node:fs');
const path=require('node:path');
const {spawn}=require('node:child_process');

class WorkspaceVideoProcess{
  constructor({spawnProcess=spawn,platform=process.platform}={}){this.spawnProcess=spawnProcess;this.platform=platform;this.job=null;this.closed=false;}
  run(owner,params){
    if(this.closed||this.platform!=='win32'||owner.isDestroyed())return Promise.reject(new Error('Windows 미디어 변환을 사용할 수 없는 환경이거나 창이 닫혔습니다.'));
    if(this.job)return Promise.reject(new Error('이전 영상 처리의 종료를 기다려주세요.'));
    if(!params||Object.keys(params).some(key=>!['jobId','action','input','output','start','end','quality'].includes(key))||typeof params.jobId!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(params.jobId)||!['inspect','trim'].includes(params.action)||typeof params.input!=='string'||params.input.length>4096||params.input.includes('\0')||!path.win32.isAbsolute(params.input))return Promise.reject(new Error('영상 처리 요청과 원본 경로를 확인해주세요.'));
    if(params.action==='trim'&&(typeof params.output!=='string'||params.output.length>4096||params.output.includes('\0')||!path.win32.isAbsolute(params.output)||path.win32.extname(params.output).toLowerCase()!=='.mp4'||path.win32.normalize(params.output).toLowerCase()===path.win32.normalize(params.input).toLowerCase()||!Number.isFinite(params.start)||!Number.isFinite(params.end)||params.start<0||params.end<=params.start||params.end>3600||!['hd720p','hd1080p'].includes(params.quality)))return Promise.reject(new Error('영상 사본 경로·구간·화질을 확인해주세요.'));
    if(params.action==='inspect'&&['output','start','end','quality'].some(key=>params[key]!==undefined))return Promise.reject(new Error('영상 분석에는 원본만 지정해주세요.'));
    const program=fs.readFileSync(path.join(__dirname,'workspace-video.ps1'),'utf8'),executable=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
    return new Promise((resolve,reject)=>{
      let child;try{child=this.spawnProcess(executable,['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-EncodedCommand',Buffer.from(program,'utf16le').toString('base64')],{windowsHide:true,stdio:['pipe','pipe','pipe']});}catch{reject(new Error('Windows 영상 도우미를 시작하지 못했습니다.'));return;}
      const chunks=[],job={owner,id:params.jobId,child,cancelled:false};let size=0,failure=null,settled=false,exitResolve;
      job.exit=new Promise(resolve=>{exitResolve=resolve;});this.job=job;
      const finish=(error,result)=>{if(settled)return;settled=true;clearTimeout(timer);owner.removeListener('destroyed',cancel);if(this.job===job)this.job=null;exitResolve();if(error)reject(error);else resolve(result);};
      const cancel=()=>{job.cancelled=true;try{child.kill();}catch{failure=new Error('영상 도우미 종료를 요청하지 못했습니다.');}};job.cancel=cancel;owner.once('destroyed',cancel);
      const timer=setTimeout(cancel,params.action==='inspect'?30000:600000);
      child.stdin.on('error',()=>{failure=new Error('영상 도우미에 요청을 전달하지 못했습니다.');cancel();});child.stderr.on('data',()=>{});
      child.stdout.on('data',chunk=>{if(job.cancelled)return;size+=chunk.length;if(size>65536){failure=new Error('영상 도우미 응답 한도를 넘었습니다.');cancel();return;}chunks.push(chunk);});
      child.on('error',()=>{failure=new Error('Windows 영상 도우미를 실행하거나 종료하지 못했습니다.');if(!child.pid)finish(failure);});
      child.once('close',code=>{
        if(job.cancelled||failure){finish(failure||new Error('영상 처리를 중단했거나 응답 기한이 지났습니다.'));return;}
        try{
          const result=JSON.parse(Buffer.concat(chunks).toString('utf8').trim());
          if(code!==0||result?.ok!==true)throw new Error();
          if(params.action==='inspect'&&(!Number.isFinite(result.duration)||result.duration<=0||result.duration>3600||!Number.isSafeInteger(result.width)||result.width<1||result.width>16384||!Number.isSafeInteger(result.height)||result.height<1||result.height>16384||!Number.isSafeInteger(result.bitrate)||result.bitrate<0))throw new Error();
          if(params.action==='trim'&&(result.quality!==params.quality||!Number.isFinite(result.duration)||Math.abs(result.duration-(params.end-params.start))>.001))throw new Error();
          finish(null,result);
        }catch{finish(new Error('Windows 미디어 변환을 완료하지 못했습니다. 지원 코덱과 선택 구간을 확인해주세요.'));}
      });
      const {jobId,...packet}=params;try{child.stdin.end(JSON.stringify(packet));}catch{failure=new Error('영상 도우미에 요청을 전달하지 못했습니다.');cancel();}
    });
  }
  cancel(owner,id){const job=this.job,matched=!!job&&job.owner===owner&&job.id===id;if(matched)job.cancel();return {cancelRequested:matched};}
  async close(){this.closed=true;const job=this.job;if(!job)return;job.cancel();let timer;try{await Promise.race([job.exit,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('영상 도우미의 종료를 확인하지 못했습니다.')),5000);})]);}finally{clearTimeout(timer);}}
}
module.exports={WorkspaceVideoProcess};
