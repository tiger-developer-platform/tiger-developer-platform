import { PayloadTooLargeException } from '@nestjs/common';
import type { Request } from 'express';

/** Reads the request body (raw bytes); stops when the limit is exceeded. */
export function readBody(request: Request, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;

    request.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        reject(new PayloadTooLargeException(`The file is larger than ${Math.floor(limit / (1024 * 1024))} MB.`));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks)));
    request.on('error', reject);
  });
}
