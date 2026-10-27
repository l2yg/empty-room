const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('miniTransition',{
  ready:callback=>ipcRenderer.once('room:mini-transition',(_event,value)=>callback(value)),
  done:()=>ipcRenderer.send('room:mini-transition-done')
});
