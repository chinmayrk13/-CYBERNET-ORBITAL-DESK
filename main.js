const { app, BrowserWindow, ipcMain, screen, Notification, shell } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);
const isWaylandSession = process.platform === 'linux' && Boolean(process.env.WAYLAND_DISPLAY);
const ozonePlatform = isWaylandSession ? process.env.CYBERNET_OZONE_PLATFORM : null;
const usesNativeWayland = isWaylandSession && ozonePlatform !== 'x11';
let mainWindow = null;
let islandWindow = null;
let lastBreakState = {
  secondsLeft: 3600,
  active: false,
  breakDue: false,
  status: 'REPEAT // EVERY 1 HOUR',
};
let lastTheme = 'dark';
const supportedTimeZones = new Set([
  'Asia/Kolkata', 'Europe/London', 'America/New_York', 'America/Los_Angeles',
  'Asia/Tokyo', 'Asia/Dubai', 'Asia/Singapore', 'Australia/Sydney',
]);
let lastTimeZone = 'Asia/Kolkata';
const compactWindowBounds = new WeakMap();
const expandedWindowState = new WeakMap();
const recentRuntimeErrors = [];
let previousCpuSample = null;
let ollamaStartAttempted = false;
let thermalAlertLatched = false;
let systemAudioCaptureProcess = null;
let currentMediaPlayer = '';
let playerctlAvailable = null;
let playerctlCheckedAt = 0;
const hasSingleInstanceLock = app.requestSingleInstanceLock();

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (islandWindow && !islandWindow.isDestroyed()) islandWindow.destroy();
    islandWindow = null;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

if (ozonePlatform) {
  app.commandLine.appendSwitch('ozone-platform', ozonePlatform);
} else if (isWaylandSession) {
  app.commandLine.appendSwitch('ozone-platform-hint', 'auto');
}

async function readCommand(command, args) {
  try {
    const { stdout } = await execFileAsync(command, args, { timeout: 1800, maxBuffer: 64 * 1024 });
    return stdout.trim();
  } catch {
    return '';
  }
}

async function readGpuMetrics() {
  if (process.platform !== 'linux') {
    return { name: 'GPU TELEMETRY LINUX ONLY', source: 'UNAVAILABLE' };
  }

  const nvidiaOutput = await readCommand('nvidia-smi', ['--query-gpu=name', '--format=csv,noheader']);
  if (nvidiaOutput) {
    return {
      name: nvidiaOutput.split('\n')[0].trim(),
      source: 'NVIDIA-SMI',
    };
  }

  const pciOutput = await readCommand('lspci', ['-mm']);
  const pciLine = pciOutput.split('\n').find((line) => /"(?:VGA|3D|Display)[^"]*"/i.test(line));
  const pciFields = pciLine?.match(/"([^"]+)"/g)?.map((field) => field.slice(1, -1));
  const model = pciFields?.[1]?.trim() || '';
  return {
    name: model || 'GPU MODEL UNAVAILABLE',
    source: model ? 'LSPCI' : 'NO GPU DATA',
  };
}

async function readBatteryMetrics() {
  if (process.platform !== 'linux') {
    return { level: null, status: 'N/A' };
  }

  try {
    const supplies = await fs.promises.readdir('/sys/class/power_supply');
    for (const supply of supplies) {
      const root = `/sys/class/power_supply/${supply}`;
      try {
        const type = (await fs.promises.readFile(`${root}/type`, 'utf8')).trim();
        if (type !== 'Battery') continue;
        const [capacityText, statusText] = await Promise.all([
          fs.promises.readFile(`${root}/capacity`, 'utf8'),
          fs.promises.readFile(`${root}/status`, 'utf8'),
        ]);
        const level = Number.parseInt(capacityText.trim(), 10);
        const rawStatus = statusText.trim().toLowerCase();
        const status = ['charging', 'discharging', 'full'].includes(rawStatus)
          ? rawStatus[0].toUpperCase() + rawStatus.slice(1)
          : 'N/A';
        return { level: Number.isFinite(level) ? Math.max(0, Math.min(100, level)) : null, status };
      } catch {
        // Skip incomplete or unreadable power-supply entries.
      }
    }
  } catch {
    // Desktops and systems without power_supply data report a clean unavailable state.
  }
  return { level: null, status: 'NO BATTERY' };
}

function readPerformanceMetrics() {
  const cpus = os.cpus();
  const cpuTimes = cpus.reduce((total, cpu) => {
    total.idle += cpu.times.idle;
    total.busy += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.irq;
    return total;
  }, { idle: 0, busy: 0 });
  let cpuPercent = null;
  if (previousCpuSample) {
    const totalDelta = (cpuTimes.idle - previousCpuSample.idle) + (cpuTimes.busy - previousCpuSample.busy);
    const busyDelta = cpuTimes.busy - previousCpuSample.busy;
    if (totalDelta > 0) cpuPercent = Math.max(0, Math.min(100, Math.round((busyDelta / totalDelta) * 100)));
  }
  previousCpuSample = cpuTimes;
  const totalMemory = os.totalmem();
  const freeMemory = os.freemem();
  const memoryPercent = totalMemory > 0
    ? Math.max(0, Math.min(100, Math.round(((totalMemory - freeMemory) / totalMemory) * 100)))
    : null;
  return { cpuPercent, memoryPercent };
}

