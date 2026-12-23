import { BadRequestException, Injectable, Logger, NotFoundException, type OnModuleDestroy } from '@nestjs/common';
import type {
  HttpCaCertificate,
  HttpClientCertificate,
  SaveHttpCaCertificatePayload,
  SaveHttpClientCertificatePayload,
} from '@tiger-developer-platform/contracts';
import { randomUUID, X509Certificate } from 'node:crypto';
import * as tls from 'node:tls';
import { createSecureContext, TLSSocket, type SecureContextOptions } from 'node:tls';
import { Agent, buildConnector } from 'undici';

import { CredentialService } from '../../../core/credentials/credential.service';
import { StorageService } from '../../../core/storage/storage.service';
import { SecretVault } from '../variables/secret-vault';
import { agentOptions, type Transport, tlsConnectOptions, toTransport, transportKey } from '../transport';

interface CertificateRow {
  id: string;
  host: string;
  port: number | null;
  kind: 'pem' | 'pfx';
  meta_json: string;
  data: string;
  enabled: number;
}

/** What the UI may see. */
interface Meta {
  certFileName: string | null;
  keyFileName: string | null;
  pfxFileName: string | null;
  subject: string | null;
  issuer: string | null;
  validTo: string | null;
}

/** Key material (stored encrypted). */
interface Material {
  cert?: string;
  key?: string;
  /** base64 */
  pfx?: string;
  passphrase?: string;
}

interface CaRow {
  id: string;
  name: string;
  pem: string;
  meta_json: string;
  enabled: number;
}

interface CaMeta {
  fileName: string | null;
  count: number;
  subject: string | null;
  issuer: string | null;
  validTo: string | null;
}

const PEM_BLOCK = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g;

/** Reads PEM text (one or more certificates) or a DER file into PEM blocks with their details. */
function readCa(pem: string | undefined, derBase64: string | undefined): { pem: string; meta: Omit<CaMeta, 'fileName'> } {
  let certificates: X509Certificate[];
  try {
    if (pem !== undefined) {
      const blocks = pem.match(PEM_BLOCK) ?? [];
      if (blocks.length === 0) throw new Error('no "-----BEGIN CERTIFICATE-----" block found');
      certificates = blocks.map((block) => new X509Certificate(block));
    } else if (derBase64 !== undefined) {
      certificates = [new X509Certificate(Buffer.from(derBase64, 'base64'))];
    } else {
      throw new Error('choose a file');
    }
  } catch (error) {
    throw new BadRequestException(
      `The CA certificate could not be read (PEM or DER expected): ${error instanceof Error ? error.message : String(error)}.`,
    );
  }
  const expiries = certificates.map((certificate) => new Date(certificate.validTo)).filter((date) => !Number.isNaN(date.getTime()));
  const earliest = expiries.sort((a, b) => a.getTime() - b.getTime())[0];
  const oneLine = (name: string) => name.split('\n').filter(Boolean).join(', ') || null;
  return {
    pem: certificates.map((certificate) => certificate.toString().trim()).join('\n'),
    meta: {
      count: certificates.length,
      subject: oneLine(certificates[0].subject),
      issuer: oneLine(certificates[0].issuer),
      validTo: earliest ? earliest.toISOString() : null,
    },
  };
}

/** The default trust store: Node's bundled roots, NODE_EXTRA_CA_CERTS and the system's CAs (see core/system-certificates.ts). */
const defaultRoots = (): readonly string[] =>
  typeof tls.getCACertificates === 'function' ? tls.getCACertificates('default') : tls.rootCertificates;

/** "api.example.com", "*.example.com", "localhost", an IPv4 address or "[::1]". */
const HOST = /^(\*\.)?[a-z0-9_-]+(\.[a-z0-9_-]+)*$|^\[[0-9a-f:.]+\]$/;

const tlsOptions = (material: Material): SecureContextOptions => ({
  ...(material.pfx ? { pfx: Buffer.from(material.pfx, 'base64') } : { cert: material.cert, key: material.key }),
  ...(material.passphrase ? { passphrase: material.passphrase } : {}),
});

const distinguishedName = (name: unknown): string | null => {
  if (!name || typeof name !== 'object') return null;
  const parts = Object.entries(name as Record<string, string | string[]>).map(
    ([key, value]) => `${key}=${Array.isArray(value) ? value.join('+') : value}`,
  );
  return parts.length ? parts.join(', ') : null;
};

