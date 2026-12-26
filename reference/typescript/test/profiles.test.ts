import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DemoPlatform } from '../examples/demo-platform.ts';
import {
  AinpError, AinpNode, ainpTools, listAinpTools, type AinpNodeOptions, type HelloResponse,
} from '../src/index.ts';

const basic = { core: '0.1', intent: '0.1', channel: '0.1' };
const event = { type: 'channel.replied' as const, at: new Date().toISOString() };
const draft = { type: 'service', title: 'Website' };

function makeNode(node: string, profiles?: AinpNodeOptions['profiles'], transport?: typeof fetch) {
  return new AinpNode({
    node, profiles, name: 'Test', handleSecret: 'test', fetch: transport, allowInsecureLocalhost: true,
    adapter: new DemoPlatform('Test', [{ id: 'user', discoverable: true, card: { displayName: 'Test' } }]),
  });
}

test('two Basic nodes enforce the intersection in both directions, including direct MCP calls', async (t) => {
  let calls = 0;
  const transport: typeof fetch = async (url, init) => { calls++; return fetch(url, init); };
  const profiles: AinpNodeOptions['profiles'] = ['core', 'intent', 'channel'];
  const a = makeNode('http://127.0.0.1:7881', profiles, transport);
  const b = makeNode('http://127.0.0.1:7882', profiles, transport);
  for (const [node, port] of [[a, 7881], [b, 7882]] as const) {
    const server = await node.listen(port);
    t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  }
  assert.deepEqual((await a.hello(b.id)).profiles, basic);
  const before = calls;
  for (const [home, peer] of [[a, b], [b, a]] as const) {
    const tools = ainpTools(home, 'user');
    const listed = await listAinpTools(tools);
    assert.ok(!listed.some((tool) => tool.name === 'ainp_browse_directory'));
    assert.ok(listed.some((tool) => tool.name === 'ainp_find_people'));
    const browse = tools.find((tool) => tool.name === 'ainp_browse_directory')!;
    await assert.rejects(browse.run({ peer: peer.id }), (err) =>
      err instanceof AinpError && err.code === 'unsupported_profile' && err.exits?.[0]?.action === 'ainp_find_people');
    await assert.rejects(home.searchDirectory(peer.id), { code: 'unsupported_profile' });
    await assert.rejects(home.sendFeedback(peer.id, [event]), { code: 'unsupported_profile' });
  }
  assert.equal(calls, before);
  assert.deepEqual((await a.submitIntent(b.id, 'user', draft)).candidates, []);
});

test('a restricted handshake overrides the advertised manifest, including fan-out and live MCP tools/list', async () => {
  const remote = makeNode('https://host.example');
  let agreed: HelloResponse['profiles'] = { core: '0.1', channel: '0.1' };
  let calls = 0;
  const home = makeNode('https://home.example', undefined, async (url) => {
    calls++;
    if (String(url).endsWith('/hello')) return Response.json({ node: remote.id, profiles: agreed, status: 'accepted' });
    return Response.json(remote.manifest());
  });
  const tools = ainpTools(home, 'user');
  const canBrowse = async () => (await listAinpTools(tools)).some((tool) => tool.name === 'ainp_browse_directory');
  assert.equal(await canBrowse(), false);
  await home.hello(remote.id);
  const before = calls;
  assert.equal(await canBrowse(), false);
  const peers = await tools.find((tool) => tool.name === 'ainp_list_peers')!.run({}) as { profiles: unknown }[];
  assert.deepEqual(peers[0]?.profiles, agreed);
  await assert.rejects(home.submitIntent(remote.id, 'user', draft), { code: 'unsupported_profile' });
  await assert.rejects(home.searchDirectory(remote.id), { code: 'unsupported_profile' });
  await assert.rejects(home.sendFeedback(remote.id, [event]), { code: 'unsupported_profile' });
  assert.deepEqual((await home.broadcastIntent('user', draft)).results, []);
  const explicit = await home.broadcastIntent('user', draft, { peers: [remote.id] });
  assert.equal(explicit.results[0]?.error?.code, 'unsupported_profile');
  assert.equal(calls, before);
  agreed = { ...basic, directory: '0.1' };
  await home.hello(remote.id);
  assert.equal(await canBrowse(), true);
  await home.store.savePeer({ ...(await home.store.getPeer(remote.id))!, status: 'rejected' });
  assert.equal(await canBrowse(), false);
  await assert.rejects(home.searchDirectory(remote.id), { code: 'peer_not_allowed' });
});

test('a Basic node cannot gain optional capabilities from a full peer', async () => {
  const peer = makeNode('https://host.example');
  const manifest = peer.manifest();
  let calls = 0;
  const home = makeNode('https://home.example', ['core', 'intent', 'channel'], async (url) => {
    calls++;
    if (String(url).endsWith('/hello')) return Response.json({ node: peer.id, profiles: manifest.profiles, status: 'accepted' });
    return Response.json(manifest);
  });
  assert.deepEqual((await home.hello(peer.id)).profiles, basic);
  const before = calls;
  await assert.rejects(home.searchDirectory(peer.id), { code: 'unsupported_profile' });
  await assert.rejects(home.sendFeedback(peer.id, [event]), { code: 'unsupported_profile' });
  assert.equal(calls, before);
});

test('pilot Stage 1 works in both directions with only Basic, allowlists and member consent', async (t) => {
  async function start(port: number, partner: number) {
    const address = (p: number) => 'http://127.0.0.1:' + p;
    const adapter = new DemoPlatform('Pilot', [
      { id: 'member', discoverable: true, card: { displayName: 'Pilot member', canOffer: 'Website' } },
    ]);
    const node = new AinpNode({
      name: 'Pilot', node: address(port), handleSecret: 'test-' + port, adapter, allowInsecureLocalhost: true,
      profiles: ['core', 'intent', 'channel'], policy: { peering: 'allowlist', channelAcceptance: 'member_consent' },
      acceptPeer: (manifest) => manifest.node === address(partner),
    });
    const server = await node.listen(port);
    t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
    return { node, adapter };
  }
  const a = await start(7883, 7884);
  const b = await start(7884, 7883);
  for (const [origin, host] of [[a, b], [b, a]] as const) {
    const { status, profiles } = await origin.node.hello(host.node.id);
    assert.equal(status, 'accepted');
    assert.deepEqual(profiles, basic);
    const { intent, candidates } = await origin.node.submitIntent(host.node.id, 'member', { ...draft, visibility: 'broadcast' });
    assert.equal(host.adapter.externalFeed.length, 1);
    const ch = await origin.node.openChannel('member', candidates[0]!.card.handle, 'Hello', { intentId: intent.id });
    assert.equal(ch.state, 'pending');
    await assert.rejects(origin.node.sendMessage(ch.id, 'member', 'Too early'), { code: 'channel_not_open' });
    await host.node.sendMessage(ch.id, 'member', 'Yes');
    assert.equal(await origin.node.withdrawIntent(host.node.id, intent.id), true);
    assert.equal(host.adapter.externalFeed.length, 0);
    await origin.node.sendMessage(ch.id, 'member', 'Thanks');
    assert.equal((await host.node.messages(ch.id, 'member')).length, 3);
    assert.equal((await origin.node.peerStats())[0]?.replyRate, 1);
    await origin.node.closeChannel(ch.id, 'member');
    assert.equal((await host.node.store.getChannel(ch.id))?.state, 'closed');
  }
});
