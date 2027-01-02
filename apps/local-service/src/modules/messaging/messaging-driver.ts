import type {
  CreateMessagingDestinationPayload,
  KafkaSettings,
  MessagingCapabilities,
  MessagingDestination,
  MessagingDestinationDetail,
  MessagingGroup,
  MessagingMessage,
  MessagingSecrets,
  MessagingServerInfo,
  MessagingSystem,
  MessagingTailEvent,
  ReadMessagesPayload,
  ReadMessagesResult,
  SendMessagesPayload,
  SendMessagesResult,
  TailMessagesPayload,
} from '@tiger-developer-platform/contracts';

/** What a driver needs to reach a broker. */
export interface MessagingTarget<Settings = KafkaSettings> {
  name: string;
  settings: Settings;
  secrets: MessagingSecrets;
}

/**
 * One messaging system. The service, the API and the screens know only this;
 * a new system adds its driver to `MESSAGING_DRIVERS` (messaging-feature.module.ts).
 *
 * Looking at messages must leave the broker as it is: no message is consumed and
 * no application's position moves. Where a system cannot do that, `readWarning`
 * of its capabilities says what changes. Errors a user can act on are thrown as
 * HttpExceptions with a readable message.
 */
export interface MessagingDriver {
  readonly system: MessagingSystem;
  readonly capabilities: MessagingCapabilities;
  /** Names of the secrets its connections can have. */
  readonly secretNames: string[];
  /** Checks settings that came from outside and returns them complete; throws a BadRequestException. */
  parseSettings(input: unknown): KafkaSettings;
  test(target: MessagingTarget): Promise<MessagingServerInfo>;
  destinations(target: MessagingTarget): Promise<MessagingDestination[]>;
  destination(target: MessagingTarget, name: string): Promise<MessagingDestinationDetail>;
  /** Makes a topic or queue, and returns when it can be used. Needed only with the `create` capability. */
  create?(target: MessagingTarget, payload: CreateMessagingDestinationPayload): Promise<void>;
  /** With `destination`, only the groups that read it. Needed only with the `groups` capability. */
  groups?(target: MessagingTarget, destination?: string): Promise<MessagingGroup[]>;
  read(target: MessagingTarget, query: ReadMessagesPayload, signal: AbortSignal): Promise<ReadMessagesResult>;
  /** The whole message, whatever its size. */
  message(target: MessagingTarget, destination: string, id: string): Promise<MessagingMessage>;
  /** Passes on new messages until the signal is aborted. */
  tail(target: MessagingTarget, query: TailMessagesPayload, emit: (event: MessagingTailEvent) => void, signal: AbortSignal): Promise<void>;
  send(target: MessagingTarget, payload: SendMessagesPayload): Promise<SendMessagesResult>;
}

/** Injection token of the list of drivers. */
export const MESSAGING_DRIVERS = Symbol('MESSAGING_DRIVERS');
