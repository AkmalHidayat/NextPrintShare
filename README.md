# NextPrintShare v2.1

NextPrintShare adalah perangkat lunak sumber terbuka (*open-source*) lintas platform (Windows, macOS, Linux) yang mengubah satu PC host menjadi **Server Cetak dan Pemindaian (Scan)** terpadu untuk jaringan lokal (WiFi) dan internet publik tanpa perlu *port forwarding* manual.

---

## Fitur Utama v2.1

1. **Host Server Terintegrasi (In-Process Electron & Fastify)**:
   - Backend berbasis **Fastify (Node.js)** + **TypeScript** yang berjalan langsung di dalam proses desktop host (tanpa *sub-process* terpisah yang rentan yatim).
   - **Hybrid SQLite Adapter**: Menggunakan `node:sqlite` bawaan pada Node 22/24 serta fallback otomatis ke `node-sqlite3-wasm` agar berjalan mulus di dalam Electron `.exe`.
   - Ikon tray dinamis (*idle*, *online*, *error*), kontrol toggle tunnel & notifikasi desktop langsung dari menu tray, *auto-start* saat OS menyala, *auto-update* via GitHub Releases, dan fallback port otomatis.
2. **Lapisan Abstraksi Hardware (HAL)**:
   - **Printer**: Mendeteksi printer fisik di Windows (WinSpool/`pdf-to-printer`) dan macOS/Linux (CUPS), lengkap dengan ID deterministik berbasis hash untuk menghindari duplikasi nama.
   - **Scanner**: Mendeteksi scanner fisik di Windows (WIA) dan Linux/macOS (SANE), lengkap dengan fallback simulasi serta fitur **Fotokopi Digital** (scan lalu langsung cetak).
   - **Konverter Dokumen**: Mendukung konversi otomatis Gambar, PDF, TXT, serta DOCX menjadi PDF (via LibreOffice atau fallback COM MS Word di Windows).
3. **Antarmuka Web v2.1 (Clean Utility Modern)**:
   - Responsif untuk desktop maupun ponsel (*PWA-ready*, navigasi bawah di layar mobile).
   - Tema Terang/Gelap (*Light/Dark Mode*) dan multi-bahasa (Bahasa Indonesia & Inggris).
   - Multi-file upload, *Print Preview* langsung, *Print Presets*, antrean cetak *real-time* via **Server-Sent Events (SSE)**, serta generator Kode QR *offline*.
4. **Klien Desktop v2.1**:
   - Arsitektur Electron aman (`contextIsolation: true` + `preload.cjs`).
   - Penemuan host otomatis via **mDNS / Bonjour** dan daftar host tersimpan.
   - Pairing cepat via **PIN 6-digit** maupun login username/sandi.
   - **Quick Drop**: Cetak dokumen langsung dari aplikasi client via WiFi maupun link online, pemasangan **Printer Virtual IPP** satu klik, serta *auto-update* via GitHub Releases.
5. **Keamanan, Kontrol Akses & Manajemen Kuota**:
   - Role `admin`, `user`, dan `guest` dengan persetujuan job tamu (*Guest Approval*), **Secure Print PIN** sebelum cetak dieksekusi, jadwal jam akses, dan pembatasan kuota halaman harian/bulanan.
   - Audit log aktivitas, statistik penggunaan beserta ekspor CSV, *rate limiting*, serta isolasi subnet LAN untuk endpoint IPP dan eSCL.
6. **Akses Online Gratis Tanpa Port Forwarding**:
   - Arsitektur siap untuk **Cloudflare Quick Tunnel**, **Cloudflare Named Tunnel** (link permanen), dan **Tailscale Funnel** dengan auto-reconnect eksponensial, tanpa membundel token apa pun di repositori.
   - Mendukung **Wasmer Bridge (Opsi B)**: Website frontend permanen di Wasmer Edge (`packages/bridge-wasmer`) + database yang mencatat link Cloudflare acak terbaru dari PC Host secara otomatis.

---

## Struktur Monorepo Proyek

```text
NextPrintShare/
├── .github/workflows/      # CI/CD rilis installer Windows & metadata auto-update
├── packages/
│   ├── common/             # Tipe TypeScript & antarmuka bersama (Printer, Scanner, Job, User, Tunnel)
│   ├── server/             # Fastify API, Hybrid SQLite (Native/WASM), HAL, IPP, eSCL & Tunnel Manager
│   ├── web/                # Web App responsif (React + Vite + TypeScript + Tailwind)
│   ├── bridge-wasmer/      # Wasmer Edge Frontend + Discovery Bridge (Python Flask + MySQL/SQLite)
│   ├── host-desktop/       # Host Desktop Electron v2.1 (In-Process Server, Tray, Auto-Updater)
│   └── client-desktop/     # Client Desktop Electron v2.1 (mDNS, Quick Drop, Virtual Printer, Auto-Updater)
├── scripts/                # Skrip bump-version.mjs & generator aset ikon (.png & .ico)
├── Dockerfile              # Kontainer verifikasi & deployment Linux (CUPS + SANE + Avahi)
├── package.json            # Konfigurasi NPM Workspaces
└── README.md
```

---

## Panduan Instalasi & Menjalankan

### Persyaratan Sistem
- **Node.js**: Versi 22.x atau 24.x (direkomendasikan 22.x LTS / 24.x)
- **NPM**: Versi 10.x atau lebih baru
- **Python**: Versi 3.11+ (opsional, untuk menguji & men-deploy `packages/bridge-wasmer`)

### 1. Memasang Dependensi
```bash
npm ci
```
*(Gunakan `npm install` jika Anda sedang memodifikasi dependensi di `package.json`.)*

