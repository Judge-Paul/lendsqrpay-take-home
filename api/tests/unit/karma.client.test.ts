import http from 'node:http';
import type { Socket } from 'node:net';
import { clock } from '../../src/lib/clock';

let checkKarma: (identity: string) => Promise<{ blacklisted: boolean }>;
let server: http.Server | undefined;
let blacklisted = false;
const sockets = new Set<Socket>();

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const path = decodeURIComponent(req.url ?? '');

    if (path.includes('hang@example.ng')) {
      return;
    }

    if (path.includes('ttl@example.ng')) {
      if (blacklisted) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            status: 'success',
            message: 'Successful',
            data: { karma_identity: 'ttl@example.ng', reason: 'Loan default' },
          }),
        );
      } else {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ status: 'error', message: 'Not found', data: null }));
      }
      return;
    }

    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: 'error', message: 'Not found', data: null }));
  });

  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Test server did not expose a port');
  }

  process.env.ADJUTOR_BASE_URL = `http://127.0.0.1:${address.port}/v2`;
  process.env.ADJUTOR_TIMEOUT_MS = '100';

  const karma = await import('../../src/integrations/adjutor/karma.client');
  checkKarma = karma.checkKarma;
});

afterEach(() => {
  for (const socket of sockets) {
    socket.destroy();
  }
  sockets.clear();
  clock.unfreeze();
  blacklisted = false;
});

afterAll(async () => {
  for (const socket of sockets) {
    socket.destroy();
  }
  if (server) {
    await new Promise<void>((resolve) => server?.close(() => resolve()));
  }
});

describe('Karma client resilience', () => {
  it('times out a hung Karma lookup', async () => {
    const lookup = checkKarma('hang@example.ng');
    lookup.catch(() => undefined);

    const outcome = await Promise.race([
      lookup.then(
        () => 'resolved',
        (error: unknown) => error,
      ),
      new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 750)),
    ]);

    expect(outcome).not.toBe('timeout');
    expect(outcome).not.toBe('resolved');
  });

  it('does not use a cached Karma result after one hour', async () => {
    clock.freeze(new Date('2025-01-01T00:00:00.000Z'));
    const first = await checkKarma('ttl@example.ng');
    expect(first.blacklisted).toBe(false);

    blacklisted = true;
    clock.freeze(new Date('2025-01-01T01:00:01.000Z'));
    const second = await checkKarma('ttl@example.ng');
    expect(second.blacklisted).toBe(true);
  });
});
