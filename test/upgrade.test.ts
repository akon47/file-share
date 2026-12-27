import { spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// The real server process: a request target that is not a valid URL once took it down.
let server: ChildProcess;
let port = 0;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

function upgrade(target: string): Promise<string> {
  return new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1');
    let answer = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      answer += chunk;
      socket.end();
    });
    socket.on('error', () => undefined);
    socket.on('close', () => resolve(answer.split('\r\n', 1)[0] ?? ''));
    socket.write(
      `GET ${target} HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n` +
        'Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n',
    );
  });
}

async function healthy(): Promise<boolean> {
  try {
    return (await fetch(`http://127.0.0.1:${port}/healthz`)).ok;
  } catch {
    return false;
  }
}

beforeAll(async () => {
  port = await freePort();
  server = spawn(process.execPath, ['--import', 'tsx', path.resolve('src/server/index.ts')], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' },
    stdio: 'ignore',
  });
  await vi.waitUntil(healthy, { timeout: 25_000, interval: 100 });
}, 30_000);

afterAll(() => {
  server.kill();
});

describe('websocket upgrade', () => {
  it('refuses request targets that are not URLs and keeps running', async () => {
    for (const target of ['//', 'http://[', '/nope', '/ws/..//']) {
      expect(await upgrade(target)).toBe('HTTP/1.1 404 Not Found');
    }
    expect(server.exitCode).toBeNull();
    expect(await healthy()).toBe(true);
  });

  it('still accepts the socket path, with or without a query', async () => {
    expect(await upgrade('/ws')).toBe('HTTP/1.1 101 Switching Protocols');
    expect(await upgrade('/ws?x=1')).toBe('HTTP/1.1 101 Switching Protocols');
  });
});
