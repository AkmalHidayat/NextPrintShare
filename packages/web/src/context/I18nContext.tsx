import React, { createContext, useContext, useEffect, useState } from 'react';

export type Lang = 'id' | 'en';

const DICT = {
  id: {
    appSubtitle: 'Server Cetak & Scan Lokal & Online',
    tabPrint: 'Cetak',
    tabScan: 'Scan',
    tabQueue: 'Antrean',
    tabAdmin: 'Manajemen Host',
    navWorkspace: 'Workspace',
    navSystem: 'Sistem',
    statusOnline: 'Online (Tunnel)',
    statusLocal: 'Lokal (WiFi)',
    liveConnected: 'Live',
    pairDevice: 'Hubungkan HP / Klien',
    quota: 'Kuota',
    logout: 'Keluar',
    shortPassword: 'Sandi',
    menuLabel: 'Menu',
    closeMenu: 'Tutup menu',
    openNavMenu: 'Buka menu navigasi',
    expandSidebar: 'Perluas sidebar',
    collapseSidebar: 'Perkecil sidebar',
    loginTitle: 'Masuk ke NextPrintShare',
    loginSubtitle: 'Akses printer dan scanner host dengan aman',
    loginTabPass: 'Akun & Sandi',
    loginTabPin: 'PIN Pairing 6-Digit',
    username: 'Username',
    password: 'Kata Sandi',
    signIn: 'Masuk',
    pairingPinLabel: 'Masukkan PIN Pairing (6 digit)',
    deviceNameLabel: 'Nama Perangkat Ini',
    connectDevice: 'Hubungkan Perangkat',
    selectPrinter: 'Pilih Printer',
    refresh: 'Segarkan',
    uploadDocs: 'Dokumen yang Akan Dicetak',
    dropHint: 'Seret atau klik untuk memilih PDF, Foto, atau TXT/DOCX',
    dropSubHint: 'Mendukung multi-file (Maks. 50 MB per berkas)',
    printSettings: 'Pengaturan Cetak',
    advancedOptions: 'Opsi Lanjutan & Preset',
    presets: 'Preset Cepat',
    savePreset: 'Simpan Preset',
    copies: 'Jumlah Salinan',
    paperSize: 'Ukuran Kertas',
    colorMode: 'Mode Warna',
    color: 'Berwarna (Color)',
    monochrome: 'Hitam Putih (B&W)',
    orientation: 'Orientasi',
    portrait: 'Tegak (Portrait)',
    landscape: 'Mendatar (Landscape)',
    duplex: 'Dua Sisi (Duplex)',
    simplex: '1 Sisi (Simplex)',
    duplexLong: 'Bolak-Balik Sisi Panjang',
    duplexShort: 'Bolak-Balik Sisi Pendek',
    scale: 'Skala Halaman',
    pageRange: 'Rentang Halaman (Opsional)',
    securePrint: 'Secure Print (Tahan dengan PIN)',
    pinPlaceholder: 'PIN 4-6 digit angka',
    printNow: 'Cetak Sekarang',
    printing: 'Memproses & Mencetak...',
    livePreview: 'Pratinjau Cetak (Live Preview)',
    defaultPwdWarning: 'Akun admin masih menggunakan kata sandi bawaan. Demi keamanan akses online, segera ganti kata sandi Anda.',
    changePassword: 'Ganti Sandi',
    queueTitle: 'Antrean & Riwayat Cetak',
    queueSearchPlaceholder: 'Cari berkas / pengguna...',
    queueEmpty: 'Tidak ada riwayat cetak yang sesuai filter.',
    statusQueued: 'Dalam Antrean',
    statusProcessing: 'Sedang Mencetak',
    statusCompleted: 'Selesai',
    statusFailed: 'Gagal',
    statusCancelled: 'Dibatalkan',
    statusHeldForPin: 'Tertahan PIN',
    statusPendingApproval: 'Menunggu Persetujuan',
    scanTitle: 'Pemindai Dokumen (Scan)',
    scanNoPermission: 'Akun Anda tidak memiliki izin untuk menggunakan fitur pemindaian (Scan). Hubungi Admin Host untuk mengaktifkan izin scan.',
    scanNow: 'Pindai Sekarang',
    scanning: 'Memindai...',
    cancel: 'Batal',
    close: 'Tutup',
    save: 'Simpan',
    connectingHost: 'Menghubungkan ke PC Host',
    hostOffline: 'PC Host Sedang Offline',
    retryConnect: 'Coba Hubungkan Ulang',
    verifyingSession: 'Memverifikasi sesi Anda...'
  },
  en: {
    appSubtitle: 'Local & Online Print & Scan Server',
    tabPrint: 'Print',
    tabScan: 'Scan',
    tabQueue: 'Queue',
    tabAdmin: 'Host Admin',
    navWorkspace: 'Workspace',
    navSystem: 'System',
    statusOnline: 'Online (Tunnel)',
    statusLocal: 'Local (WiFi)',
    liveConnected: 'Live',
    pairDevice: 'Pair Device',
    quota: 'Quota',
    logout: 'Logout',
    shortPassword: 'Password',
    menuLabel: 'Menu',
    closeMenu: 'Close menu',
    openNavMenu: 'Open navigation menu',
    expandSidebar: 'Expand sidebar',
    collapseSidebar: 'Collapse sidebar',
    loginTitle: 'Sign in to NextPrintShare',
    loginSubtitle: 'Securely access host printers and scanners',
    loginTabPass: 'Account',
    loginTabPin: '6-Digit Pairing PIN',
    username: 'Username',
    password: 'Password',
    signIn: 'Sign In',
    pairingPinLabel: 'Enter 6-Digit Pairing PIN',
    deviceNameLabel: 'Device Name',
    connectDevice: 'Connect Device',
    selectPrinter: 'Select Printer',
    refresh: 'Refresh',
    uploadDocs: 'Documents to Print',
    dropHint: 'Drag & drop or click to choose PDF, Images, or TXT/DOCX',
    dropSubHint: 'Supports multiple files (Max 50 MB each)',
    printSettings: 'Print Settings',
    advancedOptions: 'Advanced Options & Presets',
    presets: 'Quick Presets',
    savePreset: 'Save Preset',
    copies: 'Copies',
    paperSize: 'Paper Size',
    colorMode: 'Color Mode',
    color: 'Color',
    monochrome: 'Grayscale / B&W',
    orientation: 'Orientation',
    portrait: 'Portrait',
    landscape: 'Landscape',
    duplex: 'Two-Sided (Duplex)',
    simplex: 'One-Sided (Simplex)',
    duplexLong: 'Long-Edge Flip',
    duplexShort: 'Short-Edge Flip',
    scale: 'Page Scale',
    pageRange: 'Page Range (Optional)',
    securePrint: 'Secure Print (Hold with PIN)',
    pinPlaceholder: '4-6 digit numeric PIN',
    printNow: 'Print Now',
    printing: 'Processing & Printing...',
    livePreview: 'Live Print Preview',
    defaultPwdWarning: 'The admin account still uses the default password. Change it now before enabling online access.',
    changePassword: 'Change Password',
    queueTitle: 'Print Queue & History',
    queueSearchPlaceholder: 'Search file / user...',
    queueEmpty: 'No print jobs match the current filter.',
    statusQueued: 'Queued',
    statusProcessing: 'Printing',
    statusCompleted: 'Completed',
    statusFailed: 'Failed',
    statusCancelled: 'Cancelled',
    statusHeldForPin: 'Held (PIN)',
    statusPendingApproval: 'Pending Approval',
    scanTitle: 'Document Scanner (Scan)',
    scanNoPermission: 'Your account does not have permission to scan documents. Contact the Host Admin to enable scan access.',
    scanNow: 'Scan Now',
    scanning: 'Scanning...',
    cancel: 'Cancel',
    close: 'Close',
    save: 'Save',
    connectingHost: 'Connecting to Host PC',
    hostOffline: 'Host PC is Offline',
    retryConnect: 'Retry Connection',
    verifyingSession: 'Verifying your session...'
  }
} as const;

export type DictKey = keyof typeof DICT.id;

interface I18nContextValue {
  lang: Lang;
  setLang: (l: Lang) => void;
  toggleLang: () => void;
  t: (key: DictKey) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const [lang, setLangState] = useState<Lang>(() => {
    const saved = localStorage.getItem('nps_lang');
    return saved === 'en' ? 'en' : 'id';
  });

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  const setLang = (next: Lang) => {
    setLangState(next);
    localStorage.setItem('nps_lang', next);
  };

  const toggleLang = () => setLang(lang === 'id' ? 'en' : 'id');
  const t = (key: DictKey) => DICT[lang][key] || DICT.id[key];

  return (
    <I18nContext.Provider value={{ lang, setLang, toggleLang, t }}>
      {children}
    </I18nContext.Provider>
  );
}

export function useI18n() {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error('useI18n must be used inside I18nProvider');
  return ctx;
}
