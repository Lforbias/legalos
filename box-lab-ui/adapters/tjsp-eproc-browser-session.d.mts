// Tipos mínimos para o LegalOS reutilizar a captura validada no Box Lab (src/server/robots/eproc-case-sync.ts).
import type { BrowserContext, Page } from "playwright-core";

export type EprocSessionOptions = {
  tribunal: string;
  hostname: string;
  syncStates?: Map<string, unknown>;
  persist?: () => Promise<void>;
  saveDocument?: (documentKey: string, bytes: Buffer) => Promise<void>;
  /** Diz se um anexo marcado "saved" no estado existe mesmo no destino; `false` faz baixar de novo. */
  isStored?: (documentKey: string) => Promise<boolean>;
};

export function isCourtSystemPage(bytes: Buffer): boolean;

export class EprocBrowserSession {
  constructor(options: EprocSessionOptions);
  context: BrowserContext | null;
  page: Page | null;
  isAuthenticated(): Promise<boolean>;
  status(): Promise<{ state: string; message: string }>;
  lookup(processNumber: string, options?: { onProgress?: (message: string) => unknown }): Promise<unknown>;
  discoverProcessNumbers(options?: { maxPages?: number }): Promise<unknown>;
  close(): Promise<void>;
}
export class TjspEprocBrowserSession extends EprocBrowserSession { constructor(options?: Partial<EprocSessionOptions>); }
export class TjmgEprocBrowserSession extends EprocBrowserSession { constructor(options?: Partial<EprocSessionOptions>); }
export class Trf2EprocBrowserSession extends EprocBrowserSession { constructor(options?: Partial<EprocSessionOptions>); }