/** Checks the material (wrong passphrase, key of another certificate…) and reads the certificate's details. */
function inspect(material: Material): Pick<Meta, 'subject' | 'issuer' | 'validTo'> {
  let socket: TLSSocket | null = null;
  try {
    socket = new TLSSocket(null as never, { secureContext: createSecureContext(tlsOptions(material)) });
    const certificate = socket.getCertificate();
    const info = certificate && 'subject' in certificate ? certificate : null;
    const validTo = info?.valid_to ? new Date(info.valid_to) : null;
    return {
      subject: distinguishedName(info?.subject),
      issuer: distinguishedName(info?.issuer),
      validTo: validTo && !Number.isNaN(validTo.getTime()) ? validTo.toISOString() : null,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/mac verify failure|bad decrypt|bad password|interrupted or cancelled/i.test(message)) {
      throw new BadRequestException(
        material.passphrase ? 'The passphrase is wrong.' : 'The key is protected by a passphrase; enter it.',
      );
    }
    if (/key values mismatch/i.test(message)) throw new BadRequestException('The key does not belong to the certificate.');
    if (/unsupported/i.test(message)) {
      throw new BadRequestException(
        'The file uses an encryption this app does not support. Export it again with AES encryption (for example: openssl pkcs12 -export -keypbe AES-256-CBC -certpbe AES-256-CBC).',
      );
    }
    throw new BadRequestException(`The certificate could not be read: ${message}`);
  } finally {
    socket?.destroy();
  }
}

/**
 * Client certificates for mutual TLS, chosen by the host (and port) of an
 * https request. The key material is stored encrypted (see SecretVault).
 * Requests go through agents whose connector picks the certificate for each
 * connection, so a redirect to another host never presents it.
 */
