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
  displayMode: (mode, params = {}) => ipcRenderer.invoke('room:display-mode', mode, params),
  workbench: (action, params = {}) => ipcRenderer.invoke('room:workbench', action, params),
  request: (method, params) => ipcRenderer.invoke('room:request', method, params),
  chooseProject: () => ipcRenderer.invoke('room:choose', 'project'),
  chooseCli: () => ipcRenderer.invoke('room:choose', 'cli'),
  openLogin: url => ipcRenderer.invoke('room:open-login', url),
  subscribe: callback => {
    const listener = (_event, data) => callback(data);
    ipcRenderer.on('room:event', listener);
    return () => ipcRenderer.removeListener('room:event', listener);
  },
});
