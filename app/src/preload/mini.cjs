const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('mini',{
  action:(action,params={})=>ipcRenderer.invoke('room:mini',action,params),
  subscribe:callback=>{
    const listener=(_event,state)=>callback(state);
    ipcRenderer.on('room:mini-state',listener);
    return ()=>ipcRenderer.removeListener('room:mini-state',listener);
  }
});
