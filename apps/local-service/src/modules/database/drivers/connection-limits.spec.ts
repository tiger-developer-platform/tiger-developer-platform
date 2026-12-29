import { connectionShares } from './connection-limits';

const shares = (maxConnections?: number | null) => connectionShares({ options_json: JSON.stringify({ maxConnections }) });

describe('connectionShares', () => {
  it('has no limit for migrations by default', () => {
    for (const none of [undefined, null]) expect(shares(none)).toEqual({ pool: 5, dedicated: 3, monitor: 1, migrations: Infinity });
  });

  it('never opens more than the limit, and leaves room for a reader and a writer', () => {
    for (let most = 5; most <= 40; most++) {
      const { pool, dedicated, monitor, migrations } = shares(most);
      expect(pool + monitor + migrations).toBe(most);
      expect(migrations).toBeGreaterThanOrEqual(2);
      expect(dedicated).toBeGreaterThanOrEqual(1);
      expect(dedicated).toBeLessThan(pool);
    }
    expect(shares(10)).toEqual({ pool: 5, dedicated: 3, monitor: 1, migrations: 4 });
  });
});
