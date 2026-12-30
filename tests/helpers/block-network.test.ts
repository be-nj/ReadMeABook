/**
 * Component: Network Block Tests
 * Documentation: documentation/testing.md
 */

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import axios from 'axios';
import { describe, expect, it } from 'vitest';
import { takeBlockedHosts } from './block-network';

describe('network block', () => {
  it.each(['http://service.example/books', 'https://service.example/books', 'http://192.0.2.10:8080/'])(
    'refuses an axios request to %s and names the host',
    async (url) => {
      await expect(axios.get(url)).rejects.toThrow(/blocked in tests/);
      expect(takeBlockedHosts()).toEqual([new URL(url).hostname]);
    }
  );

  it('lets a test talk to its own local server', async () => {
    const server = http.createServer((_req, res) => res.end('ok'));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = server.address() as AddressInfo;
      expect((await axios.get(`http://127.0.0.1:${port}/`)).data).toBe('ok');
      expect((await axios.get(`http://localhost:${port}/`)).data).toBe('ok');
    } finally {
      server.close();
    }
    expect(takeBlockedHosts()).toEqual([]);
  });
});
