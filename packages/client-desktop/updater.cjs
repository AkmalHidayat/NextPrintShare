const { app, dialog, shell } = require('electron');

const DEFAULT_FEED_URL = 'https://github.com/AkmalHidayat/NextPrintShare/releases/latest/download/';
const RELEASES_PAGE_URL = 'https://github.com/AkmalHidayat/NextPrintShare/releases';
const CHECK_INTERVAL_MS = 2 * 60 * 60 * 1000;
const STARTUP_DELAY_MS = 15 * 1000;

function normalizeFeedUrl(rawUrl) {
  const base = String(rawUrl || DEFAULT_FEED_URL).trim() || DEFAULT_FEED_URL;
  return base.endsWith('/') ? base : `${base}/`;
}

function loadElectronUpdater() {
  try {
    return require('electron-updater').autoUpdater;
  } catch {
    return null;
  }
}

function createClientUpdater(options = {}) {
  const {
    loadPrefs = () => ({}),
    savePrefs = () => ({}),
    onStateChange = () => {},
    onNotify = () => {},
    onBeforeInstall = async () => {},
    isWindowVisible = () => false,
    onBeforeQuitForUpdate = () => {}
  } = options;

  const autoUpdater = loadElectronUpdater();
  const initialPrefs = loadPrefs();
  const state = {
    supported: Boolean(app.isPackaged && autoUpdater),
    status: 'idle',
    currentVersion: app.getVersion(),
    latestVersion: null,
    progress: 0,
    autoUpdate: initialPrefs.autoUpdate !== false,
    lastCheckedAt: null,
    error: null,
    releaseUrl: RELEASES_PAGE_URL
  };

  let isManualCheck = false;
  let isChecking = false;
  let isInstalling = false;
  let autoCheckTimer = null;
  let startupTimer = null;
  let silentInstallTimer = null;
  let configured = false;
  let lastProgressEmitAt = 0;
  let lastEmittedProgress = -1;

  const emitState = () => {
    try {
      onStateChange({ ...state });
    } catch {}
  };

  const clearSilentInstallTimer = () => {
    if (silentInstallTimer) {
      clearTimeout(silentInstallTimer);
      silentInstallTimer = null;
    }
  };

  async function installNow() {
    if (isInstalling || !state.supported || !autoUpdater || state.status !== 'downloaded') return false;
    isInstalling = true;
    clearSilentInstallTimer();
    try {
      await Promise.race([
        onBeforeInstall(),
        new Promise(resolve => setTimeout(resolve, 4000))
      ]);
    } catch {}
    setImmediate(() => {
      try {
        autoUpdater.quitAndInstall(true, true);
      } catch (err) {
        isInstalling = false;
        state.status = 'error';
        state.error = err?.message || 'Gagal memasang pembaruan.';
        emitState();
      }
    });
    return true;
  }

  function configureUpdater() {
    if (configured || !autoUpdater) return;
    configured = true;

    const prefs = loadPrefs();
    const feedUrl = normalizeFeedUrl(prefs.updateFeedUrl);
    autoUpdater.channel = 'client';
    autoUpdater.autoDownload = state.autoUpdate;
    autoUpdater.autoInstallOnAppQuit = state.autoUpdate;
    autoUpdater.allowPrerelease = false;
    autoUpdater.setFeedURL({
      provider: 'generic',
      url: feedUrl,
      channel: 'client'
    });

    autoUpdater.on('before-quit-for-update', () => {
      try {
        onBeforeQuitForUpdate();
      } catch {}
    });

    autoUpdater.on('checking-for-update', () => {
      state.status = 'checking';
      state.error = null;
      emitState();
    });

    autoUpdater.on('update-available', info => {
      state.status = 'available';
      state.latestVersion = info?.version || null;
      state.progress = 0;
      lastEmittedProgress = -1;
      lastProgressEmitAt = 0;
      state.error = null;
      onNotify(
        'Pembaruan Client Tersedia',
        autoUpdater.autoDownload
          ? `Versi baru v${info?.version || ''} ditemukan dan sedang diunduh.`
          : `Versi baru v${info?.version || ''} tersedia di GitHub Releases.`
      );
      emitState();
    });

    autoUpdater.on('download-progress', progressObj => {
      const pct = Math.max(0, Math.min(100, Math.round(progressObj?.percent || 0)));
      const now = Date.now();
      state.status = 'downloading';
      state.progress = pct;
      if (pct !== lastEmittedProgress && (pct === 100 || now - lastProgressEmitAt >= 750)) {
        lastEmittedProgress = pct;
        lastProgressEmitAt = now;
        emitState();
      }
    });

    autoUpdater.on('update-not-available', info => {
      const wasManual = isManualCheck;
      isManualCheck = false;
      state.status = 'up-to-date';
      state.latestVersion = info?.version || app.getVersion();
      state.progress = 0;
      state.lastCheckedAt = new Date().toISOString();
      state.error = null;
      emitState();

      if (wasManual && !isWindowVisible()) {
        void dialog.showMessageBox({
          type: 'info',
          title: 'Pembaruan NextPrintShare Client',
          message: `Aplikasi Client Anda sudah versi terbaru (v${app.getVersion()}).`
        });
      }
    });

    autoUpdater.on('update-downloaded', info => {
      isManualCheck = false;
      state.status = 'downloaded';
      state.latestVersion = info?.version || state.latestVersion;
      state.progress = 100;
      state.lastCheckedAt = new Date().toISOString();
      state.error = null;
      emitState();

      if (state.autoUpdate && !isWindowVisible()) {
        onNotify(
          `Memperbarui Client ke v${state.latestVersion || ''}`,
          'Pembaruan akan dipasang otomatis di latar belakang.'
        );
        clearSilentInstallTimer();
        silentInstallTimer = setTimeout(() => {
          if (state.autoUpdate && state.status === 'downloaded' && !isWindowVisible()) {
            void installNow();
          }
        }, 10000);
        if (typeof silentInstallTimer.unref === 'function') {
          silentInstallTimer.unref();
        }
      } else {
        onNotify(
          `Pembaruan Client v${state.latestVersion || ''} Siap`,
          'Klik Pasang & Restart pada aplikasi Client untuk memperbarui.'
        );
      }
    });

    autoUpdater.on('error', err => {
      const wasManual = isManualCheck;
      isManualCheck = false;
      const msg = err?.message || String(err || 'Gagal memeriksa pembaruan.');
      const isMissingRelease = /\b404\b|not found|ERR_HTTP_RESPONSE_CODE_FAILURE/i.test(msg);

      if (!wasManual && isMissingRelease) {
        state.status = 'idle';
        state.error = null;
        emitState();
        return;
      }

      state.status = 'error';
      state.error = isMissingRelease
        ? 'Belum ada file rilis (client.yml) di GitHub Releases atau koneksi bermasalah.'
        : msg;
      emitState();
    });
  }

  async function checkForUpdates({ manual = false } = {}) {
    if (!state.supported || !autoUpdater) {
      if (manual && !isWindowVisible()) {
        const choice = await dialog.showMessageBox({
          type: 'info',
          buttons: ['Buka GitHub Releases', 'Tutup'],
          title: 'Pembaruan NextPrintShare Client',
          message: `NextPrintShare Client v${app.getVersion()} (Mode Pengembangan)`,
          detail:
            'Pembaruan otomatis berjalan penuh pada versi installer (.exe) yang terpasang dari GitHub Releases.'
        });
        if (choice.response === 0) {
          void shell.openExternal(RELEASES_PAGE_URL);
        }
      }
      return { ...state };
    }

    configureUpdater();
    if (isChecking) {
      return { ...state };
    }
    isChecking = true;
    isManualCheck = Boolean(manual);
    autoUpdater.autoDownload = manual ? true : state.autoUpdate;
    try {
      await autoUpdater.checkForUpdates();
    } catch (err) {
      if (manual && state.status !== 'error') {
        state.status = 'error';
        state.error = err?.message || 'Gagal memeriksa pembaruan.';
        emitState();
      }
    } finally {
      isChecking = false;
      autoUpdater.autoDownload = state.autoUpdate;
    }
    return { ...state };
  }

  function setAutoUpdate(enabled) {
    state.autoUpdate = Boolean(enabled);
    savePrefs({ autoUpdate: state.autoUpdate });
    if (autoUpdater && configured) {
      autoUpdater.autoDownload = state.autoUpdate;
      autoUpdater.autoInstallOnAppQuit = state.autoUpdate;
    }
    emitState();
    if (state.autoUpdate) {
      startAutoCheck();
    } else {
      stopAutoCheck();
    }
    return { ...state };
  }

  function startAutoCheck() {
    if (!state.supported || !state.autoUpdate || process.env.NEXTPRINTSHARE_NO_AUTOUPDATE === '1') return;
    configureUpdater();
    if (startupTimer) clearTimeout(startupTimer);
    if (autoCheckTimer) clearInterval(autoCheckTimer);

    startupTimer = setTimeout(() => {
      void checkForUpdates({ manual: false });
    }, STARTUP_DELAY_MS);
    if (typeof startupTimer.unref === 'function') startupTimer.unref();

    autoCheckTimer = setInterval(() => {
      void checkForUpdates({ manual: false });
    }, CHECK_INTERVAL_MS);
    if (typeof autoCheckTimer.unref === 'function') autoCheckTimer.unref();
  }

  function stopAutoCheck() {
    clearSilentInstallTimer();
    if (startupTimer) {
      clearTimeout(startupTimer);
      startupTimer = null;
    }
    if (autoCheckTimer) {
      clearInterval(autoCheckTimer);
      autoCheckTimer = null;
    }
  }

  function getState() {
    return { ...state };
  }

  return {
    getState,
    checkForUpdates,
    setAutoUpdate,
    installNow,
    startAutoCheck,
    stopAutoCheck
  };
}

module.exports = {
  createClientUpdater,
  DEFAULT_FEED_URL,
  RELEASES_PAGE_URL
};