### 2. Membangun Seluruh Paket
```bash
npm run build:all
```
Atau secara terpisah per workspace:
```bash
npm --workspace=@nextprintshare/common run build
npm --workspace=@nextprintshare/web run build
npm --workspace=@nextprintshare/server run build
```

### 3. Membangun Installer Aplikasi Desktop Windows (.exe)
Untuk mengompilasi installer `.exe` untuk Host dan Klien:
```bash
npm run pack:host
npm run pack:client
```
File installer dan metadata auto-update hasil build berada di folder `dist-installer/` masing-masing paket:
- `packages/host-desktop/dist-installer/NextPrintShare-Host-Setup-2.1.0.exe` & `host.yml` (untuk PC Server/Host)
- `packages/client-desktop/dist-installer/NextPrintShare-Client-Setup-2.1.0.exe` & `client.yml` (untuk Laptop/PC Klien)

### 4. Menjalankan Server Host (Mode Pengembangan)
```bash
npm run dev:server
```
Endpoint default saat server aktif:
- **Web Portal**: `http://localhost:54321` (atau IP lokal host `http://192.168.1.xxx:54321`)
- **Layanan IPP**: `http://localhost:54321/ipp/print`
- **Layanan eSCL**: `http://localhost:54321/eSCL/ScannerCapabilities`

### 5. Akun Bawaan (Default Login)
| Peran | Username | Password | Kuota Halaman |
| :--- | :--- | :--- | :--- |
| **Administrator** | `admin` | `admin` | Tak terbatas (*Unlimited*) |
| **Pengguna Demo** | `user` | `user123` | 100 halaman / bulan |

Segera ubah kata sandi bawaan setelah instalasi melalui menu Profil atau Panel Admin.

---

## Alur Rilis & Auto-Update

NextPrintShare Host dan Client Desktop mendukung pembaruan otomatis (*auto-update*) melalui **GitHub Releases** menggunakan channel `host.yml` dan `client.yml`:

1. Naikkan versi seluruh paket monorepo secara sinkron:
   ```bash
   npm run bump:patch   # atau bump:minor / bump:major
   ```
   *(Tambahkan `--sync-wasmer` pada `node scripts/bump-version.mjs` jika ingin ikut menaikkan `packages/bridge-wasmer/wasmer.toml`.)*
2. Commit perubahan versi, buat tag Git (misalnya `v2.1.1`), lalu push tag ke GitHub:
   ```bash
   git tag v2.1.1
   git push origin v2.1.1
   ```
3. Workflow `.github/workflows/release.yml` otomatis mengunduh `cloudflared.exe`, membangun seluruh paket, menjalankan pengujian server, mengompilasi installer `.exe` + `.blockmap` + `host.yml` + `client.yml`, dan menerbitkan GitHub Release.
4. Aplikasi Host dan Client yang sudah terpasang akan mendeteksi rilis terbaru secara otomatis (atau melalui tombol Cek Pembaruan).

---

## Pengujian Otomatis (Unit & Integration Tests)

Pengujian backend server dijalankan menggunakan **Vitest**:
```bash
npm test
```
Pengujian aplikasi Python **Wasmer Bridge** dijalankan terpisah menggunakan `unittest`:
```bash
python -m unittest discover -s packages/bridge-wasmer -p "test_*.py" -v
```

Cakupan pengujian meliputi:
- Deteksi printer fisik Windows & Mock HAL tanpa duplikasi ID
- Pembuatan job cetak, validasi magic-bytes, priority queue, Secure Print PIN, dan Guest Approval
- Autentikasi JWT, rate limiting, audit log, dan penegakan kuota halaman riil via `pdf-lib`
- Pemindaian dokumen via HAL Scanner & unduhan hasil scan
- Respons XML eSCL/AirScan dan pencatatan `scan_jobs` ke database
- Protokol biner IPP (`Get-Printer-Attributes` & `Print-Job`) dan pencatatan `print_jobs`
- Pairing PIN 6-digit, konfigurasi tunnel, integrasi Wasmer Bridge (`BridgeReporter`), ekspor statistik CSV, dan pembersihan file berkala
- Hybrid SQLite (`node-sqlite3-wasm` fallback) dan boot server in-process (`bootstrap.ts`)
- Aplikasi Python Wasmer Bridge (autentikasi secret, validasi URL tunnel, cache invalidation, retry MySQL, static 404, JSON 405, dan health check)

---

## Pengujian & Kontainer Linux

Untuk membangun dan menjalankan NextPrintShare di lingkungan Linux (Debian) dengan CUPS dan SANE:
```bash
docker build -t nextprintshare .
docker run -p 54321:54321 -p 631:631 -v nextprintshare_data:/app/data nextprintshare
```

---

## Keamanan & Praktik Terbaik

1. **Tanpa UPnP**: Aplikasi tidak membuka port router secara otomatis; akses publik memakai tunnel terenkripsi (Cloudflare/Tailscale).
2. **Isolasi Endpoint**: Endpoint IPP dan eSCL dibatasi pada subnet lokal LAN agar tidak diekspos ke internet publik melalui tunnel.
3. **Kebijakan Akses & Jadwal**: Mendukung pembatasan jadwal operasional serta penonaktifan login tamu secara otomatis saat diakses dari link online.
4. **Pembersihan Berkas Otomatis**: Berkas sementara hasil scan dan cetak dibersihkan otomatis sesuai masa retensi yang diatur admin.
5. **Perlindungan Rahasia**: File `packages/bridge-wasmer/app.yaml` dikecualikan melalui `.gitignore`, `.dockerignore`, dan `packages/bridge-wasmer/.wasmerignore` agar tidak ikut terpublikasi ke Git, Docker image, maupun Wasmer Registry.
