const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('room', {
  bootstrap: () => ipcRenderer.invoke('room:bootstrap'),
  detectCli: () => ipcRenderer.invoke('room:detect-cli'),
  agents: (action, params = {}) => ipcRenderer.invoke('room:agents', action, params),
  appearance: colors => ipcRenderer.invoke('room:appearance', colors),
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
