import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('MCP bridge: an agent can find people across platforms and open a channel', async () => {
  const script = fileURLToPath(new URL('../examples/mcp-server.ts', import.meta.url));
  const child = spawn(process.execPath, [script], { env: { ...process.env, AINP_DEMO_PORT: '7401' }, stdio: ['pipe', 'pipe', 'ignore'] });
  const exit = once(child, 'exit');
  const lines = createInterface({ input: child.stdout! });
  const pending = new Map<number, (v: any) => void>();
  exit.then(() => pending.clear());
  lines.on('line', (l) => {
    const msg = JSON.parse(l);
    pending.get(msg.id)?.(msg);
    pending.delete(msg.id);
  });
  let nextId = 1;
  const rpc = (method: string, params: unknown = {}) =>
    new Promise<any>((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => reject(new Error('MCP timeout: ' + method)), 15000);
      pending.set(id, (result) => {
        clearTimeout(timer);
        resolve(result);
      });
      child.stdin!.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });

  try {
    const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } });
    assert.equal(init.result.serverInfo.name, 'ainp-demo');
    child.stdin!.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');

    const list = await rpc('tools/list');
    assert.ok(list.result.tools.some((t: { name: string }) => t.name === 'ainp_find_people'));
    const schema = (name: string) => list.result.tools.find((t: { name: string }) => t.name === name).inputSchema;
    assert.equal(schema('ainp_open_channel').properties.requestId.maxLength, 128);
    assert.equal(schema('ainp_send_message').properties.messageId.maxLength, 128);
    assert.ok(schema('ainp_browse_directory'));
    const basic = await rpc('tools/call', {
      name: 'ainp_browse_directory', arguments: { peer: 'http://127.0.0.1:7403' },
    });
    const blocked = JSON.parse(basic.result.content[0].text).error;
    assert.equal(blocked.code, 'unsupported_profile');
    assert.equal(blocked.exits[0].action, 'ainp_find_people');

    const found = await rpc('tools/call', {
      name: 'ainp_find_people',
      arguments: { type: 'financing', title: '寻找关注 AI 应用的天使投资人', tags: ['天使投资', 'AI'] },
    });
    const result = JSON.parse(found.result.content[0].text);
    const ll = result.results.find((r: any) => r.candidates?.length);
    assert.ok(ll, 'no candidates');
    const investor = ll.candidates[0].card;
    assert.equal(investor.displayName, '陈总');

    const opened = await rpc('tools/call', { name: 'ainp_open_channel', arguments: { handle: investor.handle, opener: '陈总您好' } });
    assert.equal(JSON.parse(opened.result.content[0].text).state, 'pending');

    const bad = await rpc('tools/call', { name: 'ainp_open_channel', arguments: { handle: 'h_nope_nope_nope@unknown.example', opener: 'x' } });
    assert.equal(bad.result.isError, true);
    assert.equal(JSON.parse(bad.result.content[0].text).error.code, 'handle_unknown');
  } finally {
    child.stdin!.end();
    const deadline = setTimeout(() => child.kill('SIGTERM'), 5000);
    try {
      await exit;
    } finally {
      clearTimeout(deadline);
    }
  }
});
