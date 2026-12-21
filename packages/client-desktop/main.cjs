const { app, BrowserWindow, Tray, Menu, ipcMain, dialog, shell, nativeImage, Notification } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { Bonjour } = require('bonjour-service');
const { startIppRelay } = require('./ipp-relay.cjs');
const { createClientUpdater } = require('./updater.cjs');

let mainWindow = null;
let tray = null;
let bonjour = null;
let activeBrowser = null;
let ippRelay = null;
let isQuitting = false;
let clientUpdater = null;
const relayLogs = [];

function recordRelayLog({ jobName, hostName, printerName, status, message }) {
  const entry = {
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    time: new Date().toISOString(),
    jobName: jobName || 'Dokumen',
    hostName: hostName || '-',
    printerName: printerName || '-',
    status: status === 'success' ? 'success' : 'error',
    message: message || '',
  };
  relayLogs.unshift(entry);
  if (relayLogs.length > 30) relayLogs.length = 30;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('relay-log', entry);
  }
  return entry;
}

function inspectJwtToken(token) {
  if (!token || typeof token !== 'string') {
    return { expired: false, expiresAt: null, msRemaining: null };
  }
  try {
    const parts = token.split('.');
    if (parts.length < 2) return { expired: false, expiresAt: null, msRemaining: null };
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    if (!payload || typeof payload.exp !== 'number') {
      return { expired: false, expiresAt: null, msRemaining: null };
    }
    const expMs = payload.exp * 1000;
    const msRemaining = expMs - Date.now();
    return {
      expired: msRemaining <= 0,
      expiresAt: new Date(expMs).toISOString(),
      msRemaining,
    };
  } catch {
    return { expired: false, expiresAt: null, msRemaining: null };
  }
}

const DEFAULT_BRIDGE_URL = 'https://nextprintshare-bridge.wasmer.app';
const MAX_LOG_BYTES = 2 * 1024 * 1024;

function getLogPath() {
  return path.join(app.getPath('userData'), 'client-desktop.log');
}

function appendLog(level, message) {
  try {
    const logPath = getLogPath();
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    if (fs.existsSync(logPath)) {
      const stat = fs.statSync(logPath);
      if (stat.size >= MAX_LOG_BYTES) {
        const rotated = `${logPath}.1`;
        try {
          if (fs.existsSync(rotated)) fs.unlinkSync(rotated);
          fs.renameSync(logPath, rotated);
        } catch {}
      }
    }
    fs.appendFileSync(logPath, `${new Date().toISOString()} [${level}] ${message}\n`, 'utf8');
  } catch {}
}

process.on('uncaughtException', (err) => {
  appendLog('ERROR', `uncaughtException: ${err?.stack || err}`);
});

process.on('unhandledRejection', (reason) => {
  appendLog('ERROR', `unhandledRejection: ${reason?.stack || reason}`);
});

function getPrefsPath() {
  return path.join(app.getPath('userData'), 'client-prefs.json');
}

function loadClientPrefs() {
  try {
    const raw = fs.readFileSync(getPrefsPath(), 'utf8');
    return { autoStartInitialized: false, autoUpdate: true, bridgeUrl: DEFAULT_BRIDGE_URL, ...JSON.parse(raw) };
  } catch {
    return { autoStartInitialized: false, autoUpdate: true, bridgeUrl: DEFAULT_BRIDGE_URL };
  }
}

function saveClientPrefs(partial) {
  const next = { ...loadClientPrefs(), ...partial };
  try {
    fs.mkdirSync(path.dirname(getPrefsPath()), { recursive: true });
    fs.writeFileSync(getPrefsPath(), JSON.stringify(next, null, 2), 'utf8');
  } catch {}
  return next;
}

const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
  process.exit(0);
}

app.setAppUserModelId('com.nextprintshare.client');

function resolveAsset(filename) {
  const candidates = [
    path.join(process.resourcesPath || '', 'assets', filename),
    path.join(__dirname, 'assets', filename),
  ];
  return candidates.find((p) => p && fs.existsSync(p)) || '';
}

function getStorePath() {
  return path.join(app.getPath('userData'), 'hosts.json');
}

function readStore() {
  try {
    const raw = fs.readFileSync(getStorePath(), 'utf-8');
    const parsed = JSON.parse(raw);
    return {
      hosts: Array.isArray(parsed.hosts) ? parsed.hosts : [],
      activeUrl: typeof parsed.activeUrl === 'string' ? parsed.activeUrl : null,
    };
  } catch {
    return { hosts: [], activeUrl: null };
  }
}

function writeStore(store) {
  const filePath = getStorePath();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(store, null, 2), 'utf-8');
}

function normalizeServerUrl(input) {
  let trimmed = String(input || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (!/^https?:\/\//i.test(trimmed)) {
    trimmed = `http://${trimmed}`;
  }
  const parsed = new URL(trimmed);
  return parsed.origin;
}

function normalizeBridgeInput(input) {
  let trimmed = String(input || '').trim();
  if (!trimmed) return null;
  if (!/^https?:\/\//i.test(trimmed)) {
    trimmed = `http://${trimmed}`;
  }
  const parsed = new URL(trimmed);
  const hostId = parsed.searchParams.get('host');
  const permanentUrl = hostId ? `${parsed.origin}/?host=${encodeURIComponent(hostId)}` : parsed.origin;
  return { origin: parsed.origin, hostId, permanentUrl };
}

async function safeJson(response) {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    return {
      __nonJson: true,
      success: false,
      status: response.status,
      message: `Respons non-JSON dari server (HTTP ${response.status}).`,
    };
  }
}

function notifyDesktop(title, body) {
  if (!Notification.isSupported()) return;
  try {
    new Notification({ title, body }).show();
  } catch {
    // ignore notification errors
  }
}

async function resolveBridgeIfNeeded(rawInput) {
  const info = normalizeBridgeInput(rawInput);
  if (!info) {
    throw new Error('Alamat server tidak valid.');
  }
  try {
    const query = info.hostId ? `?host=${encodeURIComponent(info.hostId)}` : '';
    const res = await fetch(`${info.origin}/api/bridge/resolve${query}`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(12000),
    });
    const data = await safeJson(res);
    if (!data.__nonJson && data.bridge === true) {
      if (res.ok && data.online && data.tunnelUrl) {
        return {
          isBridge: true,
          offline: false,
          apiUrl: String(data.tunnelUrl).replace(/\/+$/, ''),
          bridgeUrl: info.permanentUrl,
          hostName: data.hostName || info.origin,
        };
      }
      return {
        isBridge: true,
        offline: true,
        bridgeUrl: info.permanentUrl,
        hostName: data.hostName || info.origin,
        message:
          data.message ||
          (data.hostName
            ? `PC Host "${data.hostName}" sedang offline di Wasmer Bridge.`
            : 'Belum ada PC Host online di Wasmer Bridge ini.'),
      };
    }
  } catch {
    // Not a bridge or bridge unreachable as direct host; fall back to direct URL
  }
  return {
    isBridge: false,
    offline: false,
    apiUrl: info.origin,
    bridgeUrl: null,
  };
}

