const { app, dialog, shell } = require('electron');

const DEFAULT_FEED_URL = 'https://github.com/AkmalHidayat/NextPrintShare/releases/latest/download/';
const RELEASES_PAGE_URL = 'https://github.com/AkmalHidayat/NextPrintShare/releases';
const CHECK_INTERVAL_MS = 2 * 60 * 60 * 1000;
const STARTUP_DELAY_MS = 15 * 1000;
const RETRY_IDLE_MS = 30 * 1000;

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

function createHostUpdater(options = {}) {
  const {
    loadPrefs = () => ({}),
    savePrefs = () => ({}),
    onStateChange = () => {},
    onNotify = () => {},
    onBeforeInstall = async () => {},
    getActiveJobCount = () => 0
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
  let idleInstallTimer = null;
  let configured = false;
  let lastProgressEmitAt = 0;
  let lastEmittedProgress = -1;

  const emitState = () => {
    try {
      onStateChange({ ...state });
    } catch {}
  };

  const clearIdleInstallTimer = () => {
    if (idleInstallTimer) {
      clearTimeout(idleInstallTimer);
      idleInstallTimer = null;
    }
  };

  async function installNow() {
    if (isInstalling || !state.supported || !autoUpdater || state.status !== 'downloaded') return false;
    isInstalling = true;
    clearIdleInstallTimer();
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

  function scheduleSafeAutoInstall(delayMs = 15000) {
    clearIdleInstallTimer();
    if (!state.autoUpdate || state.status !== 'downloaded' || isInstalling) return;

    idleInstallTimer = setTimeout(() => {
      if (!state.autoUpdate || state.status !== 'downloaded' || isInstalling) return;
      let activeJobs = 0;
      try {
        activeJobs = Number(getActiveJobCount()) || 0;
      } catch {
        activeJobs = 0;
      }

      if (activeJobs > 0) {
        scheduleSafeAutoInstall(RETRY_IDLE_MS);
        return;
      }

      void installNow();
    }, delayMs);
    if (typeof idleInstallTimer.unref === 'function') {
      idleInstallTimer.unref();
    }
  }

  function configureUpdater() {
    if (configured || !autoUpdater) return;
    configured = true;

    const prefs = loadPrefs();
    const feedUrl = normalizeFeedUrl(prefs.updateFeedUrl);
    autoUpdater.channel = 'host';
    autoUpdater.autoDownload = state.autoUpdate;
    autoUpdater.autoInstallOnAppQuit = state.autoUpdate;
    autoUpdater.allowPrerelease = false;
    autoUpdater.setFeedURL({
      provider: 'generic',
      url: feedUrl,
      channel: 'host'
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
        'Pembaruan Host Tersedia',
        autoUpdater.autoDownload
          ? `Versi baru v${info?.version || ''} ditemukan dan sedang diunduh di latar belakang.`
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

      if (wasManual) {
        void dialog.showMessageBox({
          type: 'info',
          title: 'Pembaruan NextPrintShare Host',
          message: `Aplikasi Anda sudah versi terbaru (v${app.getVersion()}).`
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
      onNotify(
        `Pembaruan Host v${state.latestVersion || ''} Siap`,
        state.autoUpdate
          ? 'Akan dipasang otomatis saat antrean cetak kosong.'
          : 'Klik menu tray atau Web Admin untuk memasang dan restart.'
      );
      emitState();

      if (state.autoUpdate) {
        scheduleSafeAutoInstall(15000);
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
        ? 'Belum ada file rilis (host.yml) di GitHub Releases atau koneksi bermasalah.'
        : msg;
      emitState();

      if (wasManual) {
        void dialog
          .showMessageBox({
            type: 'warning',
            buttons: ['Buka GitHub Releases', 'Tutup'],
            title: 'Gagal Memeriksa Pembaruan',
            message: 'Tidak dapat memeriksa pembaruan otomatis saat ini.',
            detail: state.error
          })
          .then(choice => {
            if (choice.response === 0) {
              void shell.openExternal(RELEASES_PAGE_URL);
            }
          });
      }
    });
  }

  async function checkForUpdates({ manual = false } = {}) {
    if (!state.supported || !autoUpdater) {
      if (manual) {
        const choice = await dialog.showMessageBox({
          type: 'info',
          buttons: ['Buka GitHub Releases', 'Tutup'],
          title: 'Pembaruan NextPrintShare Host',
          message: `NextPrintShare Host v${app.getVersion()} (Mode Pengembangan)`,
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
      if (state.status === 'downloaded') {
        scheduleSafeAutoInstall(15000);
      }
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
    clearIdleInstallTimer();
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

  function getController() {
    return {
      getState,
      checkNow: () => checkForUpdates({ manual: false }),
      setAutoUpdate,
      installNow
    };
  }

  return {
    getState,
    getController,
    checkForUpdates,
    setAutoUpdate,
    installNow,
    startAutoCheck,
    stopAutoCheck
  };
}

module.exports = {
  createHostUpdater,
  DEFAULT_FEED_URL,
  RELEASES_PAGE_URL
};
