import { BadRequestException } from '@nestjs/common';
import type { CreateMessagingDestinationPayload } from '@tiger-developer-platform/contracts';

export interface NewTopic {
  name: string;
  /** Left out: as the broker is set up. */
  partitions?: number;
  replicas?: number;
  configs: Array<{ name: string; value: string }>;
}

/** Checks a new topic as far as that is possible without the broker, which checks the settings. */
export function parseNewTopic({ name, partitions, replicas, properties }: CreateMessagingDestinationPayload): NewTopic {
  if (!/^[\w.-]{1,249}$/.test(name) || name === '.' || name === '..') throw new BadRequestException('A topic name has up to 249 letters (a to z), digits, dots, hyphens and underscores.');
  const configs = properties.map((property) => ({ name: property.name.trim(), value: property.value.trim() }));
  for (const [index, config] of configs.entries()) {
    if (!/^[\w.-]+$/.test(config.name)) throw new BadRequestException(`"${config.name}" is not the name of a topic setting.`);
    if (configs.findIndex((other) => other.name === config.name) !== index) throw new BadRequestException(`The setting ${config.name} is there twice.`);
  }
  return { name, ...(partitions === null ? {} : { partitions }), ...(replicas === null ? {} : { replicas }), configs };
}