async function fetchHostApiWithBridgeRetry(stored, fallbackUrl, requestFn) {
  let apiUrl = stored?.resolvedUrl || normalizeServerUrl(fallbackUrl);
  if (stored?.bridgeUrl && !stored?.resolvedUrl) {
    const firstResolve = await resolveBridgeIfNeeded(stored.bridgeUrl);
    if (!firstResolve.isBridge) {
      throw new Error('Gagal menghubungi Wasmer Bridge untuk menemukan PC Host.');
    }
    if (firstResolve.offline) {
      const offlineErr = new Error(firstResolve.message);
      offlineErr.isBridgeOffline = true;
      throw offlineErr;
    }
    apiUrl = firstResolve.apiUrl;
    upsertHost({ url: stored.url, bridgeUrl: stored.bridgeUrl, resolvedUrl: apiUrl }, { setActive: false });
  }

  let response;
  try {
    response = await requestFn(apiUrl);
  } catch (err) {
    if (!stored?.bridgeUrl) throw err;
    const refreshed = await resolveBridgeIfNeeded(stored.bridgeUrl);
    if (!refreshed.isBridge) {
      throw new Error('Gagal menghubungi Wasmer Bridge untuk memperbarui rute PC Host.');
    }
    if (refreshed.offline) {
      const offlineErr = new Error(refreshed.message);
      offlineErr.isBridgeOffline = true;
      throw offlineErr;
    }
    apiUrl = refreshed.apiUrl;
    upsertHost({ url: stored.url, bridgeUrl: stored.bridgeUrl, resolvedUrl: apiUrl }, { setActive: false });
    response = await requestFn(apiUrl);
  }

  const retryStatuses = new Set([502, 503, 521, 522, 524, 530]);
  const isNonJson404 =
    response.status === 404 && !(response.headers.get('content-type') || '').toLowerCase().includes('application/json');

  if (stored?.bridgeUrl && (retryStatuses.has(response.status) || isNonJson404)) {
    const refreshed = await resolveBridgeIfNeeded(stored.bridgeUrl);
    if (!refreshed.isBridge) {
      throw new Error('Gagal menghubungi Wasmer Bridge untuk memperbarui rute PC Host.');
    }
    if (refreshed.offline) {
      const offlineErr = new Error(refreshed.message);
      offlineErr.isBridgeOffline = true;
      throw offlineErr;
    }
    if (refreshed.apiUrl) {
      if (refreshed.apiUrl === apiUrl) {
        await new Promise((r) => setTimeout(r, 1200));
      } else {
        apiUrl = refreshed.apiUrl;
        upsertHost({ url: stored.url, bridgeUrl: stored.bridgeUrl, resolvedUrl: apiUrl }, { setActive: false });
      }
      response = await requestFn(apiUrl);
    }
  }

  return { response, apiUrl };
}

function upsertHost(entry, { setActive = true } = {}) {
  const store = readStore();
  const rawUrl = String(entry.url || '').trim();
  const rawBridge = entry.bridgeUrl ? String(entry.bridgeUrl).trim() : '';

  let existingIdx = -1;
  if (rawBridge) {
    existingIdx = store.hosts.findIndex((h) => h.url === rawBridge || h.bridgeUrl === rawBridge);
  }
  if (existingIdx < 0 && rawUrl) {
    existingIdx = store.hosts.findIndex((h) => h.url === rawUrl);
  }
  if (existingIdx < 0 && rawUrl && !rawUrl.includes('?host=')) {
    const normalized = normalizeServerUrl(rawUrl);
    existingIdx = store.hosts.findIndex((h) => h.url === normalized);
  }

  const prev = existingIdx >= 0 ? store.hosts[existingIdx] : {};
  const effectiveBridgeUrl = entry.bridgeUrl !== undefined ? (entry.bridgeUrl || null) : (prev.bridgeUrl || null);
  const url = effectiveBridgeUrl
    ? String(effectiveBridgeUrl)
    : rawUrl.includes('?host=')
      ? rawUrl
      : normalizeServerUrl(rawUrl);
  if (!url) return store;

  const parsed = new URL(url);

  const merged = {
    name: entry.name || prev.name || parsed.hostname,
    url,
    bridgeUrl: effectiveBridgeUrl,
    resolvedUrl: entry.resolvedUrl !== undefined ? entry.resolvedUrl : prev.resolvedUrl || null,
    host: entry.host || prev.host || parsed.hostname,
    port: Number(entry.port || prev.port || (parsed.port || (parsed.protocol === 'https:' ? 443 : 80))),
    token: entry.token !== undefined ? entry.token : prev.token || null,
    tokenExpired: entry.tokenExpired !== undefined ? Boolean(entry.tokenExpired) : Boolean(prev.tokenExpired),
    username: entry.username !== undefined ? entry.username : prev.username || null,
    defaultPrinterId: entry.defaultPrinterId !== undefined ? entry.defaultPrinterId : prev.defaultPrinterId || null,
    defaultPrinterName: entry.defaultPrinterName !== undefined ? entry.defaultPrinterName : prev.defaultPrinterName || null,
    source: entry.source || prev.source || 'manual',
    lastConnectedAt: entry.lastConnectedAt || prev.lastConnectedAt || new Date().toISOString(),
  };

  if (existingIdx >= 0) {
    store.hosts[existingIdx] = merged;
  } else {
    store.hosts.unshift(merged);
  }
  if (setActive || !store.activeUrl) {
    store.activeUrl = url;
  }
  writeStore(store);
  return { store, savedHost: merged };
}

function extractIpv4(service) {
  const addresses = Array.isArray(service.addresses) ? service.addresses : [];
  const ipv4 = addresses.find((addr) => /^\d{1,3}(\.\d{1,3}){3}$/.test(addr) && !addr.startsWith('127.'));
  return ipv4 || addresses[0] || service.host || '127.0.0.1';
}

function startDiscovery() {
  if (!bonjour) {
    bonjour = new Bonjour();
  }
  if (activeBrowser && typeof activeBrowser.stop === 'function') {
    try {
      activeBrowser.stop();
    } catch {
      // ignore stop errors
    }
  }

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('discovery-reset');
  }

  activeBrowser = bonjour.find({ type: 'http' }, (service) => {
    const isNps =
      service.txt?.app === 'NextPrintShare' ||
      String(service.name || '').toLowerCase().includes('nextprintshare');
    if (!isNps) return;

    const host = extractIpv4(service);
    const port = service.port || 54321;
    const url = `http://${host}:${port}`;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('host-discovered', {
        name: service.name || 'NextPrintShare Host',
        host,
        port,
        url,
        txt: service.txt || {},
      });
    }
  });
}

