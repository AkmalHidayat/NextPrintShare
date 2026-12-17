import { IPrinterService } from './interface.js';
import { WindowsPrinterService } from './windows.js';
import { CupsPrinterService } from './cups.js';
import { MockPrinterService } from './mock.js';

export * from './interface.js';
export * from './mock.js';
export * from './windows.js';
export * from './cups.js';

let activePrinterService: IPrinterService | null = null;

export function getPrinterService(forceMock = false): IPrinterService {
  if (forceMock) {
    return new MockPrinterService();
  }

  if (activePrinterService) {
    return activePrinterService;
  }

  if (process.platform === 'win32') {
    activePrinterService = new WindowsPrinterService();
  } else if (process.platform === 'darwin' || process.platform === 'linux') {
    activePrinterService = new CupsPrinterService();
  } else {
    activePrinterService = new MockPrinterService();
  }

  return activePrinterService;
}

export function setPrinterService(service: IPrinterService): void {
  activePrinterService = service;
}