@Injectable()
export class HttpCertificatesService implements OnModuleDestroy {
  private readonly logger = new Logger(HttpCertificatesService.name);
  private readonly vault: SecretVault;
  /** By "accept any certificate" (false/true); rebuilt when certificates change. */
  private agents = new Map<string, Agent>();
  /** Enabled certificates with their material, read on first use. */
  private active: Array<{ row: CertificateRow; material: Material }> | null = null;
  /** Trusted roots (default plus enabled CAs), or [] when no CA is added; read on first use. */
  private trusted: string[] | null = null;
  /** Called when certificates or CAs change (connections made with the old ones are then closed). */
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly storage: StorageService,
    credentials: CredentialService,
  ) {
    this.vault = new SecretVault(credentials);
  }

  onModuleDestroy() {
    this.reset();
  }

  private get db() {
    return this.storage.getDatabase();
  }

  /** Certificates changed: open connections keep their old one, so they are closed. */
  private reset(): void {
    for (const agent of this.agents.values()) void agent.close();
    this.agents.clear();
    this.active = null;
    this.trusted = null;
    for (const listener of this.listeners) listener();
  }

  /** Runs `listener` whenever certificates or CAs change; returns the unsubscribe function. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private toCertificate(row: CertificateRow): HttpClientCertificate {
    const meta = JSON.parse(row.meta_json) as Meta & { hasPassphrase?: boolean };
    return {
      id: row.id,
      host: row.host,
      port: row.port,
      kind: row.kind,
      certFileName: meta.certFileName ?? null,
      keyFileName: meta.keyFileName ?? null,
      pfxFileName: meta.pfxFileName ?? null,
      hasPassphrase: meta.hasPassphrase === true,
      enabled: row.enabled === 1,
      subject: meta.subject ?? null,
      issuer: meta.issuer ?? null,
      validTo: meta.validTo ?? null,
    };
  }

  private row(id: string): CertificateRow {
    const row = this.db.prepare('SELECT * FROM http_certificates WHERE id = ?').get(id) as CertificateRow | undefined;
    if (!row) throw new NotFoundException('Certificate not found.');
    return row;
  }

  list(): HttpClientCertificate[] {
    const rows = this.db.prepare('SELECT * FROM http_certificates ORDER BY host, port, created_at').all() as CertificateRow[];
    return rows.map((row) => this.toCertificate(row));
  }

  create(payload: SaveHttpClientCertificatePayload): HttpClientCertificate {
    return this.save(randomUUID(), payload, null);
  }

  update(id: string, payload: SaveHttpClientCertificatePayload): HttpClientCertificate {
    return this.save(id, payload, this.row(id));
  }

  delete(id: string): void {
    this.row(id);
    this.db.prepare('DELETE FROM http_certificates WHERE id = ?').run(id);
    this.reset();
  }

  private save(id: string, payload: SaveHttpClientCertificatePayload, existing: CertificateRow | null): HttpClientCertificate {
    const host = payload.host.trim().toLowerCase();
    if (!HOST.test(host)) {
      throw new BadRequestException('Enter a host name such as api.example.com or *.example.com (no scheme or path).');
    }
    const port = payload.port ?? null;

    const previousMeta = existing ? (JSON.parse(existing.meta_json) as Meta) : null;
    const previous: Material = existing && existing.kind === payload.kind ? (JSON.parse(this.vault.decrypt(existing.data)) as Material) : {};
    const material: Material = {};
    const meta: Meta = { certFileName: null, keyFileName: null, pfxFileName: null, subject: null, issuer: null, validTo: null };
    if (payload.kind === 'pem') {
      material.cert = payload.cert ?? previous.cert;
      material.key = payload.key ?? previous.key;
      if (!material.cert?.includes('-----BEGIN CERTIFICATE-----')) {
        throw new BadRequestException('Choose the certificate file (PEM, starting with "-----BEGIN CERTIFICATE-----").');
      }
      if (!material.key?.includes('PRIVATE KEY-----')) {
        throw new BadRequestException('Choose the private key file (PEM, with "PRIVATE KEY").');
      }
      meta.certFileName = payload.cert !== undefined ? (payload.certFileName ?? null) : (previousMeta?.certFileName ?? null);
      meta.keyFileName = payload.key !== undefined ? (payload.keyFileName ?? null) : (previousMeta?.keyFileName ?? null);
    } else {
      material.pfx = payload.pfxBase64 ?? previous.pfx;
      if (!material.pfx) throw new BadRequestException('Choose the PFX or P12 file.');
      meta.pfxFileName = payload.pfxBase64 !== undefined ? (payload.pfxFileName ?? null) : (previousMeta?.pfxFileName ?? null);
    }
    const passphrase = payload.passphrase ?? previous.passphrase;
    if (passphrase) material.passphrase = passphrase;
    Object.assign(meta, inspect(material));

    const stored = { ...meta, hasPassphrase: Boolean(material.passphrase) };
    const enabled = payload.enabled ?? (existing ? existing.enabled === 1 : true);
    this.db
      .prepare(
        `INSERT INTO http_certificates (id, host, port, kind, meta_json, data, enabled) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET host = excluded.host, port = excluded.port, kind = excluded.kind,
           meta_json = excluded.meta_json, data = excluded.data, enabled = excluded.enabled, updated_at = CURRENT_TIMESTAMP`,
      )
      .run(id, host, port, payload.kind, JSON.stringify(stored), this.vault.encrypt(JSON.stringify(material)), enabled ? 1 : 0);
    this.reset();
    return this.toCertificate(this.row(id));
  }

  // -------------------------------------------------------------------------
  // Trusted CA certificates
  // -------------------------------------------------------------------------

  private toCa(row: CaRow): HttpCaCertificate {
    const meta = JSON.parse(row.meta_json) as CaMeta;
    return {
      id: row.id,
      name: row.name,
      fileName: meta.fileName ?? null,
      enabled: row.enabled === 1,
      count: meta.count ?? 0,
      subject: meta.subject ?? null,
      issuer: meta.issuer ?? null,
      validTo: meta.validTo ?? null,
    };
  }

  private caRow(id: string): CaRow {
    const row = this.db.prepare('SELECT * FROM http_ca_certificates WHERE id = ?').get(id) as CaRow | undefined;
    if (!row) throw new NotFoundException('CA certificate not found.');
    return row;
  }

  listCa(): HttpCaCertificate[] {
    const rows = this.db.prepare('SELECT * FROM http_ca_certificates ORDER BY name COLLATE NOCASE, created_at').all() as CaRow[];
    return rows.map((row) => this.toCa(row));
  }

  saveCa(id: string | null, payload: SaveHttpCaCertificatePayload): HttpCaCertificate {
    const existing = id ? this.caRow(id) : null;
    const name = payload.name.trim();
    if (!name) throw new BadRequestException('Enter a name.');
    const replaced = payload.pem !== undefined || payload.derBase64 !== undefined;
    let pem: string;
    let meta: CaMeta;
    if (replaced || !existing) {
      const read = readCa(payload.pem, payload.derBase64);
      pem = read.pem;
      meta = { ...read.meta, fileName: payload.fileName ?? null };
    } else {
      pem = existing.pem;
      meta = JSON.parse(existing.meta_json) as CaMeta;
    }
    const enabled = payload.enabled ?? (existing ? existing.enabled === 1 : true);
    const rowId = id ?? randomUUID();
    this.db
      .prepare(
        `INSERT INTO http_ca_certificates (id, name, pem, meta_json, enabled) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, pem = excluded.pem, meta_json = excluded.meta_json,
           enabled = excluded.enabled, updated_at = CURRENT_TIMESTAMP`,
      )
      .run(rowId, name, pem, JSON.stringify(meta), enabled ? 1 : 0);
    this.reset();
    return this.toCa(this.caRow(rowId));
  }

  deleteCa(id: string): void {
    this.caRow(id);
    this.db.prepare('DELETE FROM http_ca_certificates WHERE id = ?').run(id);
    this.reset();
  }

  /** The CAs the user added and turned on, one PEM block each. */
  addedRoots(): string[] {
    const rows = this.db.prepare('SELECT pem FROM http_ca_certificates WHERE enabled = 1').all() as Array<{ pem: string }>;
    return rows.flatMap((row) => row.pem.match(PEM_BLOCK) ?? []);
  }

  /** The roots to trust, or [] when no CA is added (Node's defaults then apply). */
  private trustedRoots(): string[] {
    if (this.trusted) return this.trusted;
    const added = this.addedRoots();
    this.trusted = added.length ? [...defaultRoots(), ...added] : [];
    return this.trusted;
  }

  // -------------------------------------------------------------------------
  // Choosing a certificate
  // -------------------------------------------------------------------------

  private certificates(): Array<{ row: CertificateRow; material: Material }> {
    if (this.active) return this.active;
    const rows = this.db.prepare('SELECT * FROM http_certificates WHERE enabled = 1').all() as CertificateRow[];
    this.active = rows.flatMap((row) => {
      try {
        return [{ row, material: JSON.parse(this.vault.decrypt(row.data)) as Material }];
      } catch (error) {
        this.logger.warn(`Client certificate for ${row.host} could not be read: ${String(error)}`);
        return [];
      }
    });
    return this.active;
  }

  /** The most specific enabled certificate for the host: exact name before wildcards, a port before any port. */
  private find(hostname: string, port: number) {
    // IPv6 addresses are stored in brackets ("[::1]").
    const name = (hostname.includes(':') && !hostname.startsWith('[') ? `[${hostname}]` : hostname).toLowerCase();
    const matches = this.certificates().filter(({ row }) => {
      if (row.port !== null && row.port !== port) return false;
      if (row.host === name) return true;
      return row.host.startsWith('*.') && name.endsWith(row.host.slice(1)) && name.length > row.host.length - 1;
    });
    const score = ({ row }: { row: CertificateRow }) =>
      (row.host.startsWith('*.') ? 0 : 1_000_000) + row.host.length * 10 + (row.port !== null ? 1 : 0);
    return matches.sort((a, b) => score(b) - score(a))[0] ?? null;
  }

  /** The certificate an https URL would use (for the UI). */
  matchFor(url: string): HttpClientCertificate | null {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return null;
    }
    if (parsed.protocol !== 'https:') return null;
    const found = this.find(parsed.hostname, Number(parsed.port) || 443);
    return found ? this.toCertificate(found.row) : null;
  }

  /**
   * The dispatcher for a request, or null when no client or CA certificate
   * is set up (the caller then uses its default). It presents a client
   * certificate only to the hosts it is set up for, including after
   * redirects, and trusts the added CAs on top of the default roots.
   */
  dispatcher(how: Transport | boolean): Agent | null {
    const transport = toTransport(how);
    const roots = transport.insecure ? [] : this.trustedRoots();
    if (this.certificates().length === 0 && roots.length === 0) return null;
    const key = transportKey(transport);
    let agent = this.agents.get(key);
    if (!agent) {
      agent = new Agent({ connect: this.connector(transport), ...agentOptions(transport) });
      this.agents.set(key, agent);
    }
    return agent;
  }

  /**
   * Opens connections with the client certificate set up for the host (https),
   * the added CAs, the transport's TLS settings, and certificate checks
   * unless it accepts any certificate. Given an
   * `httpSocket` (a proxy tunnel), it starts TLS on that socket.
   */
  connector(how: Transport | boolean): buildConnector.connector {
    const transport = toTransport(how);
    const tls = tlsConnectOptions(transport);
    return (options, callback) => {
      const roots = transport.insecure ? [] : this.trustedRoots();
      const port = Number(options.port) || (options.protocol === 'https:' ? 443 : 80);
      const found = options.protocol === 'https:' ? this.find(options.hostname, port) : null;
      const connector = buildConnector({
        ...tls,
        ...(roots.length ? { ca: roots } : {}),
        ...(found ? tlsOptions(found.material) : {}),
      } as buildConnector.BuildOptions);
      return connector(options, callback);
    };
  }
}
