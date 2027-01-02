import { BadGatewayException, BadRequestException, ConflictException, ForbiddenException, HttpException, NotFoundException } from '@nestjs/common';

import type { MessagingTarget } from '../messaging-driver';

interface ClientError extends Error {
  code?: string;
  /** Name of the broker's answer, such as TOPIC_AUTHORIZATION_FAILED. */
  apiId?: string;
  errors?: Error[];
  /** What the broker said about it, when it did. */
  serverErrorMessage?: string | null;
}

/** The error with those inside it, the outermost first. */
export function errorChain(error: unknown, found: ClientError[] = []): ClientError[] {
  if (!(error instanceof Error) || found.includes(error)) return found;
  found.push(error);
  for (const inner of (error as ClientError).errors ?? []) errorChain(inner, found);
  return errorChain(error.cause, found);
}

export const hasAnswer = (error: unknown, apiId: string) => errorChain(error).some((item) => item.apiId === apiId);

const DENIED: Record<string, string> = {
  TOPIC_AUTHORIZATION_FAILED: 'The user may not do this with the topic (TOPIC_AUTHORIZATION_FAILED).',
  GROUP_AUTHORIZATION_FAILED: 'The user may not see the consumer group (GROUP_AUTHORIZATION_FAILED).',
  CLUSTER_AUTHORIZATION_FAILED: 'The user may not do this on the cluster (CLUSTER_AUTHORIZATION_FAILED).',
};
const REFUSED: Record<string, string> = {
  MESSAGE_TOO_LARGE: "The message is larger than the topic allows (max.message.bytes).",
  RECORD_LIST_TOO_LARGE: 'The messages are together larger than the topic allows (max.message.bytes). Send fewer at once.',
  INVALID_RECORD: 'The broker did not accept the message. A compacted topic needs a key for every message.',
  NOT_ENOUGH_REPLICAS: 'The message was not accepted: fewer replicas are in sync than the topic needs (min.insync.replicas).',
  POLICY_VIOLATION: "The message breaks a rule of the broker (POLICY_VIOLATION).",
  INVALID_TOPIC_EXCEPTION: 'The topic name is not valid.',
};
/** The broker itself tells best what is wrong with these. */
const EXPLAINED = new Set(['INVALID_CONFIG', 'INVALID_PARTITIONS', 'INVALID_REPLICATION_FACTOR', 'INVALID_TOPIC_EXCEPTION', 'POLICY_VIOLATION']);
const CERTIFICATE = /certificate|CERT_|self.signed|altnames|UNABLE_TO_/i;

/** An error of the Kafka client as one the user can act on. */
export function readableError(error: unknown, { name: connection, settings }: MessagingTarget): Error {
  if (error instanceof HttpException || (error instanceof Error && error.name === 'AbortError')) return error;
  const chain = errorChain(error);
  const answered = chain.find((item) => item.apiId);
  const answer = answered?.apiId;
  const text = chain.map((item) => `${item.code ?? ''} ${item.message}`).join('\n');
  const deepest = (chain.at(-1)?.message ?? String(error)).replace(/\.$/, '');

  if (chain.some((item) => item.code === 'PLT_KFK_AUTHENTICATION') || answer === 'SASL_AUTHENTICATION_FAILED') {
    return new BadRequestException(`"${connection}" did not accept the sign-in. Check the user name, the password and the sign-in method${settings.tls ? '' : ', and whether the broker needs TLS'}.`);
  }
  if (answer === 'UNSUPPORTED_SASL_MECHANISM') return new BadRequestException(`"${connection}" does not offer this sign-in method. Choose another one.`);
  if (answer && Object.hasOwn(DENIED, answer)) return new ForbiddenException(DENIED[answer]);
  if (answer === 'UNKNOWN_TOPIC_OR_PARTITION' || answer === 'UNKNOWN_TOPIC_ID') return new NotFoundException('The topic does not exist, or the user may not see it.');
  if (answer === 'TOPIC_ALREADY_EXISTS') return new ConflictException('There is a topic with this name already.');
  if (answer && EXPLAINED.has(answer) && answered!.serverErrorMessage) return new BadRequestException(`The broker refused it: ${answered!.serverErrorMessage}`);
  if (answer && Object.hasOwn(REFUSED, answer)) return new BadRequestException(REFUSED[answer]);
  if (CERTIFICATE.test(text)) {
    const reason = chain.find((item) => CERTIFICATE.test(`${item.code ?? ''} ${item.message}`))!;
    return new BadGatewayException(`The certificate of "${connection}" is not trusted: ${reason.message}. Add its CA certificate to the connection.`);
  }
  if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ETIMEDOUT|ENETUNREACH/.test(text)) {
    return new BadGatewayException(`"${connection}" could not be reached: ${deepest}. Check the brokers' addresses, and those the brokers announce (advertised.listeners).`);
  }
  if (chain.some((item) => item.code === 'PLT_KFK_NETWORK' || item.code === 'PLT_KFK_TIMEOUT')) {
    return new BadGatewayException(`"${connection}" did not answer as expected: ${deepest}. Check that TLS and the sign-in are set as the broker needs them.`);
  }
  return new BadGatewayException(deepest);
}
