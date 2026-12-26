import assert from 'node:assert/strict';
import { it } from 'node:test';

import { applySettings, collectSettings } from './settings.ts';

const memory = (entries: Record<string, string>) => {
  const map = new Map(Object.entries(entries));
  return { map, getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => void map.set(key, value), removeItem: (key: string) => void map.delete(key) };
};

it('takes the settings into a backup and puts them back, nothing else', () => {
  const from = memory({ 'tiger.settings': '{"theme":"light"}', 'tiger.http.history': '[{"token":"x"}]', 'tiger.workspace': '{}', 'tiger.layout': 'broken' });
  const settings = collectSettings(from);
  assert.deepEqual(settings, { 'tiger.settings': { theme: 'light' } });

  const to = memory({ 'tiger.settings': '{"theme":"dark"}', 'tiger.chat.model': '"m"', 'tiger.workspace': '{"tabs":[]}' });
  applySettings({ ...settings, 'other.key': 1 }, to);
  assert.deepEqual(Object.fromEntries(to.map), { 'tiger.settings': '{"theme":"light"}', 'tiger.workspace': '{"tabs":[]}' });
});
