import { SAMPLE_DATA } from './sample-data.ts';

/*
 * Built-in {{$name}} variables: the app makes a new value each time one is
 * filled in, so two uses in a request get two values. Names and formats are
 * Postman's.
 */

interface GeneratedVariable {
  name: string;
  description: string;
  generate: () => string;
}

/** The ones listed in the app; the rest are Postman's $random… names (sample-data.ts). */
export const GENERATED_VARIABLES: GeneratedVariable[] = [
  { name: '$guid', description: 'A random UUID (v4).', generate: () => crypto.randomUUID() },
  { name: '$timestamp', description: 'The current Unix time in seconds.', generate: () => String(Math.floor(Date.now() / 1000)) },
  { name: '$isoTimestamp', description: 'The current time in ISO 8601 (UTC).', generate: () => new Date().toISOString() },
  { name: '$randomInt', description: 'A random whole number from 0 to 1000.', generate: () => String(Math.floor(Math.random() * 1001)) },
];

const sample = ([key, generate]: [string, () => string]): GeneratedVariable => ({
  name: `$random${key}`,
  // "FirstName": "Random first name."
  description: `Random ${key.replace(/([a-z])(?=[A-Z])/g, '$1 ').replace(/\b[A-Z](?=[a-z])/g, (letter) => letter.toLowerCase())}, as in Postman.`,
  generate,
});

const BY_NAME = new Map([...GENERATED_VARIABLES, ...Object.entries(SAMPLE_DATA).map(sample)].map((variable) => [variable.name, variable]));

export const generatedVariable = (name: string): GeneratedVariable | undefined => BY_NAME.get(name);

/** Replaces the built-in variables of a text with new values. */
export const fillGenerated = (text: string): string =>
  text.includes('{{') ? text.replace(/\{\{\s*(\$\w+)\s*\}\}/g, (match, name: string) => BY_NAME.get(name)?.generate() ?? match) : text;