async function readCpuThermalMetrics() {
  if (process.platform !== 'linux') return { cpuTemperatureC: null, cpuCriticalC: null, thermalWarningC: null };
  const candidates = [];
  try {
    const devices = await fs.promises.readdir('/sys/class/hwmon');
    for (const device of devices) {
      const root = `/sys/class/hwmon/${device}`;
      let deviceName = '';
      try { deviceName = (await fs.promises.readFile(`${root}/name`, 'utf8')).trim(); } catch { /* Some virtual sensors omit a name. */ }
      const files = await fs.promises.readdir(root).catch(() => []);
      for (const file of files) {
        const match = file.match(/^temp(\d+)_input$/);
        if (!match) continue;
        const channel = match[1];
        let label = '';
        try { label = (await fs.promises.readFile(`${root}/temp${channel}_label`, 'utf8')).trim(); } catch { /* Label is optional. */ }
        const identity = `${deviceName} ${label}`;
        if (!/(cpu|core|package|tctl|tdie|ccd)/i.test(identity)) continue;
        try {
          const raw = Number.parseInt((await fs.promises.readFile(`${root}/${file}`, 'utf8')).trim(), 10);
          const temperature = raw / 1000;
          if (!Number.isFinite(temperature) || temperature < 0 || temperature > 140) continue;
          let critical = null;
          try {
            const criticalRaw = Number.parseInt((await fs.promises.readFile(`${root}/temp${channel}_crit`, 'utf8')).trim(), 10);
            if (Number.isFinite(criticalRaw) && criticalRaw > 0) critical = criticalRaw / 1000;
          } catch { /* Not every driver exports a critical temperature. */ }
          const isPackage = /(package|tctl|tdie|ccd)/i.test(identity);
          candidates.push({ temperature, critical, score: isPackage ? 2 : 1 });
        } catch { /* Skip sensor channels which disappear or cannot be read. */ }
      }
    }
  } catch { /* Hardware monitoring may be unavailable. */ }

  const cpu = candidates.filter((candidate) => candidate.score === 2).sort((a, b) => b.temperature - a.temperature)[0]
    || candidates.sort((a, b) => b.temperature - a.temperature)[0];
  if (!cpu) return { cpuTemperatureC: null, cpuCriticalC: null, thermalWarningC: null };
  const warning = cpu.critical === null
    ? 85
    : Math.max(65, Math.min(90, cpu.critical - 15));
  return {
    cpuTemperatureC: Math.round(cpu.temperature),
    cpuCriticalC: cpu.critical,
    thermalWarningC: warning,
  };
}

function checkCpuThermalAlert(thermal) {
  const temperature = thermal.cpuTemperatureC;
  const warning = thermal.thermalWarningC;
  if (!Number.isFinite(temperature) || !Number.isFinite(warning)) return;
  const cooledBelow = warning - 8;
  if (thermalAlertLatched && temperature <= cooledBelow) {
    thermalAlertLatched = false;
    if (Notification.isSupported()) {
      new Notification({ title: 'CYBERNET // TEMPERATURE NORMAL', body: `CPU temperature is down to ${temperature}°C.` }).show();
    }
  } else if (!thermalAlertLatched && temperature >= warning) {
    thermalAlertLatched = true;
    if (Notification.isSupported()) {
      new Notification({
        title: 'CYBERNET // CPU COOLING ALERT',
        body: `CPU temperature is ${temperature}°C. Save your work, put the laptop to sleep, and leave it asleep until it cools below ${cooledBelow}°C. Check that its vents are clear.`,
      }).show();
    }
  }
}

ipcMain.handle('system:get-hud-metrics', async () => {
  const [gpu, battery, thermal] = await Promise.all([readGpuMetrics(), readBatteryMetrics(), readCpuThermalMetrics()]);
  checkCpuThermalAlert(thermal);
  return { ...gpu, ...battery, ...thermal, ...readPerformanceMetrics(), uptimeSeconds: Math.floor(os.uptime()), sampledAt: Date.now() };
});

async function getSystemMonitorSource() {
  const [defaultSink, sources] = await Promise.all([
    readCommand('pactl', ['get-default-sink']),
    readCommand('pactl', ['list', 'short', 'sources']),
  ]);
  const sourceNames = sources.split('\n').map((line) => line.trim().split(/\s+/)[1]).filter(Boolean);
  const defaultMonitor = defaultSink ? `${defaultSink}.monitor` : '';
  return sourceNames.includes(defaultMonitor)
    ? defaultMonitor
    : sourceNames.find((name) => name.endsWith('.monitor')) || '';
}

function stopSystemAudioCapture() {
  if (!systemAudioCaptureProcess) return;
  const child = systemAudioCaptureProcess;
  systemAudioCaptureProcess = null;
  child.kill('SIGTERM');
}

