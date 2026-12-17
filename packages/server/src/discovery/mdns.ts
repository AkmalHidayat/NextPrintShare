import { Bonjour } from 'bonjour-service';
import os from 'node:os';

let bonjourInstance: Bonjour | null = null;
const publishedServices: any[] = [];

export interface MdnsConfig {
  httpPort: number;
  ippPort: number;
  serverName?: string;
}

export function startMdnsAnnouncer(config: MdnsConfig) {
  if (bonjourInstance) {
    return;
  }

  try {
    const bonjour = new Bonjour();
    bonjourInstance = bonjour;

    const hostname = os.hostname();
    const serviceName = config.serverName || `NextPrintShare (${hostname})`;

    // 1. Announce HTTP Web App Service
    const httpService = bonjour.publish({
      name: serviceName,
      type: 'http',
      port: config.httpPort,
      txt: {
        path: '/',
        app: 'NextPrintShare',
        version: '1.0.0'
      }
    });
    publishedServices.push(httpService);

    // 2. Announce IPP Everywhere Virtual Printer Service
    const ippService = bonjour.publish({
      name: `${serviceName} - IPP Printer`,
      type: 'ipp',
      port: config.ippPort,
      txt: {
        txtvers: '1',
        qtotal: '1',
        rp: 'ipp/print',
        ty: 'NextPrintShare Universal IPP',
        note: 'Shared via NextPrintShare',
        pdl: 'application/pdf,image/jpeg',
        Color: 'T',
        Duplex: 'T',
        URF: 'W8,SRGB24,CP1,RS300'
      }
    });
    publishedServices.push(ippService);

    // 3. Announce eSCL / AirScan Virtual Scanner Service
    const esclService = bonjour.publish({
      name: `${serviceName} - AirScan Scanner`,
      type: 'uscan',
      port: config.httpPort,
      txt: {
        txtvers: '1',
        ty: 'NextPrintShare Universal Scanner',
        rs: 'eSCL',
        pdl: 'application/pdf,image/jpeg',
        vers: '2.63'
      }
    });
    publishedServices.push(esclService);

    console.log(`[mDNS] Siaran layanan mDNS aktif: HTTP (${config.httpPort}), IPP (${config.ippPort}), eSCL (${config.httpPort})`);
  } catch (err) {
    console.warn('[mDNS] Peringatan: Tidak dapat memulai mDNS broadcast:', err);
  }
}

export function stopMdnsAnnouncer() {
  if (bonjourInstance) {
    try {
      for (const s of publishedServices) {
        s.stop?.();
      }
      bonjourInstance.destroy();
    } catch {}
    bonjourInstance = null;
    publishedServices.length = 0;
  }
}
