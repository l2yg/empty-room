const { contextBridge, ipcRenderer, webUtils } = require('electron');
contextBridge.exposeInMainWorld('room', {
  bootstrap: () => ipcRenderer.invoke('room:bootstrap'),
  detectCli: () => ipcRenderer.invoke('room:detect-cli'),
  agents: (action, params = {}) => ipcRenderer.invoke('room:agents', action, params),
  attachments: (action, params = {}) => ipcRenderer.invoke('room:attachments', action, params),
  attachDroppedFiles: files => ipcRenderer.invoke('room:attachments', 'register', { paths: files.map(file => webUtils.getPathForFile(file)).filter(Boolean) }),
  terminal: (action, params = {}) => ipcRenderer.invoke('room:terminal', action, params),
  browser: (action, params = {}) => ipcRenderer.invoke('room:browser', action, params),
  terminalFocus: focused => ipcRenderer.send('room:terminal-focus', focused),
  subscribeTerminal: callback => {
    const listener = (_event, data) => callback(data);
    ipcRenderer.on('room:terminal-event', listener);
    return () => ipcRenderer.removeListener('room:terminal-event', listener);
  },
  appearance: colors => ipcRenderer.invoke('room:appearance', colors),
  request: (method, params) => ipcRenderer.invoke('room:request', method, params),
  chooseProject: () => ipcRenderer.invoke('room:choose', 'project'),
  chooseCli: () => ipcRenderer.invoke('room:choose', 'cli'),
  openLogin: url => ipcRenderer.invoke('room:open-login', url),
  onPrepareClose: callback => {const listener=(_event,token)=>callback(token);ipcRenderer.on('room:prepare-close',listener);return ()=>ipcRenderer.removeListener('room:prepare-close',listener);},
  closePrepared: (token,result) => ipcRenderer.send('room:close-prepared',{token,...result}),
  onCloseCancelled: callback => {const listener=()=>callback();ipcRenderer.on('room:close-cancelled',listener);return ()=>ipcRenderer.removeListener('room:close-cancelled',listener);},
  subscribe: callback => {
    const listener = (_event, data) => callback(data);
    ipcRenderer.on('room:event', listener);
    return () => ipcRenderer.removeListener('room:event', listener);
  },
});
