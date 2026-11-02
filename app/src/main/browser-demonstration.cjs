const crypto=require('node:crypto');
const {ipcMain}=require('electron');

class BrowserDemonstration {
  constructor(exchange){
    this.exchange=exchange;this.session=null;
    ipcMain.on('room:browser-demo-event',(event,data)=>{
      const session=this.session;
      if(!session?.active||event.sender!==session.contents||event.senderFrame!==session.contents.mainFrame||data?.token!==session.token)return;
      if(Date.now()>=session.expires){this.finish('time-limit');return;}
      if(data.kind==='ended'){if(!session.navigating)this.finish('page-ended');return;}
      if(session.navigating)return;
      if(!['click','change'].includes(data.kind)||typeof data.label!=='string'||!data.label||data.label.length>180)return;
      const step=(data.kind==='click'?'클릭: ':'입력/선택 변경: ')+data.label;
      if(session.steps.at(-1)!==step)session.steps.push(step);
      if(session.steps.length>=30)this.finish('step-limit');
    });
  }
  async start(contents){
    if(this.session)throw new Error('이전 시연 기록을 먼저 가져오거나 버려주세요.');
    if(!/^https?:\/\//i.test(contents.getURL()))throw new Error('일반 HTTP·HTTPS 페이지에서 시연을 시작하세요.');
    const session={contents,token:crypto.randomUUID(),active:true,steps:[],expires:Date.now()+120000,origin:new URL(contents.getURL()).origin,generation:0,navigating:false};this.session=session;
    session.changed=()=>{if(this.session===session)this.finish('page-ended');};
    session.navigate=(details,url,inPlace,isMainFrame)=>{
      if(this.session!==session||!session.active)return;
      const main=typeof details?.isMainFrame==='boolean'?details.isMainFrame:isMainFrame;
      if(main!==true)return;
      const target=typeof details?.url==='string'?details.url:url;
      try{if(new URL(target).origin!==session.origin){this.finish('origin-changed');return;}}catch{this.finish('origin-changed');return;}
      if(details?.isSameDocument===true||inPlace===true)return;
      const previousToken=session.token;session.token=crypto.randomUUID();session.navigating=true;session.generation++;
      try{contents.send('room:browser-vault-demo-stop',{token:previousToken});}catch{this.finish('page-ended');}
    };
    session.loaded=()=>{
      if(this.session!==session||!session.active||!session.navigating)return;
      if(Date.now()>=session.expires){this.finish('time-limit');return;}
      try{if(new URL(contents.getURL()).origin!==session.origin){this.finish('origin-changed');return;}}catch{this.finish('origin-changed');return;}
      session.navigating=false;
      if(session.steps.at(-1)!=='같은 사이트의 다음 화면으로 이동')session.steps.push('같은 사이트의 다음 화면으로 이동');
      if(session.steps.length>=30){this.finish('step-limit');return;}
      const generation=session.generation;
      this.arm(session).catch(()=>{if(this.session===session&&session.active&&generation===session.generation)this.finish('recording-unavailable');});
    };
    contents.on('did-start-navigation',session.navigate);contents.on('did-finish-load',session.loaded);contents.once('destroyed',session.changed);
    session.timer=setTimeout(()=>{if(this.session===session)this.finish('time-limit');},120000);
    try{
      await this.arm(session);
      if(this.session!==session||!session.active)throw new Error();
      return {started:true};
    }catch{if(this.session===session){this.finish('start-failed');this.session=null;}throw new Error('시연 기록을 시작하지 못했습니다. 페이지 로딩과 직접 조작 상태를 확인하세요.');}
  }
  async arm(session){
    if(Date.now()>=session.expires){this.finish('time-limit');return;}
    const generation=session.generation;
    try{
      const result=await this.exchange(session.contents,'demo-start',{token:session.token});
      if(this.session!==session||!session.active||generation!==session.generation)return;
      if(!result.ok||new URL(session.contents.getURL()).origin!==session.origin)throw new Error();
    }catch(error){if(this.session===session&&session.active&&generation===session.generation)throw error;}
  }
  finish(reason){
    const session=this.session;if(!session?.active)return;
    session.active=false;session.reason=reason;clearTimeout(session.timer);
    session.contents.removeListener('did-start-navigation',session.navigate);session.contents.removeListener('did-finish-load',session.loaded);session.contents.removeListener('destroyed',session.changed);
    try{if(!session.contents.isDestroyed())session.contents.send('room:browser-vault-demo-stop',{token:session.token});}catch{}
  }
  stop(discard=false){
    if(!this.session)return {steps:[],reason:'no-recording'};
    this.finish('user-stopped');const session=this.session;this.session=null;
    return {steps:discard?[]:session.steps,reason:session.reason};
  }
}
module.exports={BrowserDemonstration};
