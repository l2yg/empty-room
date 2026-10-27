const { BrowserWindow, ipcMain, screen, Tray, Menu } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { miniTransition } = require('./mini-transition.cjs');
const { MiniWorkbench } = require('./mini-workbench.cjs');

const FINISHED = new Set(['completed', 'failed', 'stopped', 'blocked']);

class MiniMode {
  constructor({ app, main, backend, ready }) {
    this.app=app; this.main=main; this.backend=backend; this.ready=ready;
    this.settingsFile=path.join(app.getPath('userData'),'mini-mode.json');
    this.saved={}; this.runs=new Map(); this.mode='full'; this.expanded=false;
    this.workbench=new MiniWorkbench({main,getRun:id=>this.runs.get(id),getIconBounds:()=>{
      if(this.mode!=='mini'||!this.window||this.window.isDestroyed())return null;
      const bounds=this.window.getBounds();
      return {x:bounds.x+(this.side==='right'?bounds.width-72:8),y:bounds.y+(this.vertical==='bottom'?bounds.height-72:8),width:64,height:64};
    },onSelect:id=>{
      this.selectedRunId=id;this.main.webContents.send('room:event',{type:'workbench.selection',runId:id});this.publish();
    },onVisibility:()=>this.publish(),onFull:()=>this.full()});
    this.anchor=null; this.drag=null; this.error=''; this.pendingClose=null;
    try { const saved=JSON.parse(fs.readFileSync(this.settingsFile,'utf8'));if(saved&&typeof saved==='object')this.saved=saved; } catch {}
    this.autoMinimize=this.saved.autoMinimize!==false;
    if (Number.isFinite(this.saved.x)&&Number.isFinite(this.saved.y)) this.anchor={x:this.saved.x,y:this.saved.y};
    ipcMain.handle('room:display-mode',(event,mode,params={})=>{
      this.trust(event,this.main);
      if(mode==='settings')return {autoMinimize:this.autoMinimize};
      if(mode==='auto-minimize') {
        if(typeof params?.enabled!=='boolean')throw new Error('올바르지 않은 자동 전환 설정입니다.');
        this.autoMinimize=params.enabled;this.persist();return {autoMinimize:this.autoMinimize};
      }
      if(mode!=='mini') throw new Error('허용되지 않은 화면 모드입니다.');
      this.enter();
    });
    this.onMinimize=()=>{
      if(this.closed||!this.autoMinimize||this.mode!=='full')return;
      try {this.enter({animate:true});} catch(error) {console.error('미니 모드 전환 실패:',error.message);this.full();}
    };
    this.main.on('minimize',this.onMinimize);
    this.onBlur=()=>{
      clearTimeout(this.blurTimer);
      this.blurTimer=setTimeout(()=>{
        if(this.closed||!this.autoMinimize||this.mode!=='full'||this.main.isDestroyed()||this.main.isFocused()||this.dialogOpen)return;
        if(BrowserWindow.getFocusedWindow())return;
        try {this.enter();}catch(error){console.error('미니 모드 전환 실패:',error.message);}
      },250);
    };
    this.main.on('blur',this.onBlur);
    this.fullBounds=this.main.getBounds();
    this.onFullBounds=()=>{if(this.mode==='full'&&!this.main.isMinimized())this.fullBounds=this.main.getBounds();};
    this.main.on('move',this.onFullBounds);this.main.on('resize',this.onFullBounds);
    this.onRestore=()=>{if(!this.closed&&this.mode==='mini')this.full();};
    this.main.on('restore',this.onRestore);
    ipcMain.handle('room:mini',async(event,action,params={})=>{
      this.trust(event,this.window);
      if(action==='snapshot') return this.snapshot();
      if(action==='toggle') {
        if(this.drag)return;
        this.toggleWorkbench();
        return;
      }
      if(action==='collapse') { this.setExpanded(false); return; }
      if(action==='full') { this.full(); return; }
      if(action==='drag-start') {
        clearTimeout(this.pendingClose);this.pendingClose=null;this.motion=null;
        const cursor=screen.getCursorScreenPoint();
        this.drag={cursor,anchor:{...this.anchor},bounds:this.window.getBounds(),samples:[{...cursor,time:Date.now()}],moved:false};return;
      }
      if(action==='drag-end') {
        if(this.drag)this.tick();
        const drag=this.drag,moved=drag?.moved===true;this.drag=null;
        const samples=drag?.samples||[],first=samples[0],last=samples.at(-1);
        const elapsed=last&&first?last.time-first.time:0;
        let vx=elapsed>0?(last.x-first.x)/elapsed*.55:0,vy=elapsed>0?(last.y-first.y)/elapsed*.55:0;
        if(moved) {
          const bounds=this.window.getBounds(),area=screen.getDisplayNearestPoint(this.anchor).workArea;
          const offsetX=this.anchor.x-bounds.x,offsetY=this.anchor.y-bounds.y;
          const minX=area.x-offsetX,minY=area.y-offsetY;
          const maxX=Math.max(minX,area.x+area.width-80-offsetX),maxY=Math.max(minY,area.y+area.height-80-offsetY);
          const x=bounds.x<=minX+12?minX:bounds.x>=maxX-12?maxX:bounds.x;
          const y=bounds.y<=minY+12?minY:bounds.y>=maxY-12?maxY:bounds.y;
          if(x!==bounds.x||y!==bounds.y||x===minX||x===maxX||y===minY||y===maxY) {
            this.window.setPosition(x,y);this.anchor={x:this.anchor.x+x-bounds.x,y:this.anchor.y+y-bounds.y};vx=0;vy=0;
          }
        }
        const speed=Math.hypot(vx,vy),limit=.9;
        if(speed>limit){vx*=limit/speed;vy*=limit/speed;}
        if(moved&&!params?.cancelled&&!params?.reducedMotion&&Math.hypot(vx,vy)>.08) {
          const bounds=this.window.getBounds();
          this.motion={x:bounds.x,y:bounds.y,vx,vy,time:Date.now(),offsetX:this.anchor.x-bounds.x,offsetY:this.anchor.y-bounds.y,area:screen.getDisplayNearestPoint(this.anchor).workArea};
        } else if(moved) {this.layout();this.persist();}
        if(drag&&!moved&&!params?.cancelled&&params?.toggleOnClick)this.toggleWorkbench();
        return {moved};
      }
      if(action==='stop') {
        const run=this.runs.get(params?.runId);
        if(!run)throw new Error('중단할 작업을 다시 확인해주세요.');
        if(run&&!FINISHED.has(run.status)) { await this.ready; await this.backend.request('run.stop',{runId:run.id}); }
        return;
      }
      throw new Error('허용되지 않은 미니 모드 요청입니다.');
    });
    this.onEvent=event=>{
      if(event.type==='run.updated'&&event.run) this.runs.set(event.run.id,event.run);
      if(event.type==='runtime.disconnected') this.error=event.message;
      if(event.type==='run.updated'||event.type==='runtime.disconnected') this.publish();
    };
    backend.on('event',this.onEvent);
    this.ready.then(async()=>{
      const runs=await backend.request('run.list');
      for(const run of runs) {
        const cached=this.runs.get(run.id);
        if(!cached||(cached.sequence||0)<=(run.sequence||0))this.runs.set(run.id,run);
      }
      this.publish();
    }).catch(error=>{this.error=error.message;this.publish();});
    this.onDisplay=()=>{this.motion=null;if(this.window&&!this.window.isDestroyed())this.layout();this.workbench.reposition();};
    screen.on('display-added',this.onDisplay);screen.on('display-removed',this.onDisplay);screen.on('display-metrics-changed',this.onDisplay);
  }

