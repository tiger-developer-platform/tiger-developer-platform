import { BadRequestException } from '@nestjs/common';
import type { KafkaSettings, KafkaSignIn, MessagingSecrets } from '@tiger-developer-platform/contracts';
import { createPrivateKey, X509Certificate } from 'node:crypto';

const SIGN_INS: KafkaSignIn[] = ['none', 'plain', 'scram-sha-256', 'scram-sha-512'];
const MAX_PEM = 200_000;
export const DEFAULT_PORT = 9092;

/** Checks the settings of a Kafka connection and fills in what is missing. */
export function parseKafkaSettings(input: unknown): KafkaSettings {
  const value = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const text = (name: string) => {
    const field = value[name] ?? '';
    if (typeof field !== 'string' || field.length > MAX_PEM) throw new BadRequestException(`The setting "${name}" is not valid.`);
    return field.trim();
  };
  const brokers = Array.isArray(value.brokers) ? value.brokers.filter((item): item is string => typeof item === 'string').map(parseBroker).filter((item) => item !== '') : [];
  if (!brokers.length) throw new BadRequestException('Enter the address of at least one broker.');
  if (brokers.length > 100) throw new BadRequestException('Enter at most 100 brokers.');
  const signIn = (value.signIn ?? 'none') as KafkaSignIn;
  if (!SIGN_INS.includes(signIn)) throw new BadRequestException('Unknown sign-in method.');
  const settings: KafkaSettings = {
    brokers,
    tls: value.tls === true,
    verifyCertificate: value.verifyCertificate !== false,
    ca: text('ca'),
    certificate: text('certificate'),
    signIn,
    username: text('username'),
  };
  if (signIn !== 'none' && !settings.username) throw new BadRequestException('Enter the user name.');
  for (const [name, pem] of [['CA certificate', settings.ca], ['client certificate', settings.certificate]]) {
    if (!pem) continue;
    try {
      new X509Certificate(pem);
    } catch {
      throw new BadRequestException(`The ${name} is not a PEM certificate. It starts with -----BEGIN CERTIFICATE-----.`);
    }
  }
  return settings;
}

/** host:port; the port is filled in. IPv6 addresses are written in brackets. */
function parseBroker(text: string): string {
  const address = text.trim().replace(/^[a-z_]+:\/\//i, '');
  if (!address) return '';
  const match = /^(\[[0-9a-f:.]+\]|[^\s:/[\]]+)(?::(\d{1,5}))?$/i.exec(address);
  const port = Number(match?.[2] ?? DEFAULT_PORT);
  if (!match || port < 1 || port > 65_535) throw new BadRequestException(`"${text.trim()}" is not a broker address. Write it as host:port.`);
  return `${match[1]}:${port}`;
}

/** Options of the Kafka client for the connection. */
export function clientOptions(settings: KafkaSettings, secrets: MessagingSecrets) {
  const { key, keyPassphrase, password = '' } = secrets;
  if (settings.tls && settings.certificate) {
    if (!key) throw new BadRequestException('The client certificate needs its private key.');
    try {
      const privateKey = createPrivateKey({ key, passphrase: keyPassphrase || undefined });
      if (!new X509Certificate(settings.certificate).checkPrivateKey(privateKey)) throw new BadRequestException('The private key does not belong to the client certificate.');
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      throw new BadRequestException('The private key could not be read. Check that it is in PEM format, and its passphrase.');
    }
  }
  return {
    clientId: 'tiger-developer-platform',
    bootstrapBrokers: settings.brokers.map((broker) => {
      const split = broker.lastIndexOf(':');
      return { host: broker.slice(0, split).replace(/^\[|\]$/g, ''), port: Number(broker.slice(split + 1)) };
    }),
    connectTimeout: 10_000,
    timeout: 20_000,
    retries: 1,
    retryDelay: 300,
    ...(settings.tls
      ? {
          tls: {
            rejectUnauthorized: settings.verifyCertificate,
            ...(settings.ca ? { ca: settings.ca } : {}),
            ...(settings.certificate ? { cert: settings.certificate, key, passphrase: keyPassphrase || undefined } : {}),
          },
        }
      : {}),
    ...(settings.signIn !== 'none' ? { sasl: { mechanism: settings.signIn.toUpperCase() as 'PLAIN' | 'SCRAM-SHA-256' | 'SCRAM-SHA-512', username: settings.username, password } } : {}),
  };
}