ipcMain.handle('audio:start-system-capture', async () => {
  if (process.platform !== 'linux') return { ok: false, message: 'Desktop audio capture is currently supported on Linux with PipeWire.' };
  if (systemAudioCaptureProcess && !systemAudioCaptureProcess.killed) return { ok: true, message: 'Desktop audio capture is already running.' };
  const monitor = await getSystemMonitorSource();
  if (!monitor) return { ok: false, message: 'No PipeWire playback monitor was found. Check that PipeWire audio is running.' };

  return new Promise((resolve) => {
    let settled = false;
    let pending = Buffer.alloc(0);
    let child;
    const fail = (message) => {
      if (systemAudioCaptureProcess === child) systemAudioCaptureProcess = null;
      if (child && !child.killed) child.kill('SIGTERM');
      if (!settled) {
        settled = true;
        resolve({ ok: false, message });
      } else if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('audio:system-status', { active: false, message });
      }
    };
    try {
      child = spawn('pw-cat', [
        '--record', `--target=${monitor}`, '--raw', '--format=s16', '--rate=16000', '--channels=1', '-',
      ], { stdio: ['ignore', 'pipe', 'ignore'] });
    } catch (error) {
      resolve({ ok: false, message: error.message || 'Could not start PipeWire capture.' });
      return;
    }
    child.once('error', (error) => fail(`Could not start PipeWire capture: ${error.message}`));
    child.once('spawn', () => {
      systemAudioCaptureProcess = child;
      if (!settled) {
        settled = true;
        resolve({ ok: true, source: monitor });
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('audio:system-status', { active: true, message: 'Capturing desktop audio.' });
      }
    });
    child.stdout.on('data', (chunk) => {
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      const samplesPerFrame = 1024;
      const bytesPerFrame = samplesPerFrame * 2;
      while (pending.length >= bytesPerFrame) {
        const frame = new Float32Array(samplesPerFrame);
        for (let index = 0; index < samplesPerFrame; index += 1) {
          frame[index] = pending.readInt16LE(index * 2) / 32768;
        }
        pending = pending.subarray(bytesPerFrame);
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('audio:system-frame', frame);
      }
    });
    child.once('close', (code) => {
      if (systemAudioCaptureProcess === child) systemAudioCaptureProcess = null;
      if (code !== 0 && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('audio:system-status', { active: false, message: 'PipeWire desktop audio capture stopped.' });
      }
    });
    setTimeout(() => {
      if (!settled) fail('PipeWire capture did not start. Check the desktop audio service and retry.');
    }, 2500).unref?.();
  });
});

ipcMain.on('audio:stop-system-capture', stopSystemAudioCapture);

async function readMediaPlayerState() {
  if (playerctlAvailable !== true && Date.now() - playerctlCheckedAt >= 10000) {
    playerctlCheckedAt = Date.now();
    try {
      await execFileAsync('playerctl', ['--version'], { timeout: 1000, maxBuffer: 16 * 1024 });
      playerctlAvailable = true;
    } catch {
      playerctlAvailable = false;
    }
  }
  if (playerctlAvailable !== true) {
    currentMediaPlayer = '';
    return { installed: false, player: '', title: '', artist: '', album: '', status: 'Unavailable', position: 0, duration: 0 };
  }
  const players = (await readCommand('playerctl', ['--list-all'])).split('\n').map((item) => item.trim()).filter(Boolean);
  if (!players.length) {
    currentMediaPlayer = '';
    return { installed: true, player: '', title: '', artist: '', album: '', status: 'Stopped', position: 0, duration: 0 };
  }

  const states = await Promise.all(players.map(async (player) => {
    const prefix = `--player=${player}`;
    const [status, metadata, position] = await Promise.all([
      readCommand('playerctl', [prefix, 'status']),
      readCommand('playerctl', [prefix, 'metadata', '--format', '{{playerName}}|||{{title}}|||{{artist}}|||{{album}}|||{{duration(mpris:length)}}']),
      readCommand('playerctl', [prefix, 'position']),
    ]);
    const [playerName, title, artist, album, durationText] = metadata.split('|||');
    const parseDuration = (value) => {
      const parts = String(value || '').split(':').map(Number);
      if (!parts.length || parts.some((part) => !Number.isFinite(part))) return 0;
      return parts.reduce((total, part) => total * 60 + part, 0);
    };
    return {
      installed: true,
      player,
      playerName: playerName || player,
      title: title || '',
      artist: artist || '',
      album: album || '',
      status: status || 'Stopped',
      position: Number.parseFloat(position) || 0,
      duration: parseDuration(durationText),
    };
  }));
  const selected = states.find((state) => state.status === 'Playing') || states[0];
  currentMediaPlayer = selected.player;
  return selected;
}

ipcMain.handle('media:get-state', readMediaPlayerState);
ipcMain.handle('media:control', async (_event, action) => {
  const allowedActions = new Set(['previous', 'next', 'play-pause']);
  if (!allowedActions.has(action)) return { ok: false, message: 'Unsupported media action.' };
  if (!currentMediaPlayer) {
    const state = await readMediaPlayerState();
    if (!state.player) return { ok: false, message: state.installed ? 'No compatible media player is active.' : 'Install playerctl to control media players.' };
  }
  try {
    await execFileAsync('playerctl', [`--player=${currentMediaPlayer}`, action], { timeout: 2000, maxBuffer: 16 * 1024 });
    return { ok: true };
  } catch {
    return { ok: false, message: 'The current player did not accept that control.' };
  }
});

function localAppDataPath(filename) {
  return path.join(app.getPath('userData'), filename);
}

async function readLocalJson(filename, fallback) {
  try {
    return JSON.parse(await fs.promises.readFile(localAppDataPath(filename), 'utf8'));
  } catch {
    return fallback;
  }
}

