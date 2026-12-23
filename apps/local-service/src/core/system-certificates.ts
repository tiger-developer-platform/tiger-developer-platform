import * as tls from 'node:tls';

let system: string[] | null = null;

/**
 * The CA certificates the operating system trusts (PEM), read once. Company
 * networks that inspect https traffic install their root CA there; Node.js
 * only knows its own bundled roots.
 */
export function systemRoots(): string[] {
  if (!system) {
    try {
      system = tls.getCACertificates('system');
    } catch (error) {
      console.warn(`The system's CA certificates could not be read: ${String(error)}`);
      system = [];
    }
  }
  return system;
}

/** Trusts the system's CAs on top of the default ones, for every TLS connection of this process. */
export function trustSystemRoots(): void {
  const roots = systemRoots();
  if (roots.length) tls.setDefaultCACertificates([...new Set([...tls.getCACertificates('default'), ...roots])]);
}
