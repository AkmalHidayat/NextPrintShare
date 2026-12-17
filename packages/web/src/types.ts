export type UserRole = 'admin' | 'user' | 'guest';

export interface Printer {
  id: string;
  systemName: string;
  displayName: string;
  isEnabled: boolean;
  isDefault: boolean;
  canPrint?: boolean;
  status: 'idle' | 'busy' | 'offline' | 'error';
  statusMessage?: string;
  capabilities: {
    supportsColor: boolean;
    supportsDuplex: boolean;
    paperSizes: string[];
    copiesMax?: number;
  };
}

export interface Scanner {
  id: string;
  systemName: string;
  displayName: string;
  isEnabled: boolean;
  status: 'idle' | 'busy' | 'offline' | 'error';
  capabilities: {
    resolutionsDpi: number[];
    colorModes: ('color' | 'grayscale' | 'monochrome')[];
    formats: ('pdf' | 'png' | 'jpg')[];
    sources: ('flatbed' | 'adf')[];
  };
}

export interface UserProfile {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  canScan?: boolean;
  mustChangePassword?: boolean;
}

export interface Quota {
  periodType: 'daily' | 'monthly' | 'unlimited';
  maxPages: number;
  usedPages: number;
  remainingPages: number;
}

export interface PrintJobOptions {
  copies: number;
  pageRange?: string;
  paperSize: string;
  orientation: 'portrait' | 'landscape';
  colorMode: 'color' | 'monochrome';
  duplex: 'simplex' | 'duplex_long' | 'duplex_short';
  scale?: number;
  priority?: 'low' | 'normal' | 'high' | 'urgent';
  holdForPin?: boolean;
  pinCode?: string;
}

export interface PrintJob {
  id: string;
  user_id: string;
  printer_id: string;
  file_name: string;
  file_size: number;
  printer_display_name?: string;
  user_display_name?: string;
  user_name?: string;
  pages_count: number;
  copies: number;
  color_mode: string;
  duplex: string;
  paper_size: string;
  priority?: string;
  status: string;
  hasPin?: boolean;
  hasFile?: boolean;
  error_message?: string;
  created_at: string;
}

export interface ScanJob {
  id: string;
  scanner_id: string;
  scanner_display_name?: string;
  user_display_name?: string;
  resolution_dpi: number;
  color_mode: string;
  output_format: 'pdf' | 'png' | 'jpg';
  file_size: number;
  status: string;
  hasFile?: boolean;
  downloadUrl: string;
  created_at: string;
}

export interface PrintPreset {
  id: string;
  name: string;
  options: PrintJobOptions;
}

export type TunnelProvider = 'none' | 'cloudflare_quick' | 'cloudflare_named' | 'tailscale';

export interface TunnelStatus {
  enabled: boolean;
  publicUrl?: string;
  provider: string;
  uptimeSeconds?: number;
  lastError?: string;
  autoStart?: boolean;
  bridgeSynced?: boolean;
  bridgeLastSyncAt?: string;
  bridgeLastError?: string;
  bridgePermanentUrl?: string;
}

export interface TunnelConfigPublic {
  provider: TunnelProvider;
  autoStart: boolean;
  customPublicUrl?: string;
  allowGuestOnline: boolean;
  hasNamedToken: boolean;
  bridgeUrl?: string;
  bridgeHostId?: string;
  bridgeHostName?: string;
  hasBridgeSecret?: boolean;
}

export interface HostSettingsPublic {
  printRetentionMinutes: number;
  scanRetentionMinutes: number;
  requireGuestApproval: boolean;
  schedule: {
    enabled: boolean;
    days: number[];
    startTime: string;
    endTime: string;
  };
  tunnel: TunnelConfigPublic;
}

export interface HostUpdateState {
  supported: boolean;
  status: 'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'up-to-date' | 'error';
  currentVersion: string;
  latestVersion: string | null;
  progress: number;
  autoUpdate: boolean;
  lastCheckedAt: string | null;
  error: string | null;
  releaseUrl: string;
}

export interface SystemInfo {
  version: string;
  os: string;
  hostname: string;
  localIps: string[];
  port: number;
  memoryUsageMb: number;
  activeJobsCount: number;
  converters?: {
    pdf: boolean;
    images: string[];
    text: string[];
    office: boolean;
    officeEngine: string;
  };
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

export interface AuditLogEntry {
  id: number;
  username?: string;
  displayName?: string;
  action: string;
  details?: Record<string, unknown>;
  ipAddress?: string;
  createdAt: string;
}

export interface AdminUserRow {
  id: string;
  username: string;
  display_name: string;
  role: UserRole;
  is_active: number;
  canScan: boolean;
  period_type: 'daily' | 'monthly' | 'unlimited';
  max_pages: number;
  used_pages: number;
  printerPermissions: Record<string, boolean>;
}