async function recordLoginEvent(profile) {
  const data = await readLocalJson('login-audit.json', { events: [] });
  const events = Array.isArray(data.events) ? data.events : [];
  events.push({ displayName: profile.displayName, username: profile.username, loggedInAt: new Date().toISOString() });
  await fs.promises.mkdir(app.getPath('userData'), { recursive: true, mode: 0o700 });
  await fs.promises.writeFile(localAppDataPath('login-audit.json'), JSON.stringify({ events: events.slice(-10000) }, null, 2), { mode: 0o600 });
}

async function readLocalAccounts() {
  const data = await readLocalJson('local-accounts.json', { accounts: [] });
  return Array.isArray(data.accounts) ? data.accounts : [];
}

function cleanServerUrl(value) {
  const raw = String(value || '').trim().replace(/\/+$/, '');
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    const localHttp = parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
    if (!['http:', 'https:'].includes(parsed.protocol) || (parsed.protocol === 'http:' && !localHttp) || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

async function getAuthServerUrl() {
  const fromEnvironment = cleanServerUrl(process.env.CYBERNET_API_URL);
  if (fromEnvironment) return fromEnvironment;
  return cleanServerUrl((await readLocalJson('server-config.json', {})).url) || '';
}

async function remoteAuth(endpoint, payload) {
  const base = await getAuthServerUrl();
  if (!base) return null;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(`${base}${endpoint}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, client: 'app' }), signal: controller.signal,
    });
    const result = await response.json().catch(() => ({}));
    return response.ok ? { ok: true, profile: result.user } : { ok: false, message: result.message || `Server rejected the request (${response.status}).` };
  } catch (error) {
    return { ok: false, message: error.name === 'AbortError' ? 'The sign-in server timed out.' : 'Could not reach the sign-in server. Check its URL and connection.' };
  } finally {
    clearTimeout(timeout);
  }
}

ipcMain.handle('auth:get-server-url', getAuthServerUrl);
ipcMain.handle('auth:set-server-url', async (_event, value) => {
  const url = cleanServerUrl(value);
  if (url === null) return { ok: false, message: 'Enter a valid server address such as https://cybernet.example.com.' };
  await fs.promises.mkdir(app.getPath('userData'), { recursive: true, mode: 0o700 });
  await fs.promises.writeFile(localAppDataPath('server-config.json'), JSON.stringify({ url }), { mode: 0o600 });
  return { ok: true, url };
});

ipcMain.handle('auth:get-status', async () => {
  const serverUrl = await getAuthServerUrl();
  if (serverUrl) {
    try {
      const response = await fetch(`${serverUrl}/api/public/status`, { signal: AbortSignal.timeout(5000), cache: 'no-store' });
      if (!response.ok) return { hasAccounts: true, remote: true, serverUrl, message: 'The shared sign-in service is unavailable.' };
      const status = await response.json();
      return { hasAccounts: Boolean(status.ownerConfigured), remote: true, serverUrl };
    } catch {
      return { hasAccounts: true, remote: true, serverUrl, message: 'Could not reach the shared sign-in service.' };
    }
  }
  return { hasAccounts: (await readLocalAccounts()).length > 0, remote: false, serverUrl: '' };
});

ipcMain.handle('auth:register', async (_event, payload) => {
  const displayName = String(payload?.displayName || '').trim().replace(/[\r\n\t]+/g, ' ').slice(0, 40);
  const username = String(payload?.username || '').trim().replace(/^@/, '').slice(0, 24);
  const passphrase = String(payload?.passphrase || '');
  if (!displayName || !/^[A-Za-z0-9_]{2,24}$/.test(username) || passphrase.length < 8 || passphrase.length > 64) {
    return { ok: false, message: 'Enter a display name, valid username, and passphrase with 8–64 characters.' };
  }
  const remote = await remoteAuth('/api/auth/register', { displayName, username, password: passphrase });
  if (remote) return remote;
  const accounts = await readLocalAccounts();
  if (accounts.some((account) => String(account.username).toLowerCase() === username.toLowerCase())) {
    return { ok: false, message: 'That username already exists on this computer.' };
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const passwordHash = crypto.scryptSync(passphrase, salt, 64).toString('hex');
  const profile = { displayName, username };
  accounts.push({ ...profile, salt, passwordHash, createdAt: new Date().toISOString() });
  await fs.promises.mkdir(app.getPath('userData'), { recursive: true, mode: 0o700 });
  await fs.promises.writeFile(localAppDataPath('local-accounts.json'), JSON.stringify({ accounts }, null, 2), { mode: 0o600 });
  await recordLoginEvent(profile);
  return { ok: true, profile };
});

let accountFailedLogins = 0;
let accountLockedUntil = 0;
ipcMain.handle('auth:login', async (_event, payload) => {
  const remote = await remoteAuth('/api/auth/login', { username: payload?.username, password: payload?.passphrase });
  if (remote) return remote;
  if (Date.now() < accountLockedUntil) return { ok: false, message: 'Too many attempts. Wait 30 seconds and try again.' };
  const username = String(payload?.username || '').trim().replace(/^@/, '').slice(0, 24);
  const passphrase = String(payload?.passphrase || '');
  const account = (await readLocalAccounts()).find((item) => String(item.username).toLowerCase() === username.toLowerCase());
  const candidate = account
    ? crypto.scryptSync(passphrase, account.salt, 64)
    : crypto.scryptSync(passphrase, 'cybernet-local-account-invalid-user-salt', 64);
  const expected = account ? Buffer.from(account.passwordHash, 'hex') : Buffer.alloc(64);
  const matches = candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
  if (!matches) {
    accountFailedLogins += 1;
    if (accountFailedLogins >= 5) {
      accountFailedLogins = 0;
      accountLockedUntil = Date.now() + 30000;
    }
    return { ok: false, message: 'Username or passphrase did not match.' };
  }
  accountFailedLogins = 0;
  const profile = { displayName: account.displayName, username: account.username };
  await recordLoginEvent(profile);
  return { ok: true, profile };
});

ipcMain.handle('admin:open-dashboard', async () => {
  const base = await getAuthServerUrl();
  if (!base) return { ok: false, message: 'Set the shared server address in account settings first.' };
  await shell.openExternal(base);
  return { ok: true };
});

let adminSessionToken = '';
let adminSessionExpiresAt = 0;
let adminFailedLogins = 0;
let adminLockedUntil = 0;

function isValidAdminSession(token) {
  if (!adminSessionToken || Date.now() > adminSessionExpiresAt || typeof token !== 'string') return false;
  const provided = Buffer.from(token);
  const expected = Buffer.from(adminSessionToken);
  return provided.length === expected.length && crypto.timingSafeEqual(provided, expected);
}

ipcMain.handle('admin:get-status', async () => ({ configured: Boolean(await readLocalJson('admin-credentials.json', null)) }));

ipcMain.handle('admin:setup', async (_event, value) => {
  const passphrase = String(value || '');
  if (passphrase.length < 8 || passphrase.length > 64) return { ok: false, message: 'Use a passphrase with 8–64 characters.' };
  if (await readLocalJson('admin-credentials.json', null)) return { ok: false, message: 'Admin access is already configured.' };
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(passphrase, salt, 64).toString('hex');
  await fs.promises.mkdir(app.getPath('userData'), { recursive: true, mode: 0o700 });
  await fs.promises.writeFile(localAppDataPath('admin-credentials.json'), JSON.stringify({ salt, hash }), { mode: 0o600 });
  return { ok: true };
});

ipcMain.handle('admin:login', async (_event, value) => {
  if (Date.now() < adminLockedUntil) return { ok: false, message: 'Too many attempts. Wait 30 seconds and try again.' };
  const passphrase = String(value || '');
  const saved = await readLocalJson('admin-credentials.json', null);
  if (!saved?.salt || !saved?.hash) return { ok: false, message: 'Set up the owner passphrase first.' };
  const candidate = crypto.scryptSync(passphrase, saved.salt, 64);
  const expected = Buffer.from(saved.hash, 'hex');
  if (candidate.length !== expected.length || !crypto.timingSafeEqual(candidate, expected)) {
    adminFailedLogins += 1;
    if (adminFailedLogins >= 5) {
      adminFailedLogins = 0;
      adminLockedUntil = Date.now() + 30000;
    }
    return { ok: false, message: 'Passphrase did not match.' };
  }
  adminFailedLogins = 0;
  adminSessionToken = crypto.randomBytes(32).toString('hex');
  adminSessionExpiresAt = Date.now() + 15 * 60 * 1000;
  return { ok: true, sessionToken: adminSessionToken };
});

ipcMain.handle('admin:get-summary', async (_event, token) => {
  if (!isValidAdminSession(token)) return { ok: false, message: 'Admin session expired. Unlock the admin view again.' };
  adminSessionExpiresAt = Date.now() + 15 * 60 * 1000;
  const data = await readLocalJson('login-audit.json', { events: [] });
  const events = Array.isArray(data.events) ? data.events : [];
  const users = new Map();
  for (const event of events) {
    const key = String(event.username || '').toLowerCase();
    if (!key) continue;
    const user = users.get(key) || { username: event.username, displayName: event.displayName, loginCount: 0, lastLogin: event.loggedInAt };
    user.displayName = event.displayName || user.displayName;
    user.loginCount += 1;
    if (String(event.loggedInAt) > String(user.lastLogin)) user.lastLogin = event.loggedInAt;
    users.set(key, user);
  }
  const recentUsers = [...users.values()].sort((a, b) => String(b.lastLogin).localeCompare(String(a.lastLogin))).slice(0, 100);
  return { ok: true, totalLogins: events.length, uniqueUsers: users.size, users: recentUsers };
});

ipcMain.on('admin:logout', () => {
  adminSessionToken = '';
  adminSessionExpiresAt = 0;
});

ipcMain.on('app:runtime-error', (_event, message) => {
  recordRuntimeError(message);
});

function recordRuntimeError(message) {
  const detail = String(message || '').replace(/[\r\n\t]+/g, ' ').slice(0, 500);
  if (!detail) return;
  recentRuntimeErrors.push(`${new Date().toISOString()}: ${detail}`);
  if (recentRuntimeErrors.length > 12) recentRuntimeErrors.shift();
}

function fallbackDiagnosis(question, profile = {}) {
  const details = recentRuntimeErrors.slice(-5).join('\n');
  const searchable = `${question} ${details}`.toLowerCase();
  const displayName = String(profile.displayName || '').trim().slice(0, 40);
  const prefix = displayName ? `${displayName}, ` : '';
  if (/\b(time|clock)\b/.test(searchable) && /\b(what|current|tell|time is it)\b/.test(searchable)) {
    return `${prefix}it is ${new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeStyle: 'short' }).format(new Date())}.\n\nLOCAL MODE: Start Ollama to enable open-ended AI replies.`;
  }
  if (/\b(date|today)\b/.test(searchable) && /\b(what|current|today|date)\b/.test(searchable)) {
    return `${prefix}today is ${new Intl.DateTimeFormat(undefined, { dateStyle: 'full' }).format(new Date())}.\n\nLOCAL MODE: Start Ollama to enable open-ended AI replies.`;
  }
  if (/\b(hi|hello|hey)\b/.test(searchable)) {
    return `${prefix}hello! I can answer general questions when Ollama is connected. For now, I can check the dashboard’s captured errors and basic system facts.\n\nTo enable the local model, run the setup commands shown above.`;
  }
  let advice = 'No recent app error was captured. Restart with `npm start`, then open DevTools with Ctrl+Shift+I and copy the first red error here.';
  if (/gpu|webgl|context|three|globe/.test(searchable)) {
    advice = 'This looks graphics related. On Arch, update the GPU driver and test Electron with `npm start`. If the terminal reports GPU process crashes, try `--disable-gpu` once to confirm the driver path is the cause; the globe will render in software mode more slowly.';
  } else if (/fullscreen|full screen|hyprland|wayland/.test(searchable)) {
    advice = 'Fullscreen is compositor controlled on Wayland. Try the dashboard fullscreen button while the widget is focused. On Hyprland, verify `hyprctl dispatch fullscreen 1` works for a focused test window and check `hyprctl clients` for CYBERNET.';
  } else if (/battery|power_supply|battery level/.test(searchable)) {
    advice = 'Battery telemetry reads `/sys/class/power_supply`. Run `ls /sys/class/power_supply` in a terminal; desktops without a Battery entry report NO BATTERY by design.';
  } else if (/module|import|vite|failed to fetch|5173/.test(searchable)) {
    advice = 'This looks like a renderer or Vite load issue. From the project folder run `npm install` followed by `npm start`. Check the terminal output for the first Vite or import error.';
  }
  return `LOCAL DIAGNOSTICS MODE (Ollama is unavailable).\n\n${prefix}${advice}\n\nTo enable open-ended AI replies, run the setup commands shown above.${details ? `\n\nRecent app errors:\n${details}` : ''}`;
}

async function startOllamaServerIfInstalled() {
  if (ollamaStartAttempted || await readCommand('pgrep', ['-x', 'ollama'])) return;
  ollamaStartAttempted = true;
  await new Promise((resolve) => {
    let child;
    try {
      child = spawn('ollama', ['serve'], { detached: true, stdio: 'ignore' });
    } catch {
      resolve();
      return;
    }
    child.once('error', resolve);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
  await new Promise((resolve) => setTimeout(resolve, 900));
}

async function listLocalAiModels() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2500);
  try {
    let tagsResponse = await fetch('http://127.0.0.1:11434/api/tags', { signal: controller.signal });
    if (!tagsResponse.ok) return [];
    let tags = await tagsResponse.json();
    let models = (tags.models || []).map((model) => model.name).filter(Boolean).slice(0, 30);
    if (!models.length) {
      await startOllamaServerIfInstalled();
      tagsResponse = await fetch('http://127.0.0.1:11434/api/tags', { signal: controller.signal });
      if (!tagsResponse.ok) return [];
      tags = await tagsResponse.json();
      models = (tags.models || []).map((model) => model.name).filter(Boolean).slice(0, 30);
    }
    return models;
  } catch {
    await startOllamaServerIfInstalled();
    try {
      const retryController = new AbortController();
      const retryTimeout = setTimeout(() => retryController.abort(), 2500);
      const response = await fetch('http://127.0.0.1:11434/api/tags', { signal: retryController.signal });
      if (!response.ok) return [];
      const tags = await response.json();
      return (tags.models || []).map((model) => model.name).filter(Boolean).slice(0, 30);
    } catch {
      return [];
    }
  } finally {
    clearTimeout(timeout);
  }
}

ipcMain.handle('assistant:get-models', async () => listLocalAiModels());

async function askLocalAssistant(question, requestedModel, profile) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 90000);
  try {
    const models = await listLocalAiModels();
    const model = models.includes(requestedModel) ? requestedModel : models[0];
    if (!model) throw new Error('No local Ollama model is installed');
    const response = await fetch('http://127.0.0.1:11434/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        model,
        stream: false,
        messages: [
          { role: 'system', content: `You are Cybernet, a helpful concise desktop assistant for ${String(profile.displayName || 'the user').slice(0, 40)} (@${String(profile.username || 'user').slice(0, 24)}). Answer general questions, and diagnose Linux desktop app issues using captured errors when relevant. Give safe, clear steps for Arch Linux and Electron. Never claim you ran a fix; do not suggest destructive commands.` },
          { role: 'user', content: `Recent renderer errors:\n${recentRuntimeErrors.slice(-8).join('\n') || 'None captured'}\n\nProblem: ${question}` },
        ],
      }),
    });
    if (!response.ok) throw new Error('Ollama did not return a response');
    const result = await response.json();
    return `${model} // LOCAL AI\n\n${result.message?.content?.trim() || 'No diagnosis returned. Try describing the issue in more detail.'}`;
  } catch {
    return fallbackDiagnosis(question, profile);
  } finally {
    clearTimeout(timeout);
  }
}

