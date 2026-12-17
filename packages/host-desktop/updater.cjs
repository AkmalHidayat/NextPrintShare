const { dialog, shell } = require('electron');
const https = require('node:https');

/**
 * Optional lightweight update checker.
 * Only queries a remote manifest when an updateFeedUrl is explicitly configured in desktop-prefs.json.
 */
async function checkForUpdatesManual(prefs = {}) {
  const feedUrl = prefs.updateFeedUrl;
  if (!feedUrl) {
    await dialog.showMessageBox({
      type: 'info',
      title: 'Pembaruan NextPrintShare',
      message: 'NextPrintShare Host v2.0.0 sudah terpasang.',
      detail:
        'Pemeriksaan pembaruan otomatis siap digunakan bila URL rilis (GitHub Releases / server internal) dikonfigurasi di desktop-prefs.json.'
    });
    return;
  }

  try {
    const latest = await new Promise((resolve, reject) => {
      https
        .get(feedUrl, { headers: { 'User-Agent': 'NextPrintShare-Host/2.0.0' } }, res => {
          let raw = '';
          res.on('data', c => (raw += c));
          res.on('end', () => {
            try {
              resolve(JSON.parse(raw));
            } catch (err) {
              reject(err);
            }
          });
        })
        .on('error', reject);
    });

    const remoteTag = String(latest.tag_name || latest.version || '').replace(/^v/, '');
    if (remoteTag && remoteTag !== '2.0.0') {
      const choice = await dialog.showMessageBox({
        type: 'question',
        buttons: ['Buka Halaman Rilis', 'Nanti'],
        title: 'Pembaruan Tersedia',
        message: `Versi baru v${remoteTag} tersedia.`,
        detail: 'Klik Buka Halaman Rilis untuk mengunduh installer terbaru.'
      });
      if (choice.response === 0 && latest.html_url) {
        shell.openExternal(latest.html_url);
      }
    } else {
      await dialog.showMessageBox({
        type: 'info',
        title: 'Pembaruan NextPrintShare',
        message: 'Aplikasi Anda sudah versi terbaru (v2.0.0).'
      });
    }
  } catch (err) {
    await dialog.showMessageBox({
      type: 'warning',
      title: 'Gagal Memeriksa Pembaruan',
      message: 'Tidak dapat menghubungi server pembaruan saat ini.',
      detail: err.message
    });
  }
}

module.exports = { checkForUpdatesManual };