  trust(event,target) {
    if(!this.closed&&target===this.main&&this.workbench.owns(event))return;
    if(this.closed||!target||target.isDestroyed()||event.sender!==target.webContents||event.senderFrame!==target.webContents.mainFrame) throw new Error('허용되지 않은 화면 요청입니다.');
  }

  toggleWorkbench() {
    if(this.workbench.visible)this.workbench.hide();
    else {
      if(!this.workbench.window)this.workbench.selected=this.current()?.id||null;
      this.workbench.open('chat',this.anchor);
    }
  }

  current() {
    if(this.selectedRunId&&this.runs.has(this.selectedRunId))return this.runs.get(this.selectedRunId);
    const runs=[...this.runs.values()].sort((a,b)=>b.updatedAt-a.updatedAt);
    return runs.find(run=>!FINISHED.has(run.status))||runs[0];
  }

  snapshot() {
    const run=this.current(), active=[...this.runs.values()].filter(item=>!FINISHED.has(item.status)).length;
    const approvals=run?.approvals?.filter(item=>item.status==='pending').length||0;
    return {appearance:this.appearance||0,workbenchOpen:this.workbench.visible,workbenchDetails:this.workbench.visible&&(this.workbench.detailsOpen===true||[...this.workbench.chats.values()].some(chat=>chat.visible&&chat.detailsOpen)),expanded:this.expanded,side:this.side||'left',vertical:this.vertical||'top',active,error:this.error,
      run:run?{id:run.id,title:String(run.prompt||'작업실').slice(0,200),status:run.status,approvals,
        workers:(run.workers||[]).map(worker=>({id:worker.id,role:worker.role||worker.id,status:worker.status})),
        activity:(run.messages||[]).slice(-3).map(item=>({source:item.source||'작업실',body:String(item.body||'').slice(0,160)}))}:null};
  }

