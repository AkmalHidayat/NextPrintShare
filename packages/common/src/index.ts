export type UserRole = 'admin' | 'user' | 'guest';

export interface User {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  isActive: boolean;
  canScan?: boolean;
  mustChangePassword?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface UserQuota {
  id: string;
  userId: string;
  periodType: 'daily' | 'monthly' | 'unlimited';
  maxPages: number;
  usedPages: number;
  lastResetAt: string;
}

export interface PrinterCapabilities {
  supportsColor: boolean;
  supportsDuplex: boolean;
  paperSizes: string[];
  resolutionsDpi?: number[];
  copiesMax?: number;
}

export type HardwareStatus = 'idle' | 'busy' | 'offline' | 'error';

export interface Printer {
  id: string;
  systemName: string;
  displayName: string;
  isEnabled: boolean;
  isDefault: boolean;
  status: HardwareStatus;
  statusMessage?: string;
  capabilities: PrinterCapabilities;
  inkLevels?: { [color: string]: number }; // percentage 0-100 if supported
  canPrint?: boolean;
  lastSeen: string;
}

export interface ScannerCapabilities {
  resolutionsDpi: number[];
  colorModes: ('color' | 'grayscale' | 'monochrome')[];
  formats: ('pdf' | 'png' | 'jpg')[];
  sources: ('flatbed' | 'adf')[];
}

export interface Scanner {
  id: string;
  systemName: string;
  displayName: string;
  isEnabled: boolean;
  status: HardwareStatus;
  statusMessage?: string;
  capabilities: ScannerCapabilities;
  lastSeen: string;
}

export type PrintJobStatus =
  | 'queued'
  | 'processing'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'held_for_pin'
  | 'pending_approval';

export type PrintJobPriority = 'low' | 'normal' | 'high' | 'urgent';

export interface PrintJobOptions {
  copies: number;
  pageRange?: string; // e.g. "1-5, 8"
  paperSize: string; // e.g. "A4", "Letter"
  orientation: 'portrait' | 'landscape';
  colorMode: 'color' | 'monochrome';
  duplex: 'simplex' | 'duplex_long' | 'duplex_short';
  scale?: number; // 50-150%
  pinCode?: string; // for secure print
  priority?: PrintJobPriority;
  holdForPin?: boolean;
  fitToPage?: boolean;
}

export interface PrintJob {
  id: string;
  userId: string;
  userName?: string;
  printerId: string;
  printerName?: string;
  fileName: string;
  filePath: string;
  fileSize: number;
  pagesCount: number;
  options: PrintJobOptions;
  status: PrintJobStatus;
  priority?: PrintJobPriority;
  errorMessage?: string;
  createdAt: string;
  finishedAt?: string;
}

export type ScanJobStatus = 'processing' | 'completed' | 'failed' | 'cancelled';

export interface ScanJobOptions {
  resolutionDpi: number;
  colorMode: 'color' | 'grayscale' | 'monochrome';
  outputFormat: 'pdf' | 'png' | 'jpg';
  source?: 'flatbed' | 'adf';
  pageCount?: number;
}

export interface ScanJob {
  id: string;
  userId: string;
  userName?: string;
  scannerId: string;
  scannerName?: string;
  options: ScanJobOptions;
  filePath: string;
  fileSize: number;
  status: ScanJobStatus;
  errorMessage?: string;
  createdAt: string;
  finishedAt?: string;
}

export interface PairingCode {
  code: string;
  token: string;
  expiresAt: string;
  createdBy: string;
  isUsed: boolean;
  pairedDeviceName?: string;
}

export type TunnelProvider = 'none' | 'cloudflare_quick' | 'cloudflare_named' | 'tailscale';

export interface TunnelStatus {
  enabled: boolean;
  publicUrl?: string;
  provider: TunnelProvider | 'cloudflare';
  uptimeSeconds?: number;
  lastError?: string;
  autoStart?: boolean;
  configuredUrl?: string;
  bridgeSynced?: boolean;
  bridgeLastSyncAt?: string;
  bridgeLastError?: string;
  bridgePermanentUrl?: string;
}

export interface TunnelConfig {
  provider: TunnelProvider;
  autoStart: boolean;
  namedToken?: string;
  customPublicUrl?: string;
  allowGuestOnline: boolean;
  bridgeUrl?: string;
  bridgeSecret?: string;
  bridgeHostId?: string;
  bridgeHostName?: string;
}

export interface AccessSchedule {
  enabled: boolean;
  days: number[]; // 0 (Sun) - 6 (Sat)
  startTime: string; // "08:00"
  endTime: string; // "17:00"
}

export interface HostSettings {
  printRetentionMinutes: number;
  scanRetentionMinutes: number;
  requireGuestApproval: boolean;
  schedule: AccessSchedule;
  tunnel: TunnelConfig;
}

export interface PrintPreset {
  id: string;
  userId: string;
  name: string;
  options: PrintJobOptions;
  createdAt?: string;
}

export interface AuditLogEntry {
  id: number;
  userId?: string;
  username?: string;
  displayName?: string;
  action: string;
  details?: Record<string, unknown>;
  ipAddress?: string;
  createdAt: string;
}

export interface UsageStats {
  totalPrintJobs: number;
  totalPagesPrinted: number;
  totalScanJobs: number;
  jobsToday: number;
  pagesToday: number;
  byPrinter: Array<{ printerName: string; jobs: number; pages: number }>;
  byUser: Array<{ displayName: string; username: string; jobs: number; pages: number }>;
  dailyLast7Days: Array<{ date: string; prints: number; pages: number; scans: number }>;
}

export interface ConverterCapabilities {
  pdf: boolean;
  images: string[];
  text: string[];
  office: boolean;
  officeEngine: 'libreoffice' | 'msword' | 'none';
}

export interface SystemStatus {
  version: string;
  os: 'win32' | 'darwin' | 'linux' | string;
  hostname: string;
  localIps: string[];
  port: number;
  memoryUsageMb: number;
  tunnel: TunnelStatus;
  activeJobsCount: number;
  converters?: ConverterCapabilities;
}