ipcMain.handle('assistant:ask', async (_event, payload) => {
  const question = typeof payload === 'string' ? payload : payload?.question;
  const model = typeof payload === 'object' && payload ? String(payload.model || '') : '';
  const profile = typeof payload === 'object' && payload ? payload.profile || {} : {};
  const prompt = String(question || '').trim().slice(0, 1200);
  if (!prompt) return 'Describe the problem and I will check it against recent app errors.';
  return askLocalAssistant(prompt, model, profile);
});

function createWindow() {
  const { x, y, width, height } = screen.getPrimaryDisplay().workArea;
  const widgetWidth = Math.min(720, Math.max(450, width - 48));
  const widgetHeight = Math.min(600, Math.max(500, height - 48));
  const window = new BrowserWindow({
    title: 'CYBERNET // SYSTEM NODE',
    width: widgetWidth,
    height: widgetHeight,
    x: Math.max(x, x + width - widgetWidth - 24),
    y: y + 24,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    maximizable: true,
    skipTaskbar: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.js'),
    },
  });
  mainWindow = window;
  // Keep the dashboard available when switching Hyprland/desktop workspaces.
  if (process.platform === 'linux') window.setVisibleOnAllWorkspaces(true);
  if (!usesNativeWayland) {
    window.setAlwaysOnTop(true);
  }
  const reportExpandedState = (isExpanded) => {
    expandedWindowState.set(window, isExpanded);
    if (!window.webContents.isDestroyed()) {
      window.webContents.send('window:fullscreen-changed', isExpanded);
    }
  };
  window.on('enter-full-screen', () => reportExpandedState(true));
  window.on('leave-full-screen', () => {
    window.setResizable(false);
    reportExpandedState(false);
  });
  window.on('maximize', () => reportExpandedState(true));
  window.on('unmaximize', () => {
    window.setResizable(false);
    reportExpandedState(false);
  });
  window.webContents.on('render-process-gone', (_event, details) => {
    recordRuntimeError(`Renderer exited (${details.reason}, exit ${details.exitCode})`);
  });

  const builtDashboard = path.join(__dirname, 'dist', 'index.html');
  if (app.isPackaged || fs.existsSync(builtDashboard)) {
    window.loadFile(builtDashboard);
  } else {
    window.loadURL('http://localhost:5173');
  }

  window.on('closed', () => {
    stopSystemAudioCapture();
    mainWindow = null;
    if (islandWindow && !islandWindow.isDestroyed()) islandWindow.destroy();
    islandWindow = null;
  });
}