  publish() { if(this.window&&!this.window.isDestroyed())this.window.webContents.send('room:mini-state',this.snapshot()); }

  persist() {
    try {
      fs.mkdirSync(path.dirname(this.settingsFile),{recursive:true});
      fs.writeFileSync(this.settingsFile,JSON.stringify({mode:this.mode,autoMinimize:this.autoMinimize,...this.anchor}));
    } catch(error) { console.error('미니 모드 설정 저장 실패:',error.message); }
  }

  create() {
    if(this.window&&!this.window.isDestroyed())return;
    clearInterval(this.timer);this.ignoring=undefined;this.miniReady=false;
    this.window=new BrowserWindow({width:80,height:80,show:false,frame:false,transparent:true,
      backgroundColor:'#00000000',resizable:false,maximizable:false,minimizable:false,hasShadow:false,
      skipTaskbar:true,alwaysOnTop:true,title:'empty-room · 미니',
      webPreferences:{preload:path.join(__dirname,'../preload/mini.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}});
    this.window.setAlwaysOnTop(true,'floating');
    this.window.removeMenu();
    this.window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    this.window.webContents.on('will-navigate',event=>event.preventDefault());
    this.window.once('ready-to-show',()=>{this.miniReady=true;this.showMini();});
    this.window.webContents.on('did-finish-load',()=>{this.publish();this.showMini();});
    this.window.webContents.on('did-fail-load',()=>{this.error='미니 화면을 열지 못했습니다. 전체 앱에서 다시 시도해주세요.';this.full();});
    this.window.on('blur',()=>{if(!this.drag&&this.expanded)this.setExpanded(false);});
    this.window.on('close',event=>{if(!this.closed){event.preventDefault();this.full();}});
    this.window.loadFile(path.join(__dirname,'../renderer/mini.html')).catch(error=>{
      console.error('미니 화면 로드 실패:',error.message);if(!this.closed)this.full();
    });
    this.layout();
    this.timer=setInterval(()=>this.tick(),16);
  }

  showMini() {
    if(this.closed||this.mode!=='mini'||!this.miniReady||!this.window||this.window.isDestroyed())return;
    this.window.setAlwaysOnTop(true,'floating');
    this.window.showInactive();this.publish();
  }

  layout() {
    if(this.pendingClose&&!this.expanded)return;
    const display=this.anchor?screen.getDisplayNearestPoint(this.anchor):screen.getPrimaryDisplay();
    const area=display.workArea;
    this.anchor ||= {x:area.x+area.width-100,y:area.y+area.height-120};
    this.anchor.x=Math.round(Math.max(area.x,Math.min(this.anchor.x,area.x+area.width-80)));
    this.anchor.y=Math.round(Math.max(area.y,Math.min(this.anchor.y,area.y+area.height-80)));
    const width=this.panelSpace?Math.min(360,area.width):80,height=this.panelSpace?Math.min(470,area.height):80;
    this.side=this.anchor.x+width<=area.x+area.width?'left':'right';
    this.vertical=this.anchor.y+height<=area.y+area.height?'top':'bottom';
    const x=Math.max(area.x,Math.min(this.side==='left'?this.anchor.x:this.anchor.x+80-width,area.x+area.width-width));
    const y=Math.max(area.y,Math.min(this.vertical==='top'?this.anchor.y:this.anchor.y+80-height,area.y+area.height-height));
    this.window.setBounds({x,y,width,height});this.publish();
  }

  setExpanded(value) {
    this.motion=null;
    clearTimeout(this.pendingClose);this.pendingClose=null;
    this.expanded=value;
    if(value)this.panelSpace=true;
    if(value) { this.layout();this.window.show();this.window.focus(); }
    else {
      this.publish();
      this.pendingClose=setTimeout(()=>{this.pendingClose=null;if(!this.closed&&!this.expanded&&!this.drag&&!this.motion)this.layout();},520);
    }
  }

  tick() {
    if(this.closed||this.mode!=='mini'||!this.window||this.window.isDestroyed())return;
    const cursor=screen.getCursorScreenPoint();
    if(this.drag) {
      const dx=cursor.x-this.drag.cursor.x,dy=cursor.y-this.drag.cursor.y;
      const now=Date.now();
      this.drag.samples.push({...cursor,time:now});
      this.drag.samples=this.drag.samples.filter(sample=>now-sample.time<=100);
      if(Math.hypot(dx,dy)>5&&!this.drag.moved) {
        this.drag.moved=true;
        if(this.expanded)this.setExpanded(false);
      }
      if(this.drag.moved) {
        const x=this.drag.bounds.x+dx,y=this.drag.bounds.y+dy;
        this.window.setPosition(x,y);
        this.anchor={x:this.drag.anchor.x+dx,y:this.drag.anchor.y+dy};
      }
      this.ignore(false);return;
    }
    if(this.motion) {
      const motion=this.motion,now=Date.now(),dt=Math.min(32,now-motion.time);motion.time=now;
      const damping=Math.exp(-.01*dt),distance=(1-damping)/.01;
      motion.x+=motion.vx*distance;motion.y+=motion.vy*distance;
      motion.vx*=damping;motion.vy*=damping;
      const bounds=this.window.getBounds(),area=motion.area;
      const minX=area.x-motion.offsetX,minY=area.y-motion.offsetY;
      const maxX=Math.max(minX,area.x+area.width-80-motion.offsetX),maxY=Math.max(minY,area.y+area.height-80-motion.offsetY);
      if(motion.x<=minX||motion.x>=maxX||motion.y<=minY||motion.y>=maxY) {
        motion.x=Math.max(minX,Math.min(motion.x,maxX));motion.y=Math.max(minY,Math.min(motion.y,maxY));motion.vx=0;motion.vy=0;
      }
      const x=Math.round(motion.x),y=Math.round(motion.y);
      this.window.setPosition(x,y);this.anchor={x:x+motion.offsetX,y:y+motion.offsetY};
      if(Math.hypot(motion.vx,motion.vy)<.018){this.motion=null;this.layout();this.persist();}
    }
    const bounds=this.window.getBounds(),x=cursor.x-bounds.x,y=cursor.y-bounds.y;
    const iconX=this.side==='right'?bounds.width-68:12,iconY=this.vertical==='bottom'?bounds.height-68:12;
    const inside=(left,top,width,height,radius)=>{
      if(x<left||y<top||x>left+width||y>top+height)return false;
      const cx=Math.max(left+radius,Math.min(x,left+width-radius)),cy=Math.max(top+radius,Math.min(y,top+height-radius));
      return Math.hypot(x-cx,y-cy)<=radius;
    };
    const icon=inside(iconX-3,iconY-3,62,62,22);
    if(icon&&Date.now()-(this.lastRaised||0)>160){this.lastRaised=Date.now();this.window.moveTop();}
    const panel=this.expanded&&inside(20,this.vertical==='bottom'?24:88,bounds.width-40,bounds.height-112,22);
    this.ignore(!icon&&!panel);
  }

  ignore(value) { if(this.ignoring===value)return;this.ignoring=value;this.window.setIgnoreMouseEvents(value,{forward:true}); }

  enter({animate=false}={}) {
    const previous=this.transition;this.transition=null;previous?.cancel();this.transitioning=false;
    clearTimeout(this.blurTimer);clearTimeout(this.pendingClose);this.pendingClose=null;
    this.mode='mini';this.appearance=(this.appearance||0)+1;
    this.create();this.drag=null;this.motion=null;this.expanded=false;this.layout();
    if(!this.tray) {
      this.tray=new Tray(path.join(__dirname,'../../resources/app-icon.png'));
      this.tray.setToolTip('empty-room');
      this.tray.setContextMenu(Menu.buildFromTemplate([
        {label:'전체 앱 열기',click:()=>this.full()}, {label:'미니 모드',click:()=>this.enter()},
        {type:'separator'}, {label:'앱 종료',click:()=>this.app.quit()}
      ]));
      this.tray.on('double-click',()=>this.full());
    }
    this.main.setSkipTaskbar(false);
    if(!this.main.isMinimized())this.main.minimize();
    this.showMini();
    if(animate) {
      const transition=miniTransition(this.main,this.fullBounds||this.main.getNormalBounds(),{x:this.anchor.x+12,y:this.anchor.y+12,width:56,height:56});
      this.transition=transition;
      transition.finished.then(()=>{
        if(this.transition!==transition)return;
        this.transition=null;this.transitioning=false;
        this.showMini();
      });
    }
    this.persist();
  }

  full() {
    this.workbench.hide();
    const transition=this.transition;this.transition=null;this.transitioning=false;transition?.cancel();
    this.mode='full';this.drag=null;this.motion=null;this.expanded=false;
    if(this.window&&!this.window.isDestroyed())this.window.hide();
    if(!this.main.isDestroyed()){if(this.main.isMinimized())this.main.restore();this.main.show();this.main.focus();}
    this.persist();
  }

  close() {
    this.closed=true;clearInterval(this.timer);clearTimeout(this.pendingClose);
    clearTimeout(this.blurTimer);this.main.removeListener('blur',this.onBlur);
    this.transition?.cancel();this.transition=null;
    this.backend.off('event',this.onEvent);
    this.main.removeListener('minimize',this.onMinimize);
    this.main.removeListener('restore',this.onRestore);
    this.main.removeListener('move',this.onFullBounds);this.main.removeListener('resize',this.onFullBounds);
    screen.off('display-added',this.onDisplay);screen.off('display-removed',this.onDisplay);screen.off('display-metrics-changed',this.onDisplay);
    this.tray?.destroy();if(this.window&&!this.window.isDestroyed())this.window.destroy();
    this.workbench.close();
    ipcMain.removeHandler('room:mini');ipcMain.removeHandler('room:display-mode');
  }
}

module.exports={MiniMode};
