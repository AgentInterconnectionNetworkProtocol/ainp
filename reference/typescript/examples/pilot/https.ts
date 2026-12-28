/**
 * Outbound HTTP boundary for the standalone test tools. Keep the URL host for
 * certificate verification, and supply only checked addresses to the socket.
 * Operators should also enforce egress restrictions outside the process.
 */
import { lookup } from 'node:dns';
import { request } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

const nonPublic = new BlockList();
for (const [network, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) nonPublic.addSubnet(network, bits);
const unicast = new BlockList();
unicast.addSubnet('2000::', 3, 'ipv6');
for (const [network, bits] of [
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20],
] as const) nonPublic.addSubnet(network, bits, 'ipv6');

export function publicAddress(address: string): boolean {
  if (isIP(address) === 4) return !nonPublic.check(address);
  return isIP(address) === 6 && unicast.check(address, 'ipv6') && !nonPublic.check(address, 'ipv6');
}

const checkedLookup: LookupFunction = (host, options, done) => {
  lookup(host, { ...options, all: true }, (error, records) => {
    if (error || !records?.length || records.some((r) => !publicAddress(r.address))) {
      done(new Error('unavailable test destination'), '');
    } else if (options.all) {
      done(null, records);
    } else {
      done(null, records[0]!.address, records[0]!.family);
    }
  });
};

/** Narrow fetch implementation for AinpClient's HTTPS JSON requests only. */
export const publicHttps: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (url.protocol !== 'https:' || url.username || url.password || url.hash ||
      (isIP(host) && !publicAddress(host)) || (init?.body != null && typeof init.body !== 'string')) {
    throw new Error('unavailable test destination');
  }
  return new Promise<Response>((resolve, reject) => {
    const fail = () => reject(new Error('test endpoint unavailable'));
    const req = request(url, {
      method: init?.method ?? 'GET', headers: Object.fromEntries(new Headers(init?.headers)),
      lookup: checkedLookup, agent: false, rejectUnauthorized: true, signal: init?.signal ?? AbortSignal.timeout(10_000),
    }, (res) => {
      const status = res.statusCode ?? 0;
      if (status < 200 || status >= 600 || (status >= 300 && status < 400) ||
          (res.headers['content-encoding'] && res.headers['content-encoding'] !== 'identity')) {
        res.destroy();
        return fail();
      }
      let size = 0;
      const chunks: Buffer[] = [];
      res.on('error', fail);
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > 256 * 1024) {
          res.destroy();
          fail();
        } else chunks.push(chunk);
      });
      res.on('end', () => {
        if (!res.complete) return fail();
        const body = status === 204 || status === 205 ? null : Buffer.concat(chunks);
        resolve(new Response(body, { status }));
      });
    });
    req.on('error', fail);
    req.end(init?.body ?? undefined);
  });
};
