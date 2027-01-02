export interface RpcMessage {
  jsonrpc?: '2.0';
  id?: number | string | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string };
}

/** With the header that the Language Server Protocol puts before each message. */
export function encodeMessage(message: RpcMessage): Buffer {
  const body = Buffer.from(JSON.stringify({ ...message, jsonrpc: '2.0' }), 'utf8');
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii'), body]);
}

/** Puts messages together from the pieces in which they arrive. */
export class MessageReader {
  private chunks: Buffer[] = [];
  private size = 0;
  /** Bytes of the message that has begun, after its header. */
  private length: number | null = null;

  constructor(private readonly onMessage: (message: RpcMessage) => void) {}

  add(chunk: Buffer): void {
    this.chunks.push(chunk);
    this.size += chunk.length;
    for (;;) {
      // Joined only when there is enough, as an answer can come in hundreds of pieces.
      if (this.length !== null && this.size < this.length) return;
      const data = this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks);
      this.chunks = [data];
      if (this.length === null) {
        const end = data.indexOf('\r\n\r\n');
        if (end < 0) return;
        const length = /^Content-Length: *(\d+)/im.exec(data.toString('ascii', 0, end))?.[1];
        // Something else was written to the output: on to the next header.
        this.length = length ? Number(length) : 0;
        this.keep(data, end + 4);
        continue;
      }
      const body = data.toString('utf8', 0, this.length);
      this.keep(data, this.length);
      this.length = null;
      if (body) this.onMessage(JSON.parse(body) as RpcMessage);
    }
  }

  private keep(data: Buffer, from: number): void {
    const rest = data.subarray(from);
    this.chunks = [rest];
    this.size = rest.length;
  }
}
