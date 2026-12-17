import { IScannerService } from './interface.js';
import { WindowsScannerService } from './windows.js';
import { SaneScannerService } from './sane.js';
import { MockScannerService } from './mock.js';

export * from './interface.js';
export * from './mock.js';
export * from './windows.js';
export * from './sane.js';

let activeScannerService: IScannerService | null = null;

export function getScannerService(forceMock = false): IScannerService {
  if (forceMock) {
    return new MockScannerService();
  }

  if (activeScannerService) {
    return activeScannerService;
  }

  if (process.platform === 'win32') {
    activeScannerService = new WindowsScannerService();
  } else if (process.platform === 'darwin' || process.platform === 'linux') {
    activeScannerService = new SaneScannerService();
  } else {
    activeScannerService = new MockScannerService();
  }

  return activeScannerService;
}

export function setScannerService(service: IScannerService): void {
  activeScannerService = service;
}