function createIslandWindow() {
  if (islandWindow && !islandWindow.isDestroyed()) return islandWindow;
  const { x, y, width } = screen.getPrimaryDisplay().workArea;
  const islandWidth = 430;
  islandWindow = new BrowserWindow({
    title: 'CYBERNET // DYNAMIC ISLAND',
    width: islandWidth,
    height: 82,
    x: x + Math.round((width - islandWidth) / 2),
    y: y + 8,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    skipTaskbar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.js'),
    },
  });
  // The compact island should follow the user across desktop workspaces too.
  if (process.platform === 'linux') islandWindow.setVisibleOnAllWorkspaces(true);
  if (!usesNativeWayland) islandWindow.setAlwaysOnTop(true);

  const builtDashboard = path.join(__dirname, 'dist', 'index.html');
  if (app.isPackaged || fs.existsSync(builtDashboard)) {
    islandWindow.loadFile(builtDashboard, { query: { mode: 'island' } });
  } else {
    islandWindow.loadURL('http://localhost:5173/?mode=island');
  }
  islandWindow.webContents.on('did-finish-load', () => {
    islandWindow?.webContents.send('break:state-changed', lastBreakState);
    islandWindow?.webContents.send('theme:state-changed', lastTheme);
    islandWindow?.webContents.send('timezone:state-changed', lastTimeZone);
  });
  islandWindow.on('closed', () => { islandWindow = null; });
  return islandWindow;
}

