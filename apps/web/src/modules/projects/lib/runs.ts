import type { RunConfiguration, RunConfigurationPayload, RunType } from '@tiger-developer-platform/contracts';

/** "com.example.Outer$Main" → "Main". */
export const shortTarget = (target: string) => target.split(/[.$/\\]/).pop() || target;

/** A name that no other configuration of the project has. */
export function freeName(name: string, taken: RunConfiguration[]): string {
  const names = new Set(taken.map((item) => item.name));
  for (let number = 1; ; number++) {
    const candidate = number === 1 ? name : `${name} (${number})`;
    if (!names.has(candidate)) return candidate;
  }
}

export const targetField = (type: RunType) => type.fields.find((field) => field.kind === 'target')?.name ?? '';

export const newConfiguration = (projectId: string, type: RunType, name: string, target = ''): RunConfigurationPayload => ({
  projectId,
  type: type.id,
  name,
  settings: Object.fromEntries(type.fields.map((field) => [field.name, field.kind === 'target' ? target : ''])),
  args: '',
  workingDirectory: '',
  env: [],
  envFile: '',
});

/** Variables pasted as lines NAME=value, or separated by ";" as IntelliJ IDEA copies them. Null for anything else. */
export function pastedVariables(text: string): Array<{ name: string; value: string }> | null {
  const parts = (/\r?\n/.test(text.trim()) ? text.split(/\r?\n/) : text.split(/;(?=[^;=\s]+=)/)).map((part) => part.trim()).filter((part) => part && !part.startsWith('#'));
  const pairs = parts.map((part) => /^(?:export\s+)?([^\s=]+)\s*=\s*(.*)$/.exec(part));
  if (pairs.length === 0 || pairs.some((pair) => !pair)) return null;
  return pairs.map((pair) => ({ name: pair![1], value: pair![2].replace(/^(["'])(.*)\1$/, '$2').replace(/;$/, '') }));
}
