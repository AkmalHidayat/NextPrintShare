import { startNextPrintShareServer } from './bootstrap.js';

async function main() {
  console.log('--- Inisialisasi NextPrintShare Server v2.0 ---');
  try {
    const handle = await startNextPrintShareServer();
    console.log(`Server NextPrintShare v2.0 aktif di: http://${handle.host}:${handle.port}`);
    console.log(`Web Portal & API siap di: http://localhost:${handle.port}`);

    const shutdown = async () => {
      await handle.stop();
      process.exit(0);
    };

    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  } catch (err) {
    console.error('Gagal menjalankan server:', err);
    process.exit(1);
  }
}

main();
