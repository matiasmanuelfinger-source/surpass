import type { BrowserContext, Page } from '@playwright/test';

/**
 * Chromium sin ventana no tiene cámara ni lector de QR: se simulan los dos. La «cámara» es un
 * lienzo negro y el «lector» devuelve el código que la prueba le muestra con `showQr`, como si la
 * cámara estuviera apuntando a esa hoja. Vale desde la próxima vez que se abre una página.
 */
export async function fakeQrCamera(context: BrowserContext) {
  await context.addInitScript(() => {
    const w = window as unknown as { __qr?: string; BarcodeDetector: unknown };
    w.BarcodeDetector = class {
      async detect() {
        const code = w.__qr;
        w.__qr = undefined;
        return code ? [{ rawValue: code }] : [];
      }
    };
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: async () => {
          const canvas = document.createElement('canvas');
          canvas.width = 64;
          canvas.height = 64;
          const draw = () => {
            canvas.getContext('2d')?.fillRect(0, 0, 64, 64);
            requestAnimationFrame(draw);
          };
          draw();
          return canvas.captureStream(10);
        },
      },
    });
  });
}

export const showQr = (page: Page, code: string) =>
  page.evaluate((value) => ((window as unknown as { __qr?: string }).__qr = value), code);
