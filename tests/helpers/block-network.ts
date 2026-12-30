/**
 * Component: Network Block for Tests
 * Documentation: documentation/testing.md
 *
 * Refuses every TCP connection that leaves this machine, whichever client opens it (axios,
 * http, undici). Loopback stays open for tests that start their own server. Code under test
 * often catches a failed request and retries, so an attempt also fails the test it was made in.
 */

import net from 'node:net';

const INSTALLED = Symbol.for('readmeabook.tests.network-block');
const LOOPBACK = /^(localhost|127(\.\d+){3}|::1|\[::1\]|::ffff:127(\.\d+){3})$/i;

type Connect = typeof net.Socket.prototype.connect;
const registry = globalThis as typeof globalThis & { [INSTALLED]?: string[] };

/** The host a connect() call goes to; undefined for a local socket path */
function targetOf(args: unknown[]): string | undefined {
  // net.createConnection hands over its normalized arguments as one array
  const [first, second] = Array.isArray(args[0]) ? (args[0] as unknown[]) : args;
  if (first && typeof first === 'object') {
    const { path, host, port } = first as { path?: string; host?: string; port?: number };
    return path && port === undefined ? undefined : host || 'localhost';
  }
  if (typeof first === 'string' && !/^\d+$/.test(first)) return undefined;
  return typeof second === 'string' ? second : 'localhost';
}

export function blockNetwork(): void {
  if (registry[INSTALLED]) return;
  const attempts: string[] = (registry[INSTALLED] = []);
  const connect = net.Socket.prototype.connect as (...args: unknown[]) => net.Socket;
  net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
    const host = targetOf(args);
    if (host === undefined || LOOPBACK.test(host)) return connect.apply(this, args);
    attempts.push(host);
    process.nextTick(() => this.destroy(new Error(`Network access to ${host} is blocked in tests: mock the request`)));
    return this;
  } as Connect;
}

/** Hosts tried since the last call */
export function takeBlockedHosts(): string[] {
  return [...new Set(registry[INSTALLED]?.splice(0))];
}
