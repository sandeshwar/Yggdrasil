/// <reference types="vite/client" />
import type { Platform } from '../shared/platform';
declare global {
  interface Window {
    yggdrasil?: Platform;
  }
}