ipcMain.on('window:close', (event) => {
  if (islandWindow && !islandWindow.isDestroyed()) islandWindow.destroy();
  BrowserWindow.fromWebContents(event.sender)?.close();
});

ipcMain.on('window:collapse-to-island', (event) => {
  const sourceWindow = BrowserWindow.fromWebContents(event.sender);
  if (sourceWindow !== mainWindow || !mainWindow) return;
  const pill = createIslandWindow();
  mainWindow.hide();
  pill.show();
  pill.focus();
  pill.webContents.send('break:state-changed', lastBreakState);
  pill.webContents.send('theme:state-changed', lastTheme);
  pill.webContents.send('timezone:state-changed', lastTimeZone);
});

ipcMain.handle('window:restore-widget', async (event, enterFullscreen = false) => {
  const sourceWindow = BrowserWindow.fromWebContents(event.sender);
  if (sourceWindow !== islandWindow || !mainWindow) return false;
  islandWindow.hide();
  mainWindow.show();
  mainWindow.focus();
  if (enterFullscreen) return enterWindowFullscreen(mainWindow);
  return true;
});

ipcMain.on('break:state-update', (_event, state) => {
  if (!state || typeof state !== 'object') return;
  lastBreakState = {
    secondsLeft: Math.max(0, Math.floor(Number(state.secondsLeft) || 0)),
    active: Boolean(state.active),
    breakDue: Boolean(state.breakDue),
    status: String(state.status || '').slice(0, 80),
  };
  if (islandWindow && !islandWindow.isDestroyed()) {
    islandWindow.webContents.send('break:state-changed', lastBreakState);
  }
});

