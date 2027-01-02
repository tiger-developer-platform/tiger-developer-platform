import { BadRequestException } from '@nestjs/common';
import type { ServerSettingField, ServerSettings } from '@tiger-developer-platform/contracts';

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

/**
 * The settings of a server from what the form sent: every field has a valid value.
 * `before`: the values of a saved server, which secrets and fixed fields keep.
 */
export function parseSettings(fields: ServerSettingField[], input: ServerSettings, before: ServerSettings | null): ServerSettings {
  const unknown = Object.keys(input).find((name) => !fields.some((field) => field.name === name));
  if (unknown !== undefined) throw new BadRequestException(`There is no setting "${unknown}".`);
  return Object.fromEntries(fields.map((field) => [field.name, before && field.fixed && Object.hasOwn(before, field.name) ? before[field.name] : valueOf(field, input[field.name], before?.[field.name])]));
}

function valueOf(field: ServerSettingField, value: unknown, before: unknown): string | number | boolean {
  const invalid = (why: string) => new BadRequestException(`${field.label}: ${why}`);
  if (field.kind === 'secret') {
    if (value === undefined) return typeof before === 'string' ? before : '';
    if (typeof value !== 'string' || value.length > field.maxLength || CONTROL.test(value)) throw invalid('this value cannot be used.');
    return value;
  }
  if (value === undefined) return field.default;
  if (field.kind === 'number') {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < field.min || value > field.max) throw invalid(`enter a number from ${field.min} to ${field.max}.`);
    return value;
  }
  if (field.kind === 'toggle') {
    if (typeof value !== 'boolean') throw invalid('choose on or off.');
    return value;
  }
  if (typeof value !== 'string' || value.length > field.maxLength || CONTROL.test(value)) throw invalid('this text cannot be used.');
  if (field.required && !value.trim()) throw invalid('enter a value.');
  return value.trim();
}

/** The user's own configuration lines, `name = value`; refuses names the app has to set itself. */
export function checkExtra(extra: string, reserved: string[]): void {
  for (const line of extra.split(/\r?\n/)) {
    const name = /^\s*([^#!=:\s][^=:\s]*)/.exec(line)?.[1];
    if (name && reserved.includes(name.toLowerCase())) throw new BadRequestException(`"${name}" cannot be set here: the app sets it itself.`);
  }
}
