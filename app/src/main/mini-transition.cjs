const { BrowserWindow, ipcMain } = require('electron');
const path = require('node:path');

function miniTransition(main, source, target) {
  let overlay=null,closed=false,timer=null,resolve;
  const finished=new Promise(done=>{resolve=done;});
  const finish=()=>{
    if(closed)return;closed=true;clearTimeout(timer);
    ipcMain.removeListener('room:mini-transition-done',onDone);
    if(overlay&&!overlay.isDestroyed())overlay.destroy();
    resolve();
  };
  const onDone=event=>{
    if(overlay&&!overlay.isDestroyed()&&event.sender===overlay.webContents&&event.senderFrame===overlay.webContents.mainFrame)finish();
  };
  ipcMain.on('room:mini-transition-done',onDone);
  timer=setTimeout(finish,2000);
  (async()=>{
    const snapshot=await main.webContents.capturePage(undefined,{stayHidden:true});
    if(closed||snapshot.isEmpty()){finish();return;}
    const left=Math.floor(Math.min(source.x,target.x)-24),top=Math.floor(Math.min(source.y,target.y)-24);
    const width=Math.ceil(Math.max(source.x+source.width,target.x+target.width)-left+24);
    const height=Math.ceil(Math.max(source.y+source.height,target.y+target.height)-top+24);
    overlay=new BrowserWindow({x:left,y:top,width,height,show:false,frame:false,transparent:true,
      backgroundColor:'#00000000',focusable:false,resizable:false,skipTaskbar:true,hasShadow:false,alwaysOnTop:true,
      webPreferences:{preload:path.join(__dirname,'../preload/mini-transition.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}});
    overlay.setIgnoreMouseEvents(true);overlay.setAlwaysOnTop(true,'floating');
    overlay.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    overlay.webContents.on('will-navigate',event=>event.preventDefault());
    overlay.webContents.once('did-finish-load',()=>{
      if(closed)return;
      overlay.webContents.send('room:mini-transition',{image:snapshot.toDataURL(),
        source:{x:source.x-left,y:source.y-top,width:source.width,height:source.height},
        target:{x:target.x-left,y:target.y-top,width:target.width,height:target.height}});
      overlay.showInactive();
    });
    overlay.webContents.once('did-fail-load',finish);
    await overlay.loadFile(path.join(__dirname,'../renderer/mini-transition.html'));
  })().catch(error=>{console.error('미니 전환 애니메이션 생략:',error.message);finish();});
  return {finished,cancel:finish};
}

module.exports={miniTransition};
