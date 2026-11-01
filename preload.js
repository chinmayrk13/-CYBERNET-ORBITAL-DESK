const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cyberSystem', {
  getHudMetrics: () => ipcRenderer.invoke('system:get-hud-metrics'),
  closeWindow: () => ipcRenderer.send('window:close'),
  minimizeWindow: () => ipcRenderer.send('window:collapse-to-island'),
  restoreWidget: (fullscreen = false) => ipcRenderer.invoke('window:restore-widget', Boolean(fullscreen)),
  notifyBreakComplete: () => ipcRenderer.send('break:complete'),
  updateBreakState: (state) => ipcRenderer.send('break:state-update', state),
  updateTheme: (theme) => ipcRenderer.send('theme:state-update', theme),
  updateTimezone: (timeZone) => ipcRenderer.send('timezone:state-update', timeZone),
  toggleFullscreen: () => ipcRenderer.invoke('window:toggle-fullscreen'),
  getAssistantModels: () => ipcRenderer.invoke('assistant:get-models'),
  askAssistant: (question, model, profile) => ipcRenderer.invoke('assistant:ask', { question, model, profile }),
  startSystemAudioCapture: () => ipcRenderer.invoke('audio:start-system-capture'),
  stopSystemAudioCapture: () => ipcRenderer.send('audio:stop-system-capture'),
  getMediaState: () => ipcRenderer.invoke('media:get-state'),
  controlMedia: (action) => ipcRenderer.invoke('media:control', action),
  getAuthStatus: () => ipcRenderer.invoke('auth:get-status'),
  getAuthServerUrl: () => ipcRenderer.invoke('auth:get-server-url'),
  setAuthServerUrl: (url) => ipcRenderer.invoke('auth:set-server-url', url),
  openAdminDashboard: () => ipcRenderer.invoke('admin:open-dashboard'),
  registerLocalAccount: (profile) => ipcRenderer.invoke('auth:register', profile),
  loginLocalAccount: (credentials) => ipcRenderer.invoke('auth:login', credentials),
  getAdminStatus: () => ipcRenderer.invoke('admin:get-status'),
  setupAdminPin: (passphrase) => ipcRenderer.invoke('admin:setup', passphrase),
  adminLogin: (passphrase) => ipcRenderer.invoke('admin:login', passphrase),
  getAdminSummary: (sessionToken) => ipcRenderer.invoke('admin:get-summary', sessionToken),
  adminLogout: () => ipcRenderer.send('admin:logout'),
  onSystemAudioFrame: (callback) => {
    const listener = (_event, frame) => callback(frame);
    ipcRenderer.on('audio:system-frame', listener);
    return () => ipcRenderer.removeListener('audio:system-frame', listener);
  },
  onSystemAudioStatus: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('audio:system-status', listener);
    return () => ipcRenderer.removeListener('audio:system-status', listener);
  },
  reportRuntimeError: (message) => ipcRenderer.send('app:runtime-error', String(message || '').slice(0, 500)),
  onFullscreenChanged: (callback) => {
    const listener = (_event, isFullscreen) => callback(isFullscreen);
    ipcRenderer.on('window:fullscreen-changed', listener);
    return () => ipcRenderer.removeListener('window:fullscreen-changed', listener);
  },
  onBreakState: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('break:state-changed', listener);
    ipcRenderer.send('break:request-state');
    return () => ipcRenderer.removeListener('break:state-changed', listener);
  },
  onThemeChanged: (callback) => {
    const listener = (_event, theme) => callback(theme);
    ipcRenderer.on('theme:state-changed', listener);
    return () => ipcRenderer.removeListener('theme:state-changed', listener);
  },
  onTimezoneChanged: (callback) => {
    const listener = (_event, timeZone) => callback(timeZone);
    ipcRenderer.on('timezone:state-changed', listener);
    return () => ipcRenderer.removeListener('timezone:state-changed', listener);
  },
});
