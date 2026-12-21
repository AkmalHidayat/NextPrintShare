const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('npsClient', {
  getAppInfo: () => ipcRenderer.invoke('get-app-info'),
  getPathForFile: (file) => webUtils.getPathForFile(file),
  getRelayInfo: () => ipcRenderer.invoke('get-relay-info'),
  getRelayLogs: () => ipcRenderer.invoke('get-relay-logs'),
  getBridgeUrl: () => ipcRenderer.invoke('get-bridge-url'),
  setBridgeUrl: (url) => ipcRenderer.invoke('set-bridge-url', url),
  checkBridge: (payload) => ipcRenderer.invoke('check-bridge', payload),
  setDefaultPrinter: (payload) => ipcRenderer.invoke('set-default-printer', payload),
  getHosts: () => ipcRenderer.invoke('get-hosts'),
  saveHost: (host) => ipcRenderer.invoke('save-host', host),
  removeHost: (url) => ipcRenderer.invoke('remove-host', url),
  setActiveHost: (url) => ipcRenderer.invoke('set-active-host', url),
  discoverHosts: () => ipcRenderer.invoke('discover-hosts'),
  connectPin: (payload) => ipcRenderer.invoke('connect-pin', payload),
  connectPassword: (payload) => ipcRenderer.invoke('connect-password', payload),
  fetchPrinters: (payload) => ipcRenderer.invoke('fetch-printers', payload),
  selectFile: () => ipcRenderer.invoke('select-file'),
  selectFiles: () => ipcRenderer.invoke('select-files'),
  quickPrint: (payload) => ipcRenderer.invoke('quick-print', payload),
  installVirtualPrinter: (payload) => ipcRenderer.invoke('install-virtual-printer', payload),
  removeVirtualPrinter: (payload) => ipcRenderer.invoke('remove-virtual-printer', payload),
  clearVirtualPrinterQueue: (payload) => ipcRenderer.invoke('clear-virtual-printer-queue', payload),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  getUpdateState: () => ipcRenderer.invoke('get-update-state'),
  checkForUpdates: () => ipcRenderer.invoke('check-for-updates'),
  installUpdateNow: () => ipcRenderer.invoke('install-update-now'),
  setAutoUpdate: (enabled) => ipcRenderer.invoke('set-auto-update', enabled),

  onHostDiscovered: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('host-discovered', handler);
    return () => ipcRenderer.removeListener('host-discovered', handler);
  },
  onDiscoveryReset: (callback) => {
    const handler = () => callback();
    ipcRenderer.on('discovery-reset', handler);
    return () => ipcRenderer.removeListener('discovery-reset', handler);
  },
  onFocusTab: (callback) => {
    const handler = (_event, tabName) => callback(tabName);
    ipcRenderer.on('focus-tab', handler);
    return () => ipcRenderer.removeListener('focus-tab', handler);
  },
  onRelayLog: (callback) => {
    const handler = (_event, entry) => callback(entry);
    ipcRenderer.on('relay-log', handler);
    return () => ipcRenderer.removeListener('relay-log', handler);
  },
  onAuthExpired: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('auth-expired', handler);
    return () => ipcRenderer.removeListener('auth-expired', handler);
  },
  onUpdateState: (callback) => {
    const handler = (_event, state) => callback(state);
    ipcRenderer.on('update-state', handler);
    return () => ipcRenderer.removeListener('update-state', handler);
  },
  onHostsUpdated: (callback) => {
    const handler = () => callback();
    ipcRenderer.on('hosts-updated', handler);
    return () => ipcRenderer.removeListener('hosts-updated', handler);
  },
});
