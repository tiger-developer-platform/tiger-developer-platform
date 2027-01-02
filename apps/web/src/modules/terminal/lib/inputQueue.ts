/** Largest piece sent at once; a long paste becomes several. */
const LIMIT = 100_000;

/**
 * Sends what is typed one request at a time, as requests side by side could
 * arrive in another order. What is typed meanwhile goes together in the next one.
 */
export function inputQueue(send: (data: string) => Promise<void>, limit = LIMIT): (data: string) => void {
  let waiting = '';
  let sending = false;
  const run = async () => {
    sending = true;
    while (waiting) {
      let end = Math.min(limit, waiting.length);
      // Not between the two halves of a character such as an emoji.
      if (end < waiting.length && /[\uD800-\uDBFF]/.test(waiting[end - 1])) end += 1;
      const piece = waiting.slice(0, end);
      waiting = waiting.slice(end);
      try {
        await send(piece);
      } catch {
        // The terminal is closed: the rest has nowhere to go either.
        waiting = '';
      }
    }
    sending = false;
  };
  return (data) => {
    waiting += data;
    if (!sending) void run();
  };
}
