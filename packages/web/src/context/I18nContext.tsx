import React, { createContext, useContext, useState } from 'react';

export type Lang = 'id' | 'en';

const DICT = {
  id: {
    appSubtitle: 'Server Cetak & Scan Lokal & Online',
    tabPrint: 'Cetak',
    tabScan: 'Scan',
    tabQueue: 'Antrean',
    tabAdmin: 'Manajemen Host',
    statusOnline: 'Online (Tunnel)',
    statusLocal: 'Lokal (WiFi)',
    liveConnected: 'Live',
    pairDevice: 'Hubungkan HP / Klien',
    quota: 'Kuota',
    logout: 'Keluar',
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
    changePassword: 'Ganti Sandi'
  },
  en: {
    appSubtitle: 'Local & Online Print & Scan Server',
    tabPrint: 'Print',
    tabScan: 'Scan',
    tabQueue: 'Queue',
    tabAdmin: 'Host Admin',
    statusOnline: 'Online (Tunnel)',
    statusLocal: 'Local (WiFi)',
    liveConnected: 'Live',
    pairDevice: 'Pair Device',
    quota: 'Quota',
    logout: 'Logout',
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
    changePassword: 'Change Password'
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
