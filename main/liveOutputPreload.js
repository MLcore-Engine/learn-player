// Dedicated audience-output bridge. No generic invoke/send and no host API.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('lepLiveOutput', {
  onSnapshot: (listener) => {
    const wrapped = (_event, snapshot) => listener(snapshot);
    ipcRenderer.on('liveOutput:snapshot', wrapped);
    return () => ipcRenderer.removeListener('liveOutput:snapshot', wrapped);
  },
  ready: () => ipcRenderer.send('liveOutput:ready')
});
