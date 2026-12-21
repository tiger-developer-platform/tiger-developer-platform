import type { HttpTlsProtocol } from '@tiger-developer-platform/contracts';

import { TLS_PROTOCOLS } from '@tiger-developer-platform/http-engine/request';

/** Postman's names of TLS versions (as in OpenSSL's SSL_OP_NO_ flags). */
const POSTMAN_NAMES: Record<HttpTlsProtocol, string> = {
  TLSv1: 'TLSv1',
  'TLSv1.1': 'TLSv1_1',
  'TLSv1.2': 'TLSv1_2',
  'TLSv1.3': 'TLSv1_3',
};

/** TLS versions from Postman's tlsDisabledProtocols (SSLv2 and SSLv3 are never used anyway). */
export function fromPostmanTls(names: unknown[]): HttpTlsProtocol[] {
  const given = new Set(names.filter((name): name is string => typeof name === 'string').map((name) => name.replace('.', '_')));
  return TLS_PROTOCOLS.filter((protocol) => given.has(POSTMAN_NAMES[protocol]));
}

/** Postman's tlsDisabledProtocols for the TLS versions turned off. */
export const toPostmanTls = (disabled: HttpTlsProtocol[]) => disabled.map((protocol) => POSTMAN_NAMES[protocol]);
