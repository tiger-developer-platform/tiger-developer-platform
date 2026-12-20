import { BadRequestException } from '@nestjs/common';
import { constants } from 'node:crypto';
import type { SecureVersion } from 'node:tls';
import type { HttpTlsProtocol } from '@tiger-developer-platform/contracts';

/** TLS versions in order, as Postman names them. */
export const TLS_PROTOCOLS: HttpTlsProtocol[] = ['TLSv1', 'TLSv1.1', 'TLSv1.2', 'TLSv1.3'];

/** OpenSSL flags that turn off one TLS version inside the min-max range. */
const NO_PROTOCOL: Record<HttpTlsProtocol, number> = {
  TLSv1: constants.SSL_OP_NO_TLSv1,
  'TLSv1.1': constants.SSL_OP_NO_TLSv1_1,
  'TLSv1.2': constants.SSL_OP_NO_TLSv1_2,
  'TLSv1.3': constants.SSL_OP_NO_TLSv1_3,
};

/**
 * How connections are made: certificate checks, TLS versions and cipher
 * suites, and whether HTTP/2 may be negotiated. Dispatchers are cached per
 * transport, by `transportKey`.
 */
export interface Transport {
  /** Accept any certificate. */
  insecure: boolean;
  /** Offer HTTP/2 through ALPN (HTTP/1.1 is used when the server has no HTTP/2). */
  http2?: boolean;
  /** TLS versions not to use. Absent: Node's defaults (TLS 1.2 and 1.3). */
  tlsDisabledProtocols?: HttpTlsProtocol[];
  /** OpenSSL cipher suite names, in order of preference. Absent: the defaults. */
  ciphers?: string[];
}

/** A transport, given as one or as the plain "accept any certificate" flag. */
export const toTransport = (value: Transport | boolean): Transport => (typeof value === 'boolean' ? { insecure: value } : value);

export function transportKey(transport: Transport): string {
  return JSON.stringify([
    transport.insecure,
    transport.http2 === true,
    transport.tlsDisabledProtocols ? [...transport.tlsDisabledProtocols].sort() : null,
    transport.ciphers?.length ? transport.ciphers : null,
  ]);
}

/** Options for tls.connect (through undici's buildConnector). */
export function tlsConnectOptions(transport: Transport): {
  rejectUnauthorized: boolean;
  minVersion?: SecureVersion;
  maxVersion?: SecureVersion;
  secureOptions?: number;
  ciphers?: string;
} {
  const options: ReturnType<typeof tlsConnectOptions> = { rejectUnauthorized: !transport.insecure };
  let lowered = false;
  if (transport.tlsDisabledProtocols) {
    const disabled = new Set(transport.tlsDisabledProtocols);
    const enabled = TLS_PROTOCOLS.filter((protocol) => !disabled.has(protocol));
    if (enabled.length === 0) throw new BadRequestException('Every TLS version is turned off: allow at least one.');
    const min = enabled[0];
    const max = enabled[enabled.length - 1];
    options.minVersion = min;
    options.maxVersion = max;
    // A version turned off between two allowed ones.
    const gaps = TLS_PROTOCOLS.slice(TLS_PROTOCOLS.indexOf(min), TLS_PROTOCOLS.indexOf(max) + 1).filter((protocol) => disabled.has(protocol));
    if (gaps.length) options.secureOptions = gaps.reduce((flags, protocol) => flags | NO_PROTOCOL[protocol], 0);
    lowered = min === 'TLSv1' || min === 'TLSv1.1';
  }
  const ciphers = transport.ciphers?.filter(Boolean) ?? [];
  // OpenSSL 3 allows TLS 1.0 and 1.1 only at security level 0.
  if (ciphers.length) options.ciphers = lowered ? `${ciphers.join(':')}:@SECLEVEL=0` : ciphers.join(':');
  else if (lowered) options.ciphers = 'DEFAULT:@SECLEVEL=0';
  return options;
}

/** Agent options that depend on the transport. */
export const agentOptions = (transport: Transport) => (transport.http2 ? { allowH2: true } : {});

/** Whether the transport needs a dispatcher of its own (the global one checks certificates, with HTTP/1.1 and default TLS). */
export const isDefaultTransport = (transport: Transport) =>
  !transport.insecure && !transport.http2 && !transport.tlsDisabledProtocols && !transport.ciphers?.length;