ipcMain.on('break:request-state', (event) => {
  event.sender.send('break:state-changed', lastBreakState);
});

ipcMain.on('theme:state-update', (_event, theme) => {
  if (theme !== 'light' && theme !== 'dark') return;
  lastTheme = theme;
  if (islandWindow && !islandWindow.isDestroyed()) {
    islandWindow.webContents.send('theme:state-changed', lastTheme);
  }
});

ipcMain.on('timezone:state-update', (_event, timeZone) => {
  if (!supportedTimeZones.has(timeZone)) return;
  lastTimeZone = timeZone;
  if (islandWindow && !islandWindow.isDestroyed()) {
    islandWindow.webContents.send('timezone:state-changed', lastTimeZone);
  }
});

ipcMain.on('break:complete', () => {
  if (!Notification.isSupported()) return;
  new Notification({
    title: 'CYBERNET // Break time',
    body: 'Your focus cycle is complete. Rest your eyes and take a short break.',
    urgency: 'normal',
  }).show();
});

function waitForWindowEvent(window, eventName, isComplete, timeoutMs = 900) {
  if (isComplete()) return Promise.resolve(true);
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      window.removeListener(eventName, onEvent);
      resolve(isComplete());
    };
    const onEvent = () => finish();
    const timer = setTimeout(finish, timeoutMs);
    window.once(eventName, onEvent);
  });
}

async function enterWindowFullscreen(window) {
  if (window.isFullScreen() || window.isMaximized()) return true;
  compactWindowBounds.set(window, window.getBounds());
  if (!usesNativeWayland) window.setAlwaysOnTop(false);
  window.setResizable(true);
  window.setFullScreen(true);
  const enteredFullscreen = await waitForWindowEvent(
    window, 'enter-full-screen', () => window.isFullScreen(), 1800,
  );
  if (enteredFullscreen) {
    expandedWindowState.set(window, true);
    return true;
  }

  // Some compositors decline fullscreen requests for transparent frameless windows.
  window.maximize();
  let maximized = await waitForWindowEvent(window, 'maximize', () => window.isMaximized(), 900);

  // Ask Hyprland directly as a final native-Wayland fallback.
  if (!maximized && process.platform === 'linux' && process.env.HYPRLAND_INSTANCE_SIGNATURE) {
    try {
      await execFileAsync('hyprctl', ['dispatch', 'fullscreen', '1'], { timeout: 1500 });
      maximized = await waitForWindowEvent(window, 'enter-full-screen', () => window.isFullScreen(), 1200);
      maximized ||= window.isMaximized();
    } catch {
      // Keep the failure visible to the assistant diagnostics below.
    }
  }

  if (!maximized && !usesNativeWayland) {
    const { x, y, width, height } = screen.getPrimaryDisplay().bounds;
    window.setBounds({ x, y, width, height });
  }
  const isExpanded = window.isFullScreen() || window.isMaximized() || maximized;
  expandedWindowState.set(window, isExpanded);
  return isExpanded;
}

ipcMain.handle('window:toggle-fullscreen', async (event) => {
  const window = BrowserWindow.fromWebContents(event.sender);
  if (!window) return false;
  const isWayland = usesNativeWayland;
  const isExpanded = window.isFullScreen() || window.isMaximized() || expandedWindowState.get(window);

  if (isExpanded) {
    if (window.isFullScreen()) {
      window.setFullScreen(false);
      await waitForWindowEvent(window, 'leave-full-screen', () => !window.isFullScreen());
    }
    if (isWayland && !window.isFullScreen() && !window.isMaximized() && process.env.HYPRLAND_INSTANCE_SIGNATURE) {
      try {
        await execFileAsync('hyprctl', ['dispatch', 'fullscreen', '0'], { timeout: 1500 });
      } catch {
        recordRuntimeError('Hyprland could not exit fullscreen; try toggling fullscreen from the compositor');
      }
    }
    if (window.isMaximized()) window.unmaximize();
    window.setResizable(false);
    const compactBounds = compactWindowBounds.get(window);
    if (compactBounds && !isWayland) window.setBounds(compactBounds);
    if (!isWayland) window.setAlwaysOnTop(true);
    expandedWindowState.set(window, false);
    return false;
  }

  return enterWindowFullscreen(window);
});

app.whenReady().then(() => {
  if (!hasSingleInstanceLock) return;
  createWindow();
  createIslandWindow();
  app.on('activate', () => {
    if (!mainWindow) {
      createWindow();
      createIslandWindow();
    } else {
      mainWindow.show();
      islandWindow?.hide();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
