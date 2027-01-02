/** About the scrollback of a page that loads again. */
const LIMIT = 1_000_000;

/** The last output of a terminal. */
export class OutputHistory {
  private chunks: string[] = [];
  private size = 0;

  constructor(private readonly limit = LIMIT) {}

  add(data: string): void {
    this.chunks.push(data);
    this.size += data.length;
    // Not on every piece, which would join them each time.
    if (this.size > this.limit * 2) this.trim();
  }

  text(): string {
    this.trim();
    return this.chunks.join('');
  }

  private trim(): void {
    const text = this.chunks.join('');
    if (text.length <= this.limit) {
      this.chunks = [text];
      return;
    }
    // From the start of a line, as a cut inside a color code or a letter would show.
    const from = text.length - this.limit;
    const line = text.indexOf('\n', from);
    const rest = text.slice(line === -1 ? from : line + 1);
    this.chunks = [rest];
    this.size = rest.length;
  }
}
