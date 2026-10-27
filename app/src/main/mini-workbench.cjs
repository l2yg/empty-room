const { app, BrowserWindow, ipcMain, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { ForegroundWindow } = require('./foreground-window.cjs');

const PANELS=new Set(['chat','sessions','agents','approvals','settings']);

class MiniWorkbench {
  constructor({main,getRun,getIconBounds,onSelect,onVisibility,onFull,parent=null,chatId=null}) {
    this.main=main;this.getRun=getRun;this.onSelect=onSelect;this.onVisibility=onVisibility;
    this.onFull=onFull;
    this.getIconBounds=getIconBounds;
    this.parent=parent;this.chatId=chatId;this.chats=new Map();this.chatOpen=false;
    this.foreground=parent?parent.foreground:new ForegroundWindow();
    this.regions=[];this.visible=false;this.pending='chat';this.selected=null;
    if(!parent)ipcMain.handle('room:workbench',async(event,action,params={})=>{
      const target=[this,...this.chats.values()].find(item=>item.ownsFrame(event));
      if(!target)throw new Error('허용되지 않은 작업실 요청입니다.');
      return target.handle(event,action,params);
    });
  }

  async handle(event,action,params={}) {
      if(!this.owns(event))throw new Error('허용되지 않은 작업실 요청입니다.');
      if(action==='init')return {panel:this.pending,runId:this.chatId||this.selected,projectRoot:this.projectRoot||this.parent?.projectRoot||'',desktop:this.desktop(),placement:this.launchArea,cliWorker:this.pendingCli};
      if(action==='cli-consumed'){this.pendingCli=null;return;}
      if(action==='retry'){this.rendererReady=false;this.window.webContents.reload();return;}
      if(action==='startup-failed'){
        this.startupError=typeof params.message==='string'?params.message.slice(0,800):'작업실 초기화 실패';
        console.error('미니 작업실 초기화:',this.startupError);
        try{fs.writeFileSync(path.join(app.getPath('userData'),'mini-workbench-error.json'),JSON.stringify({time:new Date().toISOString(),message:this.startupError,chatId:this.chatId}),'utf8');}catch{}
        if(this.visible)this.window.showInactive();return;
      }
      if(action==='present') {
        this.rendererReady=true;
        if(!this.visible||!this.window||this.window.isDestroyed())return false;
        this.window.showInactive();
        if(this.pendingFocus){this.pendingFocus=false;this.window.moveTop();this.window.focus();}
        if(!this.parent){clearTimeout(this.foregroundStart);this.foregroundStart=setTimeout(()=>{if(this.visible&&!this.closed)this.foreground.start();},250);}
        this.send('room:event',{type:'workbench.visibility',visible:true});return true;
      }
      if(action==='open-chat')return (this.parent||this).openChat(params.runId,{suspended:params.suspended===true,workerId:params.workerId});
      if(action==='snap-dock')return this.snapDock(params);
      if(action==='place-panel')return this.placePanel(params);
      if(action==='open-agents') {
        const owner=this.parent||this;
        if(this.chatId){owner.selected=this.chatId;owner.onSelect(this.chatId);owner.send('room:event',{type:'workbench.selection',runId:this.chatId});}
        const panel=this.regions.find(item=>item.id==='floating-chat');
        if(this.parent&&panel){
          const anchor=this.regionBounds(panel);
          owner.panelAreas||=new Map();owner.panelAreas.set('floating-agents',{anchor,area:screen.getDisplayNearestPoint({x:Math.round(anchor.x+anchor.width/2),y:Math.round(anchor.y+anchor.height/2)}).workArea});
        }
        owner.open('agents');return;
      }
      if(action==='collapse-chats') {
        if(typeof params.collapsed!=='boolean')throw new Error('접힘 상태를 확인해주세요.');
        const owner=this.parent||this;owner.chatsCollapsed=params.collapsed;
        for(const chat of owner.chats.values())if(chat.chatOpen){if(params.collapsed)chat.hide({suspend:true});else chat.open();}
        return;
      }
      if(action==='open') {this.open(params.panel);return;}
      if(action==='hide') {this.hide();return;}
      if(action==='full') {this.onFull();return;}
      if(action==='select') {
        if(this.chatId&&params.runId!==this.chatId)throw new Error('이 창은 선택한 대화 전용입니다.');
        if(params.runId!==null&&(typeof params.runId!=='string'||!this.getRun(params.runId)))throw new Error('작업을 다시 선택해주세요.');
        this.selected=params.runId;this.onSelect(this.selected);
        this.send('room:event',{type:'workbench.selection',runId:this.selected});return;
      }
      if(action==='regions') {
        if(!Array.isArray(params.items)||params.items.length>40)throw new Error('패널 영역을 확인해주세요.');
        this.regions=params.items.filter(item=>['x','y','width','height'].every(key=>Number.isFinite(item[key]))&&item.width>0&&item.height>0)
          .map(item=>({id:typeof item.id==='string'?item.id.slice(0,100):'',x:item.x,y:item.y,width:item.width,height:item.height}));
        this.modal=params.modal===true;this.dragging=params.dragging===true;
        if(Number.isFinite(params.viewportWidth)&&params.viewportWidth>0&&Number.isFinite(params.viewportHeight)&&params.viewportHeight>0)this.viewport={width:params.viewportWidth,height:params.viewportHeight};
        if(this.detailsOpen!==(params.detailsOpen===true)){this.detailsOpen=params.detailsOpen===true;this.onVisibility(this.visible);}
        return;
      }
      throw new Error('허용되지 않은 작업실 동작입니다.');
  }

  ownsFrame(event) {return !!this.window&&!this.window.isDestroyed()&&event.sender===this.window.webContents&&event.senderFrame===this.window.webContents.mainFrame;}
  geometry() {const bounds=this.window.getBounds();return {bounds,scaleX:this.viewport?bounds.width/this.viewport.width:1,scaleY:this.viewport?bounds.height/this.viewport.height:1};}
  regionBounds(item) {const {bounds,scaleX,scaleY}=this.geometry();return {x:bounds.x+item.x*scaleX,y:bounds.y+item.y*scaleY,width:item.width*scaleX,height:item.height*scaleY};}
  owner(event) {return [this,...this.chats.values()].find(item=>item.ownsFrame(event));}
  owns(event) {return this.ownsFrame(event)||[...this.chats.values()].some(item=>item.ownsFrame(event));}
  send(channel,value) {
    if(this.window&&!this.window.isDestroyed())this.window.webContents.send(channel,value);
    if(channel==='room:terminal-event'||(channel==='room:event'&&(!value.type?.startsWith('workbench.')||['workbench.project','workbench.agents'].includes(value.type))))for(const chat of this.chats.values())chat.send(channel,value);
  }

  openChat(runId,{suspended=false,workerId}={}) {
    if(typeof runId!=='string'||!this.getRun(runId))throw new Error('열 대화를 다시 선택해주세요.');
    if(workerId!==undefined&&workerId!=='coordinator'&&!this.getRun(runId).workers.some(worker=>worker.id===workerId))throw new Error('참여자를 다시 선택해주세요.');
    let chat=this.chats.get(runId);
    if(!chat){
      chat=new MiniWorkbench({main:this.main,getRun:this.getRun,getIconBounds:this.getIconBounds,onSelect:()=>{},onVisibility:()=>this.onVisibility(this.visible),onFull:this.onFull,parent:this,chatId:runId});
      chat.selected=runId;chat.chatOffset=(this.chats.size%6)*32;this.chats.set(runId,chat);
    }
    chat.chatOpen=true;
    if(workerId!==undefined)chat.pendingCli=workerId;
    if(!suspended){this.chatsCollapsed=false;chat.launchArea=this.chatArea();chat.pendingFocus=true;chat.open();}
    this.publishChats();return runId;
  }

  publishChats() {this.send('room:event',{type:'workbench.chats',ids:[...this.chats.values()].filter(chat=>chat.chatOpen).map(chat=>chat.chatId)});}

  placePanel(params) {
    if(!this.window||typeof params.id!=='string'||!['x','y','width','height'].every(key=>Number.isFinite(params[key]))||params.width<=0||params.height<=0)return null;
    const root=this.parent||this,origin=this.window.getBounds(),context=this.panelAreas?.get(params.id),preferred=context?.area||this.launchArea||root.chatArea(),now=Date.now(),obstacles=[];
    const {scaleX,scaleY}=this.geometry();
    for(const owner of [root,...root.chats.values()]){
      if(!owner.visible||!owner.window||owner.window.isDestroyed())continue;
      for(const item of owner.regions)if(owner!==this||item.id!==params.id)obstacles.push(owner.regionBounds(item));
      for(const [id,item] of owner.placements||[])if(item.until>now&&(owner!==this||id!==params.id))obstacles.push(item);
    }
    const icon=this.getIconBounds?.();if(icon)obstacles.push(icon);
    const areas=[preferred,...screen.getAllDisplays().map(display=>display.workArea).filter(area=>area.x!==preferred.x||area.y!==preferred.y)];
    for(const area of areas){
      const width=params.width*scaleX,height=params.height*scaleY;if(width>area.width-24||height>area.height-24)continue;
      const x=Math.max(area.x+12,Math.min(area.x+area.width-width-12,context?context.anchor.x+context.anchor.width+12:origin.x+params.x*scaleX)),y=Math.max(area.y+12,Math.min(area.y+area.height-height-12,context?context.anchor.y:origin.y+params.y*scaleY));
      const xs=[x,area.x+12,...obstacles.flatMap(item=>[item.x+item.width+12,item.x-width-12])];
      const ys=[y,area.y+12,...obstacles.flatMap(item=>[item.y+item.height+12,item.y-height-12])];
      const candidates=xs.flatMap(left=>ys.map(top=>({x:left,y:top,width,height}))).filter(point=>point.x>=area.x+12&&point.y>=area.y+12&&point.x+width<=area.x+area.width-12&&point.y+height<=area.y+area.height-12&&!obstacles.some(item=>point.x<item.x+item.width+12&&point.x+width+12>item.x&&point.y<item.y+item.height+12&&point.y+height+12>item.y));
      candidates.sort((a,b)=>Math.hypot(a.x-x,a.y-y)-Math.hypot(b.x-x,b.y-y));
      if(candidates[0]){const target=candidates[0];this.placements||=new Map();this.placements.set(params.id,{...target,until:now+1200});return {x:(target.x-origin.x)/scaleX,y:(target.y-origin.y)/scaleY};}
    }
    return null;
  }

  chatArea() {
    const item=this.regions.find(item=>item.id==='floating-dock'),dock=item&&this.window?this.regionBounds(item):null;
    const icon=this.getIconBounds?.();
    const point=dock?{x:Math.round(dock.x+dock.width/2),y:Math.round(dock.y+dock.height/2)}:icon?{x:Math.round(icon.x+icon.width/2),y:Math.round(icon.y+icon.height/2)}:screen.getCursorScreenPoint();
    return screen.getDisplayNearestPoint(point).workArea;
  }

  snapDock(params) {
    if(this.parent||!this.window||!['x','y','width','height'].every(key=>Number.isFinite(params[key]))||params.width<=0||params.height<=0)return null;
    const bounds=this.window.getBounds(),scaleX=Number.isFinite(params.viewportWidth)&&params.viewportWidth>0?bounds.width/params.viewportWidth:1,scaleY=Number.isFinite(params.viewportHeight)&&params.viewportHeight>0?bounds.height/params.viewportHeight:1;
    const x=bounds.x+params.x*scaleX,y=bounds.y+params.y*scaleY,width=params.width*scaleX,height=params.height*scaleY;
    const area=screen.getDisplayNearestPoint({x:Math.round(x+width/2),y:Math.round(y+height/2)}).workArea;
    const centerX=area.x+(area.width-width)/2,centerY=area.y+(area.height-height)/2;
    const heights=[area.y+12,centerY,area.y+area.height-height-12].sort((a,b)=>Math.abs(y-a)-Math.abs(y-b));
    const nearX=Math.abs(x-centerX)<=Math.min(120,area.width*.08),nearY=Math.abs(y-heights[0])<=72;
    if(!nearX&&!nearY)return null;
    const obstacles=[];
    for(const owner of [this,...this.chats.values()]) {
      if(!owner.visible||!owner.window||owner.window.isDestroyed())continue;
      for(const item of owner.regions)if(owner!==this||item.id!=='floating-dock')obstacles.push(owner.regionBounds(item));
    }
    const icon=this.getIconBounds?.();if(icon)obstacles.push(icon);
    const targetX=nearX?centerX:x,targetY=nearY?heights[0]:y;
    const positions=[targetY,y,...obstacles.flatMap(item=>[item.y-height-12,item.y+item.height+12])];
    const candidates=positions.map(top=>({x:targetX,y:top})).filter(point=>point.x>=area.x&&point.x+width<=area.x+area.width&&point.y>=area.y&&point.y+height<=area.y+area.height&&Math.abs(point.y-targetY)<=200&&!obstacles.some(item=>point.x<item.x+item.width+12&&point.x+width+12>item.x&&point.y<item.y+item.height+12&&point.y+height+12>item.y));
    candidates.sort((a,b)=>Math.abs(a.y-targetY)-Math.abs(b.y-targetY));
    const target=candidates[0];return target?{x:(target.x-bounds.x)/scaleX,y:(target.y-bounds.y)/scaleY,topPinned:Math.abs(target.y-area.y-12)<1}:null;
  }

  desktop() {
    const areas=screen.getAllDisplays().map(display=>display.workArea);
    const x=Math.min(...areas.map(area=>area.x)),y=Math.min(...areas.map(area=>area.y));
    const bounds={x,y,width:Math.max(...areas.map(area=>area.x+area.width))-x,height:Math.max(...areas.map(area=>area.y+area.height))-y};
    return {bounds,areas};
  }

  open(panel='chat',anchor) {
    if(!PANELS.has(panel))throw new Error('알 수 없는 패널입니다.');
    this.pending=panel;
    const wasVisible=this.visible;
    if(this.window&&!this.window.isDestroyed()&&!this.visible)this.reposition();
    if(!this.window||this.window.isDestroyed()) {
      const area=this.desktop().bounds;
      this.window=new BrowserWindow({...area,show:false,frame:false,transparent:true,backgroundColor:'#00000000',
        maxWidth:area.width,maxHeight:area.height,
        resizable:false,hasShadow:false,skipTaskbar:true,alwaysOnTop:true,title:'empty-room · 미니 작업실',
        webPreferences:{preload:path.join(__dirname,'../preload/index.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}});
      this.window.removeMenu();this.window.setAlwaysOnTop(true,'floating');
      this.window.setMaximumSize(area.width,area.height);
      this.window.setBounds(area);
      this.window.setIgnoreMouseEvents(true,{forward:true});this.ignoring=true;
      this.window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
      this.window.webContents.on('will-navigate',event=>event.preventDefault());
      this.window.on('blur',()=>{
        const icon=this.getIconBounds?.(),cursor=screen.getCursorScreenPoint();
        if(icon&&cursor.x>=icon.x&&cursor.x<=icon.x+icon.width&&cursor.y>=icon.y&&cursor.y<=icon.y+icon.height)return;
        if(!this.dialogOpen)this.send('room:event',{type:'workbench.blur'});
      });
      this.window.on('close',event=>{if(!this.closed){event.preventDefault();this.hide();}});
      this.window.on('focus',()=>{
        if(this.parent){this.parent.chats.delete(this.chatId);this.parent.chats.set(this.chatId,this);this.parent.publishChats();}
      });
      this.window.loadFile(path.join(__dirname,'../renderer/index.html'),{query:{miniWorkbench:'1',...(this.chatId?{miniChat:this.chatId,chatOffset:String(this.chatOffset||0)}:{})}}).catch(error=>{console.error('미니 작업실 로드 실패:',error.message);this.hide();});
      this.timer=setInterval(()=>this.hitTest(),24);
    }
    this.visible=true;this.onVisibility(true);
    if(this.rendererReady)this.send('room:event',{type:wasVisible?'workbench.reveal':'workbench.open',panel,runId:this.selected,placement:this.launchArea,cliWorker:this.pendingCli});
    if(!this.chatsCollapsed)for(const chat of this.chats.values())if(chat.chatOpen){chat.launchArea=this.chatArea();chat.open();}
  }

  hitTest() {
    if(!this.visible||!this.window||this.window.isDestroyed())return;
    const cursor=screen.getCursorScreenPoint(),bounds=this.window.getBounds();
    const owner=this.parent||this,dock=owner.regions.find(item=>item.id==='floating-dock');
    if(dock&&owner.window&&!owner.window.isDestroyed()){
      const rect=owner.regionBounds(dock),{scaleX,scaleY}=this.geometry(),width=Math.min(380*scaleX,rect.width),globalY=rect.y+rect.height+10;
      const area=screen.getDisplayNearestPoint({x:Math.round(rect.x+rect.width/2),y:Math.round(rect.y)}).workArea;
      const anchor={x:(rect.x+(rect.width-width)/2-bounds.x)/scaleX,y:(globalY-bounds.y)/scaleY,width:width/scaleX,height:Math.max(100,(area.y+area.height-globalY-12)/scaleY)};
      const signature=JSON.stringify(anchor);if(this.toastAnchor!==signature){this.toastAnchor=signature;this.send('room:event',{type:'workbench.toast-anchor',...anchor});}
    }
    const foreground=BrowserWindow.getFocusedWindow()||this.dialogOpen?null:this.foreground.current();
    const dimmed=foreground?this.regions.filter(item=>{const rect=this.regionBounds(item);return item.id&&rect.x<foreground.x+foreground.width&&rect.x+rect.width>foreground.x&&rect.y<foreground.y+foreground.height&&rect.y+rect.height>foreground.y;}).map(item=>item.id):[];
    const signature=JSON.stringify(dimmed);
    if(this.occlusion!==signature){this.occlusion=signature;this.send('room:event',{type:'workbench.occlusion',ids:dimmed});}
    const geometry=this.geometry(),x=(cursor.x-bounds.x)/geometry.scaleX,y=(cursor.y-bounds.y)/geometry.scaleY;
    const icon=this.getIconBounds?.();
    const overIcon=icon&&cursor.x>=icon.x&&cursor.x<=icon.x+icon.width&&cursor.y>=icon.y&&cursor.y<=icon.y+icon.height;
    const hit=!overIcon&&(this.dragging||this.modal||this.regions.some(item=>x>=item.x&&x<=item.x+item.width&&y>=item.y&&y<=item.y+item.height));
    if(this.ignoring!==!hit){this.ignoring=!hit;this.window.setIgnoreMouseEvents(!hit,{forward:true});}
  }

  reposition() {
    if(!this.window||this.window.isDestroyed())return;
    const desktop=this.desktop();
    const previous=this.window.getBounds();
    if(['x','y','width','height'].some(key=>previous[key]!==desktop.bounds[key])){
      this.window.setMaximumSize(desktop.bounds.width,desktop.bounds.height);
      this.window.setBounds(desktop.bounds);
      this.send('room:event',{type:'workbench.desktop',desktop});
    }
    for(const chat of this.chats.values())chat.reposition();
  }
  hide({suspend=false}={}) {
    clearTimeout(this.foregroundStart);
    this.visible=false;this.modal=false;this.dragging=false;this.onVisibility(false);
    this.send('room:event',{type:'workbench.visibility',visible:false});
    if(this.window&&!this.window.isDestroyed())this.window.hide();
    for(const chat of this.chats.values())chat.hide({suspend:true});
    if(this.parent&&!suspend){this.chatOpen=false;this.parent.publishChats();}
  }
  close() {this.closed=true;clearTimeout(this.foregroundStart);clearInterval(this.timer);for(const chat of this.chats.values())chat.close();if(this.window&&!this.window.isDestroyed())this.window.destroy();if(!this.parent){this.foreground.close();ipcMain.removeHandler('room:workbench');}}
}

module.exports={MiniWorkbench};
