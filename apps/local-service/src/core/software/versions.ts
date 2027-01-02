/** Compares version numbers such as 4.10.0 and 4.9.1. */
export function compareVersions(a: string, b: string): number {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const difference = (left[i] ?? 0) - (right[i] ?? 0);
    if (difference) return difference;
  }
  return 0;
}

export const newestFirst = (versions: Iterable<string>): string[] => [...new Set(versions)].sort((a, b) => compareVersions(b, a));