function showMainWindow(focusTab) {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  if (focusTab && !mainWindow.isDestroyed()) {
    if (mainWindow.webContents.isLoading()) {
      mainWindow.webContents.once('did-finish-load', () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('focus-tab', focusTab);
        }
      });
    } else {
      mainWindow.webContents.send('focus-tab', focusTab);
    }
  }
}

function rebuildTrayMenu() {
  if (!tray) return;
  const updateState = clientUpdater ? clientUpdater.getState() : { status: 'idle', autoUpdate: true };
  const template = [
    { label: `NextPrintShare Client v${app.getVersion()}`, enabled: false },
  ];

  if (updateState.status === 'downloaded') {
    template.push({
      label: `Pasang Pembaruan v${updateState.latestVersion || ''} & Restart Sekarang`,
      click: () => void clientUpdater?.installNow(),
    });
  } else if (updateState.status === 'downloading') {
    template.push({
      label: `Mengunduh Pembaruan v${updateState.latestVersion || ''} (${updateState.progress || 0}%)...`,
      enabled: false,
    });
  }

  template.push(
    { type: 'separator' },
    { label: 'Buka NextPrintShare Client', click: () => showMainWindow() },
    { label: 'Cetak Cepat (Quick Drop)', click: () => showMainWindow('quickdrop') },
    { label: 'Pindai Host WiFi Ulang', click: () => startDiscovery() },
    {
      label: 'Bersihkan Antrean Error Printer Virtual',
      click: async () => {
        const res = await clearVirtualPrinterQueue('NextPrintShare Virtual Printer');
        notifyDesktop('Antrean Printer Virtual', res.message);
      },
    },
    { type: 'separator' },
    {
      label: 'Pembaruan Otomatis (Auto-Update)',
      type: 'checkbox',
      checked: updateState.autoUpdate !== false,
      click: (item) => clientUpdater?.setAutoUpdate(item.checked),
    },
    {
      label: 'Cek Pembaruan Aplikasi',
      click: () => void clientUpdater?.checkForUpdates({ manual: true }),
    },
    {
      label: 'Jalankan Otomatis saat Windows Startup',
      type: 'checkbox',
      checked: app.getLoginItemSettings({ args: ['--hidden'] }).openAtLogin,
      click: (item) => {
        app.setLoginItemSettings({
          openAtLogin: item.checked,
          args: ['--hidden'],
        });
      },
    },
    {
      label: 'Buka Log',
      click: () => {
        const logPath = getLogPath();
        if (!fs.existsSync(logPath)) {
          appendLog('INFO', 'Log file dibuat.');
        }
        void shell.openPath(logPath);
      },
    },
    { type: 'separator' },
    {
      label: 'Keluar',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    }
  );

  tray.setContextMenu(Menu.buildFromTemplate(template));
}

function createTray() {
  const iconPath = resolveAsset('tray.png') || resolveAsset('icon.png');
  const icon = iconPath ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty();
  tray = new Tray(icon.isEmpty() ? icon : icon.resize({ width: 16, height: 16 }));
  tray.setToolTip('NextPrintShare Client');

  rebuildTrayMenu();
  tray.on('double-click', () => showMainWindow());
}

