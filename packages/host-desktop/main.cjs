const { app, Tray, Menu, shell, nativeImage, clipboard, Notification } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { createHostUpdater } = require('./updater.cjs');

let tray = null;
let serverMod = null;
let serverHandle = null;
let lastServerError = null;
let listenersAttached = false;
let hostUpdater = null;

const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
  process.exit(0);
}

app.setAppUserModelId('com.nextprintshare.host');

function getAssetsDir() {
  return app.isPackaged ? path.join(process.resourcesPath, 'assets') : path.join(__dirname, 'assets');
}

function getDataDir() {
  const dir = process.env.NEXTPRINTSHARE_DATA_DIR || app.getPath('userData');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function getPrefsPath() {
  return path.join(getDataDir(), 'desktop-prefs.json');
}

function loadPrefs() {
  try {
    const raw = fs.readFileSync(getPrefsPath(), 'utf-8');
    return { notificationsEnabled: true, autoUpdate: true, port: 54321, startupInitialized: false, ...JSON.parse(raw) };
  } catch {
    return { notificationsEnabled: true, autoUpdate: true, port: 54321, startupInitialized: false };
  }
}

function savePrefs(partial) {
  const next = { ...loadPrefs(), ...partial };
  try {
    fs.writeFileSync(getPrefsPath(), JSON.stringify(next, null, 2));
  } catch {}
  return next;
}

function showDesktopNotification(title, body) {
  const prefs = loadPrefs();
  if (!prefs.notificationsEnabled || !Notification.isSupported()) return;
  try {
    new Notification({ title, body, silent: false }).show();
  } catch {}
}

function getTrayIconPath(tunnelEnabled) {
  const assetsDir = getAssetsDir();
  const file = lastServerError ? 'tray-error.png' : tunnelEnabled ? 'tray-online.png' : 'tray-idle.png';
  const full = path.join(assetsDir, file);
  if (fs.existsSync(full)) return full;
  return path.join(assetsDir, 'icon.png');
}

function getLocalUrl() {
  if (!serverHandle) return 'http://localhost:54321';
  const ip = serverHandle.localIps?.[0] || 'localhost';
  return `http://${ip}:${serverHandle.port}`;
}

function rebuildTrayMenu() {
  if (!tray) return;

  const prefs = loadPrefs();
  const tunnelStatus = serverMod ? serverMod.TunnelManager.getStatus() : { enabled: false, provider: 'none' };
  const port = serverHandle ? serverHandle.port : prefs.port || 54321;
  const localUrl = getLocalUrl();

  try {
    const iconPath = getTrayIconPath(tunnelStatus.enabled);
    if (fs.existsSync(iconPath)) {
      tray.setImage(nativeImage.createFromPath(iconPath));
    }
  } catch {}

  const appVersion = app.getVersion();
  const updateState = hostUpdater ? hostUpdater.getState() : { status: 'idle', autoUpdate: prefs.autoUpdate !== false };
  const statusLabel = lastServerError
    ? `Status: Error (${lastServerError})`
    : serverHandle
    ? `NextPrintShare Host v${appVersion} (Aktif - Port ${port})`
    : `NextPrintShare Host v${appVersion} (Memulai...)`;

  const template = [
    { label: statusLabel, enabled: false },
    { label: `Lokal WiFi: ${localUrl}`, enabled: false }
  ];

  if (updateState.status === 'downloaded') {
    template.push({
      label: `Pasang Pembaruan v${updateState.latestVersion || ''} & Restart Sekarang`,
      click: () => hostUpdater?.installNow()
    });
  } else if (updateState.status === 'downloading') {
    template.push({
      label: `Mengunduh Pembaruan v${updateState.latestVersion || ''} (${updateState.progress || 0}%)...`,
      enabled: false
    });
  }

  if (tunnelStatus.enabled) {
    template.push({
      label: tunnelStatus.publicUrl ? `Online: ${tunnelStatus.publicUrl}` : 'Online: Menghubungkan tunnel...',
      enabled: false
    });
  }

  if (tunnelStatus.bridgePermanentUrl) {
    template.push({
      label: `Bridge: ${tunnelStatus.bridgePermanentUrl} (${tunnelStatus.bridgeSynced ? 'Tersinkron' : 'Menunggu'})`,
      enabled: false
    });
  }

  template.push(
    { type: 'separator' },
    {
      label: 'Buka Web Portal (Browser)',
      click: () => shell.openExternal(`http://localhost:${port}`)
    },
    {
      label: 'Salin Link Lokal',
      click: () => {
        clipboard.writeText(localUrl);
        showDesktopNotification('Link Disalin', `Alamat lokal ${localUrl} disalin ke clipboard.`);
      }
    },
    {
      label: 'Salin Link Online',
      enabled: Boolean(tunnelStatus.publicUrl),
      click: () => {
        if (tunnelStatus.publicUrl) {
          clipboard.writeText(tunnelStatus.publicUrl);
          showDesktopNotification('Link Online Disalin', tunnelStatus.publicUrl);
        }
      }
    },
    {
      label: 'Salin Link Permanen Bridge',
      enabled: Boolean(tunnelStatus.bridgePermanentUrl),
      click: () => {
        if (tunnelStatus.bridgePermanentUrl) {
          clipboard.writeText(tunnelStatus.bridgePermanentUrl);
          showDesktopNotification('Link Permanen Bridge Disalin', tunnelStatus.bridgePermanentUrl);
        }
      }
    },
    {
      label: tunnelStatus.enabled ? 'Matikan Akses Online' : 'Nyalakan Akses Online',
      enabled: Boolean(serverMod && serverHandle),
      click: async () => {
        if (!serverMod || !serverHandle) return;
        if (tunnelStatus.enabled) {
          serverMod.TunnelManager.stopTunnel();
        } else {
          const settings = serverMod.getHostSettings();
          await serverMod.TunnelManager.startFromConfig(settings.tunnel, serverHandle.port);
        }
        rebuildTrayMenu();
      }
    },
    { type: 'separator' },
    {
      label: 'Notifikasi Desktop',
      type: 'checkbox',
      checked: prefs.notificationsEnabled,
      click: item => savePrefs({ notificationsEnabled: item.checked })
    },
    {
      label: 'Jalankan Otomatis saat Windows Startup',
      type: 'checkbox',
      checked: app.getLoginItemSettings().openAtLogin,
      click: item => {
        app.setLoginItemSettings({
          openAtLogin: item.checked,
          args: ['--hidden']
        });
      }
    },
    {
      label: 'Buka Folder Data & Database',
      click: () => shell.openPath(getDataDir())
    },
    {
      label: 'Pembaruan Otomatis (Auto-Update)',
      type: 'checkbox',
      checked: updateState.autoUpdate !== false,
      click: item => hostUpdater?.setAutoUpdate(item.checked)
    },
    {
      label: 'Cek Pembaruan Aplikasi',
      click: () => hostUpdater?.checkForUpdates({ manual: true })
    },
    {
      label: 'Restart Server',
      click: async () => {
        await stopEmbeddedServer();
        await startEmbeddedServer();
      }
    },
    { type: 'separator' },
    {
      label: 'Keluar Sepenuhnya',
      click: async () => {
        await stopEmbeddedServer();
        app.quit();
      }
    }
  );

  tray.setToolTip(
    tunnelStatus.enabled
      ? `NextPrintShare Host - Online (${tunnelStatus.publicUrl || 'menghubungkan'})`
      : `NextPrintShare Host - Aktif (${localUrl})`
  );
  tray.setContextMenu(Menu.buildFromTemplate(template));
}

function attachEventNotifications() {
  if (!serverMod || listenersAttached) return;
  listenersAttached = true;

  serverMod.eventBus.on('job:created', job => {
    showDesktopNotification('Job Cetak Baru', `Memproses: ${job?.file_name || 'Dokumen'}`);
  });

  serverMod.eventBus.on('job:updated', job => {
    if (job?.status === 'failed') {
      showDesktopNotification('Gagal Mencetak', `${job?.file_name || 'Dokumen'}: ${job?.error_message || 'Error printer'}`);
    }
  });

  serverMod.eventBus.on('approval:needed', job => {
    showDesktopNotification('Persetujuan Tamu Diperlukan', `Dokumen '${job?.file_name || ''}' menunggu persetujuan Admin.`);
  });

  serverMod.eventBus.on('tunnel:updated', () => {
    rebuildTrayMenu();
  });
}

async function startEmbeddedServer() {
  lastServerError = null;
  const prefs = loadPrefs();
  const basePort = Number(process.env.PORT) || prefs.port || 54321;
  const dataDir = getDataDir();
  const webDistDir = app.isPackaged
    ? path.join(process.resourcesPath, 'web', 'dist')
    : path.resolve(__dirname, '../web/dist');
  const binName = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
  const cloudflaredPath = app.isPackaged
    ? path.join(process.resourcesPath, 'server', 'bin', binName)
    : path.resolve(__dirname, '../server/bin', binName);

  try {
    if (app.isPackaged) {
      const Module = require('node:module');
      const origResolve = Module._resolveFilename;
      const bundledCommonEntry = path.join(__dirname, 'bundled', 'common', 'dist', 'index.js');
      Module._resolveFilename = function (request, parent, isMain, options) {
        if (request === '@nextprintshare/common') {
          return bundledCommonEntry;
        }
        return origResolve.call(this, request, parent, isMain, options);
      };
      serverMod = require(path.join(__dirname, 'bundled', 'server', 'dist', 'bootstrap.js'));
    } else {
      serverMod = require('@nextprintshare/server/dist/bootstrap.js');
    }
    attachEventNotifications();

    let attemptPort = basePort;
    for (let i = 0; i < 6; i++) {
      try {
        serverHandle = await serverMod.startNextPrintShareServer({
          port: attemptPort,
          host: process.env.HOST || '0.0.0.0',
          dataDir,
          webDistDir,
          cloudflaredPath,
          updaterController: hostUpdater ? hostUpdater.getController() : undefined
        });
        break;
      } catch (err) {
        if (err && err.code === 'EADDRINUSE' && !process.env.PORT && i < 5) {
          attemptPort++;
          continue;
        }
        throw err;
      }
    }
  } catch (err) {
    lastServerError = err?.message || String(err);
    console.error('[Host Desktop] Gagal menjalankan server in-process:', err);
    try {
      fs.writeFileSync(path.join(dataDir, 'last-error.log'), `${new Date().toISOString()} ${err?.stack || err}\n`);
    } catch {}
  }

  rebuildTrayMenu();
}

async function stopEmbeddedServer() {
  if (serverHandle) {
    try {
      await serverHandle.stop();
    } catch {}
    serverHandle = null;
  }
}

function createTray() {
  const iconPath = getTrayIconPath(false);
  const icon = fs.existsSync(iconPath)
    ? nativeImage.createFromPath(iconPath)
    : nativeImage.createEmpty();

  tray = new Tray(icon);
  tray.on('double-click', () => {
    const port = serverHandle ? serverHandle.port : 54321;
    shell.openExternal(`http://localhost:${port}`);
  });
  rebuildTrayMenu();
}

if (process.platform === 'darwin') {
  app.dock?.hide();
}

app.whenReady().then(async () => {
  const prefs = loadPrefs();
  if (!prefs.startupInitialized && process.env.NEXTPRINTSHARE_NO_STARTUP !== '1') {
    app.setLoginItemSettings({
      openAtLogin: true,
      args: ['--hidden']
    });
    savePrefs({ startupInitialized: true });
  }

  hostUpdater = createHostUpdater({
    loadPrefs,
    savePrefs,
    onStateChange: () => rebuildTrayMenu(),
    onNotify: showDesktopNotification,
    onBeforeInstall: async () => {
      await stopEmbeddedServer();
    },
    getActiveJobCount: () => {
      if (serverMod && typeof serverMod.getActiveJobCount === 'function') {
        return serverMod.getActiveJobCount();
      }
      return 0;
    }
  });

  createTray();
  await startEmbeddedServer();
  hostUpdater.startAutoCheck();
});

app.on('window-all-closed', e => {
  e.preventDefault();
});

app.on('before-quit', async () => {
  hostUpdater?.stopAutoCheck();
  await stopEmbeddedServer();
});
