import type { DesktopBridge } from '../../../src/model/desktop';

declare global {
  interface Window {
    /** Set by the preload script of the desktop app; absent in a browser */
    desktop?: DesktopBridge;
  }
}
