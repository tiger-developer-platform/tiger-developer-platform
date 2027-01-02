import * as net from 'node:net';

const HOST = '127.0.0.1';

/** Whether something accepts connections there. */
export function isOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: HOST, port });
    const done = (open: boolean) => {
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(1000, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

/** Opens the port for a moment; gives its number, or null when that is not possible. 0: any. */
const tryPort = (port: number) =>
  new Promise<number | null>((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(null));
    server.listen({ host: HOST, port, exclusive: true }, () => {
      const { port: opened } = server.address() as net.AddressInfo;
      server.close(() => resolve(opened));
    });
  });

/** A program that listens on all addresses does not always keep 127.0.0.1 from being opened, so both are tried. */
export const isFree = async (port: number) => !(await isOpen(port)) && (await tryPort(port)) !== null;

export async function freePort(): Promise<number> {
  const port = await tryPort(0);
  if (port === null) throw new Error('There is no free port on this computer.');
  return port;
}

/** The first free port from `start` on, leaving out the `taken` ones. */
export async function freePortFrom(start: number, taken: ReadonlySet<number>): Promise<number> {
  for (let port = start; port < start + 50 && port <= 65535; port++) if (!taken.has(port) && (await isFree(port))) return port;
  return start;
}