function createWindow() {
  const iconPath = resolveAsset('icon.ico') || resolveAsset('icon.png');
  mainWindow = new BrowserWindow({
    width: 980,
    height: 700,
    minWidth: 760,
    minHeight: 560,
    title: `NextPrintShare Client v${app.getVersion()}`,
    icon: iconPath || undefined,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.loadFile(path.join(__dirname, 'ui', 'index.html'));

  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
}

function runExecFile(cmd, args) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true }, (error, stdout, stderr) => {
      resolve({ error, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

function psSingleQuote(value) {
  return String(value || '').replace(/'/g, "''");
}

async function probeIppEndpoint(ippUrl) {
  const reqHeader = Buffer.alloc(8);
  reqHeader[0] = 2;
  reqHeader[1] = 0;
  reqHeader.writeInt16BE(0x000b, 2); // Get-Printer-Attributes
  reqHeader.writeInt32BE(1, 4);
  const payload = Buffer.concat([reqHeader, Buffer.from([0x01, 0x03])]);

  try {
    const response = await fetch(ippUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/ipp' },
      body: payload,
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      return { ok: false, message: `Endpoint IPP merespons HTTP ${response.status}.` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, message: `Tidak dapat menjangkau endpoint IPP (${ippUrl}): ${err.message}` };
  }
}

async function runWindowsElevatedPs1(psScriptContent) {
  const id = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const scriptPath = path.join(os.tmpdir(), `nps-printer-${id}.ps1`);
  const resultPath = path.join(os.tmpdir(), `nps-printer-${id}.txt`);
  const resolvedScript = psScriptContent.replace('__RESULT_PATH__', psSingleQuote(resultPath));

  fs.writeFileSync(scriptPath, resolvedScript, 'utf8');

  try {
    const sessionCheck = await runExecFile('net.exe', ['session']);
    const isAdmin = !sessionCheck.error;

    let execRes;
    if (isAdmin) {
      execRes = await runExecFile('powershell.exe', [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        scriptPath,
      ]);
    } else {
      const escapedScript = psSingleQuote(scriptPath).replace(/"/g, '""');
      const elevateCmd = `$p = Start-Process -FilePath 'powershell.exe' -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${escapedScript}"'; exit $p.ExitCode`;
      execRes = await runExecFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', elevateCmd]);
    }

    const resultText = fs.existsSync(resultPath) ? fs.readFileSync(resultPath, 'utf8').trim() : '';
    const errText = `${execRes.stderr || ''} ${execRes.error?.message || ''}`.trim();

    if (/canceled by the user|dibatalkan|1223/i.test(errText) && !resultText) {
      return {
        ok: false,
        canceled: true,
        message: 'Pemasangan dibatalkan pada dialog izin Administrator (UAC).',
      };
    }

    return {
      ok: resultText.startsWith('OK:'),
      resultText,
      errText,
    };
  } finally {
    try {
      if (fs.existsSync(scriptPath)) fs.unlinkSync(scriptPath);
    } catch {
      // ignore cleanup errors
    }
    try {
      if (fs.existsSync(resultPath)) fs.unlinkSync(resultPath);
    } catch {
      // ignore cleanup errors
    }
  }
}

function sanitizePrinterName(name) {
  return String(name || 'NextPrintShare Virtual Printer')
    .replace(/[^a-zA-Z0-9 ._-]/g, '')
    .trim() || 'NextPrintShare Virtual Printer';
}

function markHostTokenExpired(url, reason) {
  const store = readStore();
  const idx = store.hosts.findIndex((h) => h.url === url);
  if (idx >= 0) {
    store.hosts[idx].tokenExpired = true;
    writeStore(store);
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('auth-expired', {
      url,
      message: reason || 'Sesi login pada host ini telah berakhir. Silakan login ulang.',
    });
  }
}

function decorateHost(h) {
  const info = inspectJwtToken(h.token);
  return {
    ...h,
    tokenExpired: Boolean(h.tokenExpired || info.expired),
    tokenExpiresAt: info.expiresAt,
  };
}

async function refreshHostTokenIfNeeded(host, force = false) {
  if (!host || !host.token) return false;
  const info = inspectJwtToken(host.token);
  if (info.expired) {
    markHostTokenExpired(host.url, `Sesi untuk ${host.name || host.url} telah habis. Silakan login ulang.`);
    return false;
  }
  const FIVE_DAYS_MS = 5 * 24 * 60 * 60 * 1000;
  if (!force && info.msRemaining !== null && info.msRemaining > FIVE_DAYS_MS) {
    return true;
  }
  try {
    const { response } = await fetchHostApiWithBridgeRetry(host, host.url, (apiUrl) =>
      fetch(`${apiUrl}/api/v1/auth/refresh`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${host.token}` },
        signal: AbortSignal.timeout(12000),
      })
    );
    if (response.status === 401) {
      markHostTokenExpired(host.url, `Sesi untuk ${host.name || host.url} tidak valid. Silakan login ulang.`);
      return false;
    }
    const data = await safeJson(response);
    if (response.ok && data.success && data.token) {
      const store = readStore();
      const idx = store.hosts.findIndex((x) => x.url === host.url);
      if (idx >= 0) {
        store.hosts[idx].token = data.token;
        store.hosts[idx].tokenExpired = false;
        writeStore(store);
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('hosts-updated');
      }
      return true;
    }
  } catch {
    // Ignore transient network errors during background refresh
  }
  return false;
}

async function clearVirtualPrinterQueue(rawName) {
  const printerName = sanitizePrinterName(rawName);
  if (process.platform === 'win32') {
    const nonElevCmd = `$jobs = @(Get-PrintJob -PrinterName '${psSingleQuote(printerName)}' -ErrorAction SilentlyContinue); if ($jobs.Count -eq 0) { 'OK:0'; exit 0 }; $jobs | Remove-PrintJob -ErrorAction Stop; "OK:$($jobs.Count)"`;
    const quick = await runExecFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', nonElevCmd]);
    const quickOut = String(quick.stdout || '').trim();
    if (!quick.error && quickOut.startsWith('OK:')) {
      const count = Number(quickOut.slice(3)) || 0;
      const msg =
        count > 0
          ? `${count} antrean cetak di '${printerName}' berhasil dibersihkan.`
          : `Tidak ada antrean tersangkut di '${printerName}'.`;
      recordRelayLog({ jobName: printerName, status: 'success', message: msg });
      return { success: true, count, message: msg };
    }

    const psLines = [
      `$ErrorActionPreference = 'Stop'`,
      `$resultPath = '__RESULT_PATH__'`,
      `$printerName = '${psSingleQuote(printerName)}'`,
      `try {`,
      `  $jobs = @(Get-PrintJob -PrinterName $printerName -ErrorAction SilentlyContinue)`,
      `  if ($jobs.Count -eq 0) {`,
      `    [System.IO.File]::WriteAllText($resultPath, 'OK:0', [System.Text.Encoding]::UTF8)`,
      `    exit 0`,
      `  }`,
      `  $jobs | Remove-PrintJob -ErrorAction Stop`,
      `  [System.IO.File]::WriteAllText($resultPath, ("OK:" + $jobs.Count), [System.Text.Encoding]::UTF8)`,
      `  exit 0`,
      `} catch {`,
      `  [System.IO.File]::WriteAllText($resultPath, ('ERR:' + $_.Exception.Message), [System.Text.Encoding]::UTF8)`,
      `  exit 1`,
      `}`,
    ];
    const elevated = await runWindowsElevatedPs1(psLines.join('\r\n'));
    if (elevated.ok) {
      const count = Number(elevated.resultText.slice(3)) || 0;
      const msg =
        count > 0
          ? `${count} antrean cetak di '${printerName}' berhasil dibersihkan.`
          : `Tidak ada antrean tersangkut di '${printerName}'.`;
      recordRelayLog({ jobName: printerName, status: 'success', message: msg });
      return { success: true, count, message: msg };
    }
    if (elevated.canceled) {
      return { success: false, message: 'Pembersihan antrean dibatalkan pada dialog izin Administrator (UAC).' };
    }
    const detail = elevated.resultText.startsWith('ERR:') ? elevated.resultText.slice(4) : elevated.errText;
    return { success: false, message: detail || 'Gagal membersihkan antrean printer virtual.' };
  }

  const res = await runExecFile('cancel', ['-a', printerName]);
  if (res.error) {
    return { success: false, message: res.stderr || res.error.message };
  }
  const msg = `Antrean printer '${printerName}' berhasil dibersihkan.`;
  recordRelayLog({ jobName: printerName, status: 'success', message: msg });
  return { success: true, message: msg };
}

function setupIpc() {
  ipcMain.handle('get-app-info', () => ({
    version: app.getVersion(),
    platform: process.platform,
    hostname: os.hostname(),
  }));

  ipcMain.handle('get-relay-info', () => ({
    active: Boolean(ippRelay),
    port: ippRelay ? ippRelay.port : 54322,
    url: ippRelay ? ippRelay.url : 'http://127.0.0.1:54322/ipp/print',
  }));

  ipcMain.handle('get-relay-logs', () => relayLogs);

  ipcMain.handle('get-bridge-url', () => loadClientPrefs().bridgeUrl || DEFAULT_BRIDGE_URL);
  ipcMain.handle('set-bridge-url', (_event, url) => {
    const cleaned = String(url || '').trim() || DEFAULT_BRIDGE_URL;
    saveClientPrefs({ bridgeUrl: cleaned });
    return cleaned;
  });

  ipcMain.handle('get-update-state', () => (clientUpdater ? clientUpdater.getState() : null));
  ipcMain.handle('check-for-updates', async () => (clientUpdater ? clientUpdater.checkForUpdates({ manual: true }) : null));
  ipcMain.handle('install-update-now', async () => (clientUpdater ? clientUpdater.installNow() : false));
  ipcMain.handle('set-auto-update', (_event, enabled) => (clientUpdater ? clientUpdater.setAutoUpdate(Boolean(enabled)) : null));

  ipcMain.handle('check-bridge', async (_event, { bridgeUrl }) => {
    try {
      const info = normalizeBridgeInput(bridgeUrl);
      if (!info) {
        return { success: false, message: 'URL Wasmer Bridge tidak valid.' };
      }

      const [hostsRes, resolveRes] = await Promise.all([
        fetch(`${info.origin}/api/bridge/hosts`, {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(12000),
        }).catch(() => null),
        fetch(`${info.origin}/api/bridge/resolve${info.hostId ? `?host=${encodeURIComponent(info.hostId)}` : ''}`, {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(12000),
        }),
      ]);

      const resolveData = await safeJson(resolveRes);
      if (resolveData.__nonJson || resolveData.bridge !== true) {
        return {
          success: false,
          message: resolveData.message || 'Endpoint tersebut bukan server NextPrintShare Wasmer Bridge.',
        };
      }

      let hosts = [];
      if (hostsRes && hostsRes.ok) {
        const hostsJson = await safeJson(hostsRes);
        if (Array.isArray(hostsJson.hosts)) {
          hosts = hostsJson.hosts;
        }
      }

      if (hosts.length === 0 && resolveData.hostName) {
        hosts.push({
          hostId: resolveData.hostId || 'default',
          hostName: resolveData.hostName,
          online: Boolean(resolveData.online),
          lastSeenAt: resolveData.lastSeenAt || null,
        });
      }

      return {
        success: true,
        origin: info.origin,
        hosts,
        defaultResolved: resolveData,
      };
    } catch (err) {
      return { success: false, message: `Gagal menghubungi Wasmer Bridge: ${err.message}` };
    }
  });

  ipcMain.handle('set-default-printer', (_event, { url, printerId, printerName }) => {
    try {
      const stored = readStore().hosts.find((h) => h.url === url);
      const res = upsertHost(
        {
          url,
          bridgeUrl: stored?.bridgeUrl,
          defaultPrinterId: printerId || null,
          defaultPrinterName: printerName || null,
        },
        { setActive: false }
      );
      return { success: true, host: res.savedHost };
    } catch (err) {
      return { success: false, message: err.message };
    }
  });

  ipcMain.handle('get-hosts', () => {
    const store = readStore();
    return {
      ...store,
      hosts: store.hosts.map(decorateHost),
    };
  });

  ipcMain.handle('save-host', (_event, host) => {
    try {
      const res = upsertHost(host);
      return { success: true, ...res };
    } catch (err) {
      return { success: false, message: err.message };
    }
  });

  ipcMain.handle('remove-host', (_event, url) => {
    const store = readStore();
    store.hosts = store.hosts.filter((h) => h.url !== url);
    if (store.activeUrl === url) {
      store.activeUrl = store.hosts[0]?.url || null;
    }
    writeStore(store);
    return { success: true, store };
  });

  ipcMain.handle('set-active-host', (_event, url) => {
    const store = readStore();
    store.activeUrl = url || null;
    writeStore(store);
    return { success: true };
  });

  ipcMain.handle('discover-hosts', () => {
    startDiscovery();
    return { success: true };
  });

  ipcMain.handle('connect-pin', async (_event, { url, pinCode }) => {
    try {
      const target = await resolveBridgeIfNeeded(url);
      if (target.offline) {
        return { success: false, message: target.message };
      }

      const response = await fetch(`${target.apiUrl}/api/v1/pairing/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pinCode: String(pinCode || '').trim(), deviceName: os.hostname() }),
        signal: AbortSignal.timeout(15000),
      });
      const data = await safeJson(response);
      if (!response.ok || !data.success || !data.token) {
        return { success: false, message: data.message || `Server menolak pairing (${response.status}).` };
      }

      const { savedHost } = upsertHost({
        name: target.hostName || new URL(target.apiUrl).hostname,
        url: target.bridgeUrl || target.apiUrl,
        bridgeUrl: target.bridgeUrl,
        resolvedUrl: target.apiUrl,
        token: data.token,
        tokenExpired: false,
        username: data.user?.username || 'paired-client',
        source: target.isBridge ? 'wasmer-bridge' : 'manual',
        lastConnectedAt: new Date().toISOString(),
      });
      return { success: true, host: savedHost, user: data.user };
    } catch (err) {
      return { success: false, message: `Tidak dapat menghubungi server: ${err.message}` };
    }
  });

  ipcMain.handle('connect-password', async (_event, { url, username, password }) => {
    try {
      const target = await resolveBridgeIfNeeded(url);
      if (target.offline) {
        return { success: false, message: target.message };
      }

      const response = await fetch(`${target.apiUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password, clientType: 'desktop' }),
        signal: AbortSignal.timeout(15000),
      });
      const data = await safeJson(response);
      if (!response.ok || !data.success || !data.token) {
        return { success: false, message: data.message || `Login gagal (${response.status}).` };
      }

      const { savedHost } = upsertHost({
        name: target.hostName || new URL(target.apiUrl).hostname,
        url: target.bridgeUrl || target.apiUrl,
        bridgeUrl: target.bridgeUrl,
        resolvedUrl: target.apiUrl,
        token: data.token,
        tokenExpired: false,
        username: data.user?.username || username,
        source: target.isBridge ? 'wasmer-bridge' : 'manual',
        lastConnectedAt: new Date().toISOString(),
      });
      return { success: true, host: savedHost, user: data.user };
    } catch (err) {
      return { success: false, message: `Tidak dapat menghubungi server: ${err.message}` };
    }
  });

  ipcMain.handle('fetch-printers', async (_event, { url, token }) => {
    try {
      const stored = readStore().hosts.find((h) => h.url === url);
      const { response } = await fetchHostApiWithBridgeRetry(stored, url, (apiUrl) =>
        fetch(`${apiUrl}/api/v1/printers`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(15000),
        })
      );
      const data = await safeJson(response);
      if (response.status === 401) {
        const msg = 'Sesi login pada host ini telah berakhir (401). Silakan login ulang.';
        markHostTokenExpired(url, msg);
        return { success: false, unauthorized: true, message: msg };
      }
      if (!response.ok || !data.success) {
        return { success: false, message: data.message || `HTTP ${response.status}` };
      }
      return { success: true, printers: data.printers || [] };
    } catch (err) {
      return { success: false, message: err.message };
    }
  });

  const fileDialogFilters = [
    {
      name: 'Dokumen Kerja & Gambar',
      extensions: [
        'pdf', 'png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif',
        'docx', 'doc', 'rtf', 'odt', 'xlsx', 'xls', 'ods',
        'pptx', 'ppt', 'odp', 'csv', 'tsv', 'txt', 'md', 'json', 'xml', 'log', 'html', 'htm'
      ],
    },
    { name: 'Semua File', extensions: ['*'] },
  ];

  ipcMain.handle('select-file', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Pilih Dokumen untuk Dicetak',
      properties: ['openFile'],
      filters: fileDialogFilters,
    });
    if (res.canceled || !res.filePaths?.[0]) return null;
    const filePath = res.filePaths[0];
    const stat = fs.statSync(filePath);
    return {
      path: filePath,
      name: path.basename(filePath),
      size: stat.size,
    };
  });

  ipcMain.handle('select-files', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Pilih Dokumen untuk Dicetak',
      properties: ['openFile', 'multiSelections'],
      filters: fileDialogFilters,
    });
    if (res.canceled || !res.filePaths?.length) return [];
    return res.filePaths.map((filePath) => {
      const stat = fs.statSync(filePath);
      return {
        path: filePath,
        name: path.basename(filePath),
        size: stat.size,
      };
    });
  });

  ipcMain.handle('quick-print', async (_event, { url, token, printerId, filePath, options }) => {
    try {
      const stored = readStore().hosts.find((h) => h.url === url);
      const fileBuffer = await fs.promises.readFile(filePath);
      const fileName = path.basename(filePath);

      const { response } = await fetchHostApiWithBridgeRetry(stored, url, (apiUrl) => {
        const form = new FormData();
        form.append('file', new Blob([fileBuffer]), fileName);
        form.append('options', JSON.stringify(options || {}));
        return fetch(`${apiUrl}/api/v1/printers/${encodeURIComponent(printerId)}/print`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
          body: form,
          signal: AbortSignal.timeout(60000),
        });
      });

      const data = await safeJson(response);
      if (response.status === 401) {
        const msg = 'Sesi login pada host ini telah berakhir (401). Silakan login ulang.';
        markHostTokenExpired(url, msg);
        return { success: false, unauthorized: true, message: msg };
      }
      if (!response.ok || !data.success) {
        return { success: false, message: data.message || `Gagal mencetak (${response.status}).` };
      }
      return { success: true, message: data.message || 'Dokumen masuk antrean cetak.', job: data.job };
    } catch (err) {
      return { success: false, message: `Gagal mengirim dokumen: ${err.message}` };
    }
  });

  ipcMain.handle('install-virtual-printer', async (_event, { host, port, name, useOnlineRelay }) => {
    const safeHost = useOnlineRelay
      ? '127.0.0.1'
      : String(host || '').replace(/[^a-zA-Z0-9.:-]/g, '');
    const safePort = useOnlineRelay
      ? (ippRelay ? ippRelay.port : 54322)
      : (Number(port) || 54321);
    const printerName = sanitizePrinterName(name);
    if (!safeHost) {
      return { success: false, message: 'Host target tidak valid.' };
    }

    const ippUrl = `http://${safeHost}:${safePort}/ipp/print`;

    if (process.platform === 'win32') {
      const probe = await probeIppEndpoint(ippUrl);
      if (!probe.ok) {
        return {
          success: false,
          message: `Gagal memeriksa layanan IPP Host sebelum memasang printer: ${probe.message}`,
        };
      }

      const psLines = [
        `$ErrorActionPreference = 'Stop'`,
        `$resultPath = '__RESULT_PATH__'`,
        `$ippUrl = '${psSingleQuote(ippUrl)}'`,
        `$printerName = '${psSingleQuote(printerName)}'`,
        `$errors = @()`,
        `try {`,
        `  $drivers = @('Microsoft IPP Class Driver')`,
        `  $chosenDriver = $null`,
        `  foreach ($d in $drivers) {`,
        `    if ((Get-PrinterDriver -Name $d -ErrorAction SilentlyContinue)) { $chosenDriver = $d; break }`,
        `  }`,
        `  if ((Get-Printer -Name $printerName -ErrorAction SilentlyContinue)) {`,
        `    Remove-Printer -Name $printerName -ErrorAction SilentlyContinue`,
        `  }`,
        `  # Attempt 1: Native Add-Printer -IppURL`,
        `  try {`,
        `    Add-Printer -Name $printerName -IppURL $ippUrl -ErrorAction Stop`,
        `    if ((Get-Printer -Name $printerName -ErrorAction SilentlyContinue)) {`,
        `      [System.IO.File]::WriteAllText($resultPath, 'OK:Add-Printer-IppURL', [System.Text.Encoding]::UTF8)`,
        `      exit 0`,
        `    }`,
        `  } catch { $errors += "IppURL: $($_.Exception.Message)" }`,
        `  # Attempt 2: Add-Printer with PortName set directly to IPP URL`,
        `  if ($chosenDriver) {`,
        `    try {`,
        `      Add-Printer -Name $printerName -DriverName $chosenDriver -PortName $ippUrl -ErrorAction Stop`,
        `      if ((Get-Printer -Name $printerName -ErrorAction SilentlyContinue)) {`,
        `        [System.IO.File]::WriteAllText($resultPath, "OK:Add-Printer-PortName:$chosenDriver", [System.Text.Encoding]::UTF8)`,
        `        exit 0`,
        `      }`,
        `    } catch { $errors += "PortName: $($_.Exception.Message)" }`,
        `    # Attempt 3: Legacy printui.dll Internet Port wrapper`,
        `    try {`,
        `      $infPath = Join-Path $env:WINDIR 'inf\\ntprint.inf'`,
        `      $argLine = 'printui.dll,PrintUIEntry /if /b "' + $printerName + '" /f "' + $infPath + '" /r "' + $ippUrl + '" /m "' + $chosenDriver + '" /z /u /x'`,
        `      $rp = Start-Process -FilePath 'rundll32.exe' -ArgumentList $argLine -Wait -PassThru -WindowStyle Hidden`,
        `      Start-Sleep -Seconds 1`,
        `      if ((Get-Printer -Name $printerName -ErrorAction SilentlyContinue)) {`,
        `        [System.IO.File]::WriteAllText($resultPath, "OK:PrintUI:$chosenDriver", [System.Text.Encoding]::UTF8)`,
        `        exit 0`,
        `      }`,
        `      $errors += "PrintUI exit=$($rp.ExitCode)"`,
        `    } catch { $errors += "PrintUI: $($_.Exception.Message)" }`,
        `  } else {`,
        `    $errors += 'Driver Microsoft IPP Class Driver tidak ditemukan. Aktifkan fitur Windows "Internet Printing Client" melalui Optional Features.'`,
        `  }`,
        `  [System.IO.File]::WriteAllText($resultPath, ('ERR:' + ($errors -join ' | ')), [System.Text.Encoding]::UTF8)`,
        `  exit 1`,
        `} catch {`,
        `  [System.IO.File]::WriteAllText($resultPath, ('ERR:' + $_.Exception.Message), [System.Text.Encoding]::UTF8)`,
        `  exit 1`,
        `}`,
      ];

      const elevated = await runWindowsElevatedPs1(psLines.join('\r\n'));
      if (elevated.ok) {
        return {
          success: true,
          message: `Printer virtual '${printerName}' berhasil dipasang ke ${ippUrl} (${elevated.resultText.slice(3)}).`,
        };
      }
      if (elevated.canceled) {
        return { success: false, message: elevated.message };
      }
      const detail = elevated.resultText.startsWith('ERR:')
        ? elevated.resultText.slice(4)
        : elevated.errText || 'Kesalahan tidak diketahui saat mendaftarkan printer Windows.';
      return {
        success: false,
        message: `Gagal memasang printer virtual Windows: ${detail}`,
      };
    }

    const res = await runExecFile('lpadmin', ['-p', printerName, '-E', '-v', ippUrl, '-m', 'everywhere']);
    if (res.error) {
      return { success: false, message: `Gagal memasang printer CUPS: ${res.stderr || res.error.message}` };
    }
    return {
      success: true,
      message: `Printer virtual '${printerName}' berhasil ditambahkan via CUPS.`,
    };
  });

  ipcMain.handle('remove-virtual-printer', async (_event, { name, host, port, useOnlineRelay }) => {
    const printerName = sanitizePrinterName(name);
    const safeHost = useOnlineRelay
      ? '127.0.0.1'
      : String(host || '').replace(/[^a-zA-Z0-9.:-]/g, '');
    const safePort = useOnlineRelay
      ? (ippRelay ? ippRelay.port : 54322)
      : (Number(port) || 54321);
    const ippUrl = safeHost ? `http://${safeHost}:${safePort}/ipp/print` : '';

    if (process.platform === 'win32') {
      const psLines = [
        `$ErrorActionPreference = 'Continue'`,
        `$resultPath = '__RESULT_PATH__'`,
        `$printerName = '${psSingleQuote(printerName)}'`,
        `$ippUrl = '${psSingleQuote(ippUrl)}'`,
        `try {`,
        `  if ((Get-Printer -Name $printerName -ErrorAction SilentlyContinue)) {`,
        `    Remove-Printer -Name $printerName -ErrorAction Stop`,
        `  }`,
        `  if ($ippUrl -and (Get-PrinterPort -Name $ippUrl -ErrorAction SilentlyContinue)) {`,
        `    Remove-PrinterPort -Name $ippUrl -ErrorAction SilentlyContinue`,
        `  }`,
        `  [System.IO.File]::WriteAllText($resultPath, 'OK:Removed', [System.Text.Encoding]::UTF8)`,
        `  exit 0`,
        `} catch {`,
        `  [System.IO.File]::WriteAllText($resultPath, ('ERR:' + $_.Exception.Message), [System.Text.Encoding]::UTF8)`,
        `  exit 1`,
        `}`,
      ];
      const elevated = await runWindowsElevatedPs1(psLines.join('\r\n'));
      if (elevated.ok) {
        return { success: true, message: `Printer virtual '${printerName}' telah dihapus.` };
      }
      if (elevated.canceled) {
        return { success: false, message: 'Penghapusan dibatalkan pada dialog izin Administrator (UAC).' };
      }
      const detail = elevated.resultText.startsWith('ERR:') ? elevated.resultText.slice(4) : elevated.errText;
      return { success: false, message: detail || 'Gagal menghapus printer virtual Windows.' };
    }

    const res = await runExecFile('lpadmin', ['-x', printerName]);
    if (res.error) {
      return { success: false, message: res.stderr || res.error.message };
    }
    return { success: true, message: `Printer virtual '${printerName}' telah dihapus.` };
  });

  ipcMain.handle('clear-virtual-printer-queue', async (_event, { name } = {}) => {
    return clearVirtualPrinterQueue(name);
  });

  ipcMain.handle('open-external', async (_event, url) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        await shell.openExternal(parsed.toString());
        return { success: true };
      }
      return { success: false, message: 'Protokol URL tidak didukung.' };
    } catch {
      return { success: false, message: 'URL tidak valid.' };
    }
  });
}

function detectBufferFormat(buf) {
  if (!buf || buf.length < 4) return null;
  if (buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-') {
    return { ext: '.pdf', mime: 'application/pdf' };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: '.jpg', mime: 'image/jpeg' };
  }
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { ext: '.png', mime: 'image/png' };
  }
  return null;
}

