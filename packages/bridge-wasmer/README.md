# NextPrintShare Wasmer Bridge (Opsi B: Frontend Permanen + Discovery Database)

Paket ini mengubah app **Wasmer Edge** menjadi pintu masuk permanen untuk **NextPrintShare**:
- Menyajikan antarmuka Web App React (`static_web/`) di URL permanen `https://nama-app-anda.wasmer.app`.
- Menyimpan URL `*.trycloudflare.com` (atau domain kustom jika diizinkan) terbaru dari PC Host ke database (MySQL / Wasmer DB atau SQLite fallback).
- Ketika user membuka browser atau **Client Desktop**, frontend otomatis menanyakan URL tunnel aktif ke `/api/bridge/resolve`, lalu seluruh upload cetak, scan, dan SSE live update langsung menuju PC Host (menghemat kuota CPU Wasmer).

---

## Variabel Lingkungan Penting

| Variabel | Default | Keterangan |
| :--- | :--- | :--- |
| `BRIDGE_SECRET` | *(wajib)* | Kunci rahasia bersama antara PC Host dan Wasmer Bridge (`X-Bridge-Secret`). |
| `HOST_STALE_SECONDS` | `150` | Batas detik sebelum host dianggap offline jika tidak mengirim heartbeat (`300` di `app.yaml.example`). |
| `ALLOW_CUSTOM_TUNNEL_DOMAINS` | `0` | Set ke `1` jika PC Host menggunakan **Cloudflare Named Tunnel** atau **Tailscale Funnel** (selain `*.trycloudflare.com`). |
| `RESOLVE_CACHE_TTL_SECONDS` | `5` | Lama cache in-memory untuk `/api/bridge/resolve` guna mengurangi beban query MySQL (otomatis dibersihkan saat `/register` atau `/offline`). |
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `DB_SSL` | *(kosong)* | Kredensial MySQL/Wasmer DB. Jika `DB_HOST` kosong, otomatis memakai SQLite lokal (`BRIDGE_SQLITE_PATH`). |

---

## Langkah Deploy ke Wasmer Edge

1. **Pasang Wasmer CLI dan login**:
   ```powershell
   iwr https://win.wasmer.io -useb | iex
   wasmer login <WASMER_TOKEN>
   ```
2. **Sesuaikan `wasmer.toml` dan buat `app.yaml`**:
   - Ubah `name = "your-username/nextprintshare-bridge"` di `wasmer.toml` menjadi username Wasmer Anda.
   - Salin `app.yaml.example` menjadi `app.yaml`, lalu isi `owner`, `BRIDGE_SECRET` (string acak 32+ karakter), dan kredensial `DB_*` jika menggunakan MySQL.
   - Untuk keamanan maksimal di produksi, gunakan **Wasmer App Secrets** (`wasmer app secret create`) agar rahasia tidak tersimpan di file lokal, dan pastikan `.wasmerignore` tetap mengecualikan `app.yaml` dari paket `.webc`.
3. **Bangun Web App, salin dependensi Python ke `vendor/`, dan deploy**:
   ```powershell
   .\deploy.ps1 -UpdateVendor
   ```
   *(Catatan: `vendor/` dipakai khusus agar tidak bentrok dengan direktori `/lib` milik sistem WASI).*
4. **Hubungkan dari PC Host NextPrintShare**:
   - Buka Web Portal Host lokal (`http://localhost:54321`) -> **Admin -> Jaringan & Akses Online**.
   - Pilih **Cloudflare Quick Tunnel** (atau Named Tunnel / Tailscale dengan `ALLOW_CUSTOM_TUNNEL_DOMAINS: '1'` di Bridge).
   - Isi bagian **Jembatan Link Permanen (Wasmer Bridge - Opsional)**:
     - **URL Wasmer Bridge**: `https://nama-app-anda.wasmer.app`
     - **Bridge Secret**: sama dengan `BRIDGE_SECRET` di Wasmer
     - **Host ID**: `default` (atau ID unik berisi huruf, angka, `-`, `_`)
   - Klik **Simpan Konfigurasi Tunnel**, aktifkan opsi auto-start tunnel jika diinginkan, lalu klik **Nyalakan Sekarang**.

Setiap kali PC Host menyala atau Cloudflare memutar link acak baru, Host otomatis memperbarui URL di Wasmer Bridge dan pengguna tetap cukup membuka satu URL permanen.
