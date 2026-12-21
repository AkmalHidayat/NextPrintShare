import { Scanner, ScanJobOptions } from '@nextprintshare/common';
import { IScannerService, ScanResult } from './interface.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { MockScannerService } from './mock.js';
import { convertToPdf } from '../../services/converter.js';
import { toPowerShellEncodedCommand } from '../../middleware/security.js';

const execFileAsync = promisify(execFile);

export class WindowsScannerService implements IScannerService {
  private fallbackMock = new MockScannerService();

  async getScanners(): Promise<Scanner[]> {
    try {
      const psScript = `
        $dm = New-Object -ComObject WIA.DeviceManager -ErrorAction SilentlyContinue
        if ($dm -and $dm.DeviceInfos.Count -gt 0) {
          $list = @()
          foreach ($d in $dm.DeviceInfos) {
            if ($d.Type -eq 1) { # 1 = ScannerDeviceType
              $list += [PSCustomObject]@{
                DeviceID = $d.DeviceID
                Name = $d.Properties.Item("Name").Value
              }
            }
          }
          $list | ConvertTo-Json -Compress
        } else {
          ""
        }
      `.replace(/\r?\n/g, ' ');

      const { stdout } = await execFileAsync(
        'powershell',
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', toPowerShellEncodedCommand(psScript)],
        { windowsHide: true, timeout: 15000 }
      );
      if (stdout && stdout.trim()) {
        const parsed = JSON.parse(stdout.trim());
        const devices = Array.isArray(parsed) ? parsed : [parsed];

        return devices.map(d => ({
          id: crypto.createHash('sha256').update(d.DeviceID).digest('hex').slice(0, 16),
          systemName: d.DeviceID,
          displayName: d.Name || 'WIA Scanner',
          isEnabled: true,
          status: 'idle',
          capabilities: {
            resolutionsDpi: [150, 300, 600],
            colorModes: ['color', 'grayscale', 'monochrome'],
            formats: ['pdf', 'png', 'jpg'],
            sources: ['flatbed']
          },
          lastSeen: new Date().toISOString()
        }));
      }
    } catch (err) {
      console.warn('WIA Device query:', err);
    }

    // Fallback: If no physical scanner is currently connected to Windows,
    // provide the virtual scanner so user and automated tests can still test the scan flow!
    return this.fallbackMock.getScanners();
  }

  async getScannerById(id: string): Promise<Scanner | null> {
    const scanners = await this.getScanners();
    return scanners.find(s => s.id === id || s.systemName === id) || null;
  }

  async scanDocument(scannerId: string, options: ScanJobOptions, outputDir: string): Promise<ScanResult> {
    const scanner = await this.getScannerById(scannerId);
    if (!scanner) {
      return { success: false, message: `Scanner '${scannerId}' tidak ditemukan.` };
    }

    // If virtual scanner, use mock service
    if (scanner.systemName.startsWith('Virtual_')) {
      return this.fallbackMock.scanDocument(scannerId, options, outputDir);
    }

    // Real WIA Scanning logic via PowerShell COM script
    try {
      if (!fs.existsSync(outputDir)) {
        fs.mkdirSync(outputDir, { recursive: true });
      }

      const timestamp = Date.now();
      const format = options.outputFormat || 'jpg';
      const dpi = Number(options.resolutionDpi) || 300;
      const wiaIntent = options.colorMode === 'monochrome' ? 4 : options.colorMode === 'grayscale' ? 2 : 1;
      const isPng = format === 'png';
      const wiaExt = isPng ? 'png' : 'jpg';
      const wiaFormatGuid = isPng ? '{B96B3CAF-0728-11D3-9D7B-0000F81EF32E}' : '{B96B3CAE-0728-11D3-9D7B-0000F81EF32E}';
      const tempImgPath = path.join(outputDir, `wia_scan_${timestamp}.${wiaExt}`);
      const escapedDeviceId = scanner.systemName.replace(/'/g, "''");
      const escapedOutPath = tempImgPath.replace(/'/g, "''");

      const psScan = [
        `$dm = New-Object -ComObject WIA.DeviceManager`,
        `$targetDev = $null`,
        `foreach ($d in $dm.DeviceInfos) { if ($d.DeviceID -eq '${escapedDeviceId}') { $targetDev = $d.Connect(); break } }`,
        `if (-not $targetDev) { throw "Scanner tidak dapat dihubungkan" }`,
        `$item = $targetDev.Items(1)`,
        `try { $item.Properties.Item('6147').Value = ${dpi} } catch {}`,
        `try { $item.Properties.Item('6148').Value = ${dpi} } catch {}`,
        `try { $item.Properties.Item('6146').Value = ${wiaIntent} } catch {}`,
        `$img = $item.Transfer()`,
        `$ip = New-Object -ComObject WIA.ImageProcess`,
        `$ip.Filters.Add($ip.FilterInfos.Item('Convert').FilterID)`,
        `$ip.Filters.Item(1).Properties.Item('FormatID').Value = '${wiaFormatGuid}'`,
        `$converted = $ip.Apply($img)`,
        `$converted.SaveFile('${escapedOutPath}')`
      ].join('; ');

      await execFileAsync(
        'powershell',
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', toPowerShellEncodedCommand(psScan)],
        { timeout: 45000, windowsHide: true }
      );

      if (format === 'pdf') {
        const imgBuf = fs.readFileSync(tempImgPath);
        const { pdfBuffer } = await convertToPdf(imgBuf, '.jpg', outputDir);
        const finalPdfPath = path.join(outputDir, `wia_scan_${timestamp}.pdf`);
        fs.writeFileSync(finalPdfPath, pdfBuffer);
        try {
          if (fs.existsSync(tempImgPath)) fs.unlinkSync(tempImgPath);
        } catch {}

        return {
          success: true,
          jobId: `wia-${timestamp}`,
          filePath: finalPdfPath,
          format: 'pdf',
          message: 'Pemindaian via driver WIA Windows berhasil (PDF)'
        };
      }

      return {
        success: true,
        jobId: `wia-${timestamp}`,
        filePath: tempImgPath,
        format,
        message: 'Pemindaian via driver WIA Windows berhasil'
      };
    } catch (err: any) {
      console.error('WIA scan error:', err);
      return {
        success: false,
        message: `Gagal memindai dengan scanner WIA: ${err?.message || String(err)}`
      };
    }
  }
}
