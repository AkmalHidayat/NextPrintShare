# NextPrintShare Wasmer Bridge (Opsi B: Frontend Permanen + Discovery Database)

Paket ini mengubah app **Wasmer Edge** menjadi pintu masuk permanen untuk **NextPrintShare**:
- Menyajikan antarmuka Web App React (`static_web/`) di URL permanen `https://nama-app-anda.wasmer.app`.
- Menyimpan URL `*.trycloudflare.com` terbaru dari PC Host ke database (MySQL / Wasmer DB atau SQLite fallback).
- Ketika user membuka browser atau **Client Desktop**, frontend otomatis menanyakan URL tunnel aktif ke `/api/bridge/resolve`, lalu seluruh upload cetak, scan, dan SSE live update langsung menuju PC Host (menghemat kuota CPU Wasmer).

---

## Langkah Deploy ke Wasmer Edge

1. **Pasang Wasmer CLI dan login**:
   ```powershell
   iwr https://win.wasmer.io -useb | iex
   wasmer login <WASMER_TOKEN>
   ```
2. **Sesuaikan `wasmer.toml` dan buat `app.yaml`**:
   - Ubah `name = "your-username/nextprintshare-bridge"` di `wasmer.toml` menjadi username Wasmer Anda.
   - Salin `app.yaml.example` menjadi `app.yaml`, lalu isi:
     - `owner`: username Wasmer Anda
     - `BRIDGE_SECRET`: string acak panjang (misalnya 32+ karakter)
     - `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`: kredensial database Wasmer / cloud MySQL Anda (opsional; jika kosong akan memakai SQLite lokal).
3. **Bangun Web App, salin dependensi Python ke `vendor/`, dan deploy**:
   ```powershell
   .\deploy.ps1 -UpdateVendor
   ```
   *(Catatan: `vendor/` dipakai khusus agar tidak bentrok dengan direktori `/lib` milik sistem WASI).*
4. **Hubungkan dari PC Host NextPrintShare**:
   - Buka Web Portal Host lokal (`http://localhost:54321`) -> **Admin -> Jaringan & Akses Online**.
   - Pilih **Cloudflare Quick Tunnel**.
   - Isi bagian **Jembatan Link Permanen (Wasmer Bridge - Opsional)**:
     - **URL Wasmer Bridge**: `https://nama-app-anda.wasmer.app`
     - **Bridge Secret**: sama dengan `BRIDGE_SECRET` di `app.yaml`
     - **Host ID**: `default` (atau ID unik jika memiliki lebih dari 1 PC Host)
   - Klik **Simpan Konfigurasi Tunnel**, aktifkan opsi auto-start tunnel jika diinginkan, lalu klik **Nyalakan Sekarang**.

Setiap kali PC Host menyala atau Cloudflare memutar link acak baru, Host otomatis memperbarui URL di Wasmer Bridge dan pengguna tetap cukup membuka satu URL permanen.
