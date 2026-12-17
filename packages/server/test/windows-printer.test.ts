import { describe, it, expect } from 'vitest';
import { WindowsPrinterService } from '../src/hal/printers/windows.js';

describe('Windows HAL Integration Test', () => {
  it('should detect actual Windows printers on this host', async () => {
    const service = new WindowsPrinterService();
    const printers = await service.getPrinters();

    expect(Array.isArray(printers)).toBe(true);
    expect(printers.length).toBeGreaterThan(0);

    const printerNames = printers.map(p => p.displayName);
    console.log('Detected Windows Printers:', printerNames);

    expect(printerNames.some(name => name.includes('PDF') || name.includes('EPSON') || name.includes('OneNote'))).toBe(true);
  }, 15000);
});