async function resolveDefaultPrinterForHost(activeHost) {
  const { response: pRes } = await fetchHostApiWithBridgeRetry(activeHost, activeHost.url, (apiUrl) =>
    fetch(`${apiUrl}/api/v1/printers`, {
      headers: { Authorization: `Bearer ${activeHost.token}` },
      signal: AbortSignal.timeout(15000),
    })
  );
  if (pRes.status === 401) {
    return { unauthorized: true };
  }
  const pData = await safeJson(pRes);
  const enabled = (pData.printers || []).filter((p) => p.isEnabled !== false);
  const chosen = enabled.find((p) => p.isDefault) || enabled[0];
  if (!chosen) return { chosen: null };
  upsertHost(
    {
      url: activeHost.url,
      bridgeUrl: activeHost.bridgeUrl,
      defaultPrinterId: chosen.id,
      defaultPrinterName: chosen.displayName || chosen.name,
    },
    { setActive: false }
  );
  return { chosen };
}

async function handleRelayDocument({ documentData, jobName, copies, colorMode, duplex, paperSize, orientation }) {
  const store = readStore();
  const activeHost = store.hosts.find((h) => h.url === store.activeUrl) || store.hosts.find((h) => h.token);
  if (!activeHost || !activeHost.token) {
    const msg = 'Belum ada host aktif yang terhubung dan login di Client Desktop.';
    recordRelayLog({ jobName, status: 'error', message: msg });
    notifyDesktop('Printer Virtual Online', msg);
    return { success: false, message: msg };
  }

  const jwtCheck = inspectJwtToken(activeHost.token);
  if (jwtCheck.expired) {
    const msg = `Sesi login ke ${activeHost.name || activeHost.url} sudah kedaluwarsa. Buka NextPrintShare Client untuk login ulang.`;
    markHostTokenExpired(activeHost.url, msg);
    recordRelayLog({ jobName, hostName: activeHost.name, printerName: activeHost.defaultPrinterName, status: 'error', message: msg });
    notifyDesktop('Sesi Login Kedaluwarsa', msg);
    return { success: false, message: msg };
  }

  const detected = detectBufferFormat(documentData);
  if (!detected) {
    const msg = 'Format dokumen dari driver printer tidak didukung (bukan PDF/JPG/PNG).';
    recordRelayLog({ jobName, hostName: activeHost.name, printerName: activeHost.defaultPrinterName, status: 'error', message: msg });
    notifyDesktop('Format Tidak Didukung', msg);
    return { success: false, message: msg };
  }

  try {
    let targetPrinterId = activeHost.defaultPrinterId;
    let targetPrinterName = activeHost.defaultPrinterName;
    if (!targetPrinterId) {
      const resolved = await resolveDefaultPrinterForHost(activeHost);
      if (resolved.unauthorized) {
        const msg = 'Sesi login ditolak server (401). Silakan login ulang di Client Desktop.';
        markHostTokenExpired(activeHost.url, msg);
        recordRelayLog({ jobName, hostName: activeHost.name, status: 'error', message: msg });
        notifyDesktop('Sesi Login Kedaluwarsa', msg);
        return { success: false, message: msg };
      }
      if (!resolved.chosen) {
        const msg = 'Tidak ada printer aktif di PC Host tujuan.';
        recordRelayLog({ jobName, hostName: activeHost.name, status: 'error', message: msg });
        notifyDesktop('Printer Virtual Online', msg);
        return { success: false, message: msg };
      }
      targetPrinterId = resolved.chosen.id;
      targetPrinterName = resolved.chosen.displayName || resolved.chosen.name;
    }

    const baseName = String(jobName || 'Virtual_Online_Print').trim() || 'Virtual_Online_Print';
    const safeFileName = baseName.toLowerCase().endsWith(detected.ext) ? baseName : `${baseName}${detected.ext}`;

    const sendPrintTo = (printerId) =>
      fetchHostApiWithBridgeRetry(activeHost, activeHost.url, (apiUrl) => {
        const form = new FormData();
        form.append('file', new Blob([documentData], { type: detected.mime }), safeFileName);
        form.append(
          'options',
          JSON.stringify({
            copies: copies || 1,
            colorMode: colorMode || 'color',
            paperSize: paperSize || 'A4',
            orientation: orientation || 'portrait',
            duplex: duplex || 'simplex',
          })
        );
        return fetch(`${apiUrl}/api/v1/printers/${encodeURIComponent(printerId)}/print`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${activeHost.token}` },
          body: form,
          signal: AbortSignal.timeout(60000),
        });
      });

    let { response } = await sendPrintTo(targetPrinterId);
    let data = await safeJson(response);

    if (response.status === 401) {
      const msg = 'Sesi login kedaluwarsa (401). Silakan login ulang di NextPrintShare Client.';
      markHostTokenExpired(activeHost.url, msg);
      recordRelayLog({ jobName: safeFileName, hostName: activeHost.name, printerName: targetPrinterName, status: 'error', message: msg });
      notifyDesktop('Sesi Login Kedaluwarsa', msg);
      return { success: false, message: msg };
    }

    if ((response.status === 404 || response.status === 400) && activeHost.defaultPrinterId) {
      const fallback = await resolveDefaultPrinterForHost(activeHost);
      if (fallback.chosen && fallback.chosen.id !== targetPrinterId) {
        targetPrinterId = fallback.chosen.id;
        targetPrinterName = fallback.chosen.displayName || fallback.chosen.name;
        const retried = await sendPrintTo(targetPrinterId);
        response = retried.response;
        data = await safeJson(response);
      }
    }

    if (!response.ok || !data.success) {
      const errMsg = data.message || `HTTP ${response.status}`;
      recordRelayLog({ jobName: safeFileName, hostName: activeHost.name, printerName: targetPrinterName, status: 'error', message: errMsg });
      notifyDesktop('Gagal Mencetak Online', errMsg);
      return { success: false, message: errMsg };
    }

    const okMsg = data.message || `Terkirim ke ${targetPrinterName || activeHost.name || 'Host'}`;
    recordRelayLog({ jobName: safeFileName, hostName: activeHost.name, printerName: targetPrinterName, status: 'success', message: okMsg });
    notifyDesktop('Cetakan Dikirim ke Host', `${safeFileName} masuk antrean cetak ${activeHost.name || 'Host'}.`);
    return { success: true, job: data.job };
  } catch (err) {
    const errMsg = err.message || 'Gagal menghubungi host.';
    recordRelayLog({ jobName, hostName: activeHost.name, printerName: activeHost.defaultPrinterName, status: 'error', message: errMsg });
    notifyDesktop('Gagal Mencetak Online', errMsg);
    return { success: false, message: errMsg };
  }
}

app.on('second-instance', () => {
  showMainWindow();
});

app.whenReady().then(async () => {
  const prefs = loadClientPrefs();
  if (app.isPackaged && !prefs.autoStartInitialized && process.env.NEXTPRINTSHARE_NO_STARTUP !== '1') {
    app.setLoginItemSettings({
      openAtLogin: true,
      args: ['--hidden'],
    });
    saveClientPrefs({ autoStartInitialized: true });
  }

  try {
    ippRelay = await startIppRelay({
      preferredPort: 54322,
      onDocument: handleRelayDocument,
    });
  } catch (err) {
    appendLog('ERROR', `startIppRelay failed: ${err?.stack || err}`);
    console.warn('[Client Desktop] Gagal memulai local IPP relay:', err.message);
  }
  setupIpc();

  clientUpdater = createClientUpdater({
    loadPrefs: loadClientPrefs,
    savePrefs: saveClientPrefs,
    isWindowVisible: () => Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()),
    onNotify: notifyDesktop,
    onStateChange: (updState) => {
      rebuildTrayMenu();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('update-state', updState);
      }
    },
    onBeforeQuitForUpdate: () => {
      isQuitting = true;
    },
    onBeforeInstall: async () => {
      isQuitting = true;
      if (ippRelay) {
        try {
          await Promise.race([
            ippRelay.stop(),
            new Promise((resolve) => setTimeout(resolve, 3000)),
          ]);
        } catch {}
      }
      if (activeBrowser && typeof activeBrowser.stop === 'function') {
        try {
          activeBrowser.stop();
        } catch {}
      }
      if (bonjour && typeof bonjour.destroy === 'function') {
        try {
          bonjour.destroy();
        } catch {}
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.destroy();
      }
    },
  });

  createTray();
  if (!process.argv.includes('--hidden')) {
    createWindow();
  }
  clientUpdater.startAutoCheck();

  const refreshAllTokens = async () => {
    const store = readStore();
    for (const h of store.hosts) {
      if (h.token) {
        await refreshHostTokenIfNeeded(h);
      }
    }
  };
  void refreshAllTokens();
  const refreshTimer = setInterval(() => void refreshAllTokens(), 12 * 60 * 60 * 1000);
  refreshTimer.unref();
});

app.on('before-quit', () => {
  isQuitting = true;
  clientUpdater?.stopAutoCheck();
  if (ippRelay) {
    void ippRelay.stop();
  }
  if (activeBrowser && typeof activeBrowser.stop === 'function') {
    try {
      activeBrowser.stop();
    } catch {
      // ignore
    }
  }
  if (bonjour && typeof bonjour.destroy === 'function') {
    try {
      bonjour.destroy();
    } catch {
      // ignore
    }
  }
});

app.on('window-all-closed', () => {
  // Keep running in tray
});
