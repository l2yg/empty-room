const { BrowserWindow, ipcMain, screen } = require('electron');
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
      if(action==='init')return {panel:this.pending,runId:this.chatId||this.selected,projectRoot:this.projectRoot||this.parent?.projectRoot||'',desktop:this.desktop()};
      if(action==='open-chat')return (this.parent||this).openChat(params.runId,{suspended:params.suspended===true});
      if(action==='snap-dock')return this.snapDock(params);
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
        if(this.detailsOpen!==(params.detailsOpen===true)){this.detailsOpen=params.detailsOpen===true;this.onVisibility(this.visible);}
        return;
      }
      throw new Error('허용되지 않은 작업실 동작입니다.');
  }

  ownsFrame(event) {return !!this.window&&!this.window.isDestroyed()&&event.sender===this.window.webContents&&event.senderFrame===this.window.webContents.mainFrame;}
  owner(event) {return [this,...this.chats.values()].find(item=>item.ownsFrame(event));}
  owns(event) {return this.ownsFrame(event)||[...this.chats.values()].some(item=>item.ownsFrame(event));}
  send(channel,value) {
    if(this.window&&!this.window.isDestroyed())this.window.webContents.send(channel,value);
    if(channel==='room:terminal-event'||(channel==='room:event'&&(!value.type?.startsWith('workbench.')||['workbench.project','workbench.agents'].includes(value.type))))for(const chat of this.chats.values())chat.send(channel,value);
  }

  openChat(runId,{suspended=false}={}) {
    if(typeof runId!=='string'||!this.getRun(runId))throw new Error('열 대화를 다시 선택해주세요.');
    let chat=this.chats.get(runId);
    if(!chat){
      chat=new MiniWorkbench({main:this.main,getRun:this.getRun,getIconBounds:this.getIconBounds,onSelect:()=>{},onVisibility:()=>this.onVisibility(this.visible),onFull:this.onFull,parent:this,chatId:runId});
      chat.selected=runId;chat.chatOffset=(this.chats.size%6)*32;this.chats.set(runId,chat);
    }
    chat.chatOpen=true;
    if(!suspended){this.chatsCollapsed=false;chat.open();chat.window.moveTop();chat.window.focus();}
    this.publishChats();return runId;
  }

  publishChats() {this.send('room:event',{type:'workbench.chats',ids:[...this.chats.values()].filter(chat=>chat.chatOpen).map(chat=>chat.chatId)});}

  snapDock(params) {
    if(this.parent||!this.window||!['x','y','width','height'].every(key=>Number.isFinite(params[key]))||params.width<=0||params.height<=0)return null;
    const bounds=this.window.getBounds(),x=bounds.x+params.x,y=bounds.y+params.y,width=params.width,height=params.height;
    const area=screen.getDisplayNearestPoint({x:Math.round(x+width/2),y:Math.round(y+height/2)}).workArea;
    const centerX=area.x+(area.width-width)/2,centerY=area.y+(area.height-height)/2;
    const nearX=Math.abs(x-centerX)<=Math.min(120,area.width*.08),nearY=Math.abs(y-centerY)<=72;
    if(!nearX&&!nearY)return null;
    const obstacles=[];
    for(const owner of [this,...this.chats.values()]) {
      if(!owner.visible||!owner.window||owner.window.isDestroyed())continue;
      const origin=owner.window.getBounds();
      for(const item of owner.regions)if(owner!==this||item.id!=='floating-dock')obstacles.push({x:origin.x+item.x,y:origin.y+item.y,width:item.width,height:item.height});
    }
    const icon=this.getIconBounds?.();if(icon)obstacles.push(icon);
    const targetX=nearX?centerX:x,targetY=nearY?centerY:y;
    const positions=[targetY,y,...obstacles.flatMap(item=>[item.y-height-12,item.y+item.height+12])];
    const candidates=positions.map(top=>({x:targetX,y:top})).filter(point=>point.x>=area.x&&point.x+width<=area.x+area.width&&point.y>=area.y&&point.y+height<=area.y+area.height&&Math.abs(point.y-targetY)<=200&&!obstacles.some(item=>point.x<item.x+item.width+12&&point.x+width+12>item.x&&point.y<item.y+item.height+12&&point.y+height+12>item.y));
    candidates.sort((a,b)=>Math.abs(a.y-targetY)-Math.abs(b.y-targetY));
    const target=candidates[0];return target?{x:target.x-bounds.x,y:target.y-bounds.y}:null;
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
    this.foreground.start();
    if(this.window&&!this.window.isDestroyed()&&!this.visible)this.reposition();
    if(!this.window||this.window.isDestroyed()) {
      const area=this.desktop().bounds;
      this.window=new BrowserWindow({...area,show:false,frame:false,transparent:true,backgroundColor:'#00000000',
        resizable:false,hasShadow:false,skipTaskbar:true,alwaysOnTop:true,title:'empty-room · 미니 작업실',
        webPreferences:{preload:path.join(__dirname,'../preload/index.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}});
      this.window.removeMenu();this.window.setAlwaysOnTop(true,'floating');
      this.window.setIgnoreMouseEvents(true,{forward:true});this.ignoring=true;
      this.window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
      this.window.webContents.on('will-navigate',event=>event.preventDefault());
      this.window.webContents.once('did-finish-load',()=>{if(this.visible){this.window.showInactive();this.send('room:event',{type:'workbench.open',panel:this.pending,runId:this.selected});}});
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
    this.visible=true;this.onVisibility(true);this.window.showInactive();
    this.send('room:event',{type:'workbench.open',panel,runId:this.selected});
    this.send('room:event',{type:'workbench.visibility',visible:true});
    if(!this.chatsCollapsed)for(const chat of this.chats.values())if(chat.chatOpen)chat.open();
  }

  hitTest() {
    if(!this.visible||!this.window||this.window.isDestroyed())return;
    const cursor=screen.getCursorScreenPoint(),bounds=this.window.getBounds();
    const foreground=BrowserWindow.getFocusedWindow()||this.dialogOpen?null:this.foreground.current();
    const dimmed=foreground?this.regions.filter(item=>item.id&&bounds.x+item.x<foreground.x+foreground.width&&bounds.x+item.x+item.width>foreground.x&&bounds.y+item.y<foreground.y+foreground.height&&bounds.y+item.y+item.height>foreground.y).map(item=>item.id):[];
    const signature=JSON.stringify(dimmed);
    if(this.occlusion!==signature){this.occlusion=signature;this.send('room:event',{type:'workbench.occlusion',ids:dimmed});}
    const x=cursor.x-bounds.x,y=cursor.y-bounds.y;
    const icon=this.getIconBounds?.();
    const overIcon=icon&&cursor.x>=icon.x&&cursor.x<=icon.x+icon.width&&cursor.y>=icon.y&&cursor.y<=icon.y+icon.height;
    const hit=this.dragging||(!overIcon&&(this.modal||this.regions.some(item=>x>=item.x&&x<=item.x+item.width&&y>=item.y&&y<=item.y+item.height)));
    if(this.ignoring!==!hit){this.ignoring=!hit;this.window.setIgnoreMouseEvents(!hit,{forward:true});}
  }

  reposition() {
    if(!this.window||this.window.isDestroyed())return;
    const desktop=this.desktop();this.window.setBounds(desktop.bounds);
    this.send('room:event',{type:'workbench.desktop',desktop});
    for(const chat of this.chats.values())chat.reposition();
  }
  hide({suspend=false}={}) {
    this.visible=false;this.modal=false;this.dragging=false;this.onVisibility(false);
    this.send('room:event',{type:'workbench.visibility',visible:false});
    if(this.window&&!this.window.isDestroyed())this.window.hide();
    for(const chat of this.chats.values())chat.hide({suspend:true});
    if(!this.parent)this.foreground.close();
    if(this.parent&&!suspend){this.chatOpen=false;this.parent.publishChats();}
  }
  close() {this.closed=true;clearInterval(this.timer);for(const chat of this.chats.values())chat.close();if(this.window&&!this.window.isDestroyed())this.window.destroy();if(!this.parent){this.foreground.close();ipcMain.removeHandler('room:workbench');}}
}

module.exports={MiniWorkbench};
