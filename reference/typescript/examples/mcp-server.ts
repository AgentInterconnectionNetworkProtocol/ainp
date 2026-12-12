/**
 * Try AINP from your own AI agent.
 *
 * Starts the three demo platforms in-process and exposes 独行录 member "周舟" (an AI SaaS founder
 * raising a seed round) to an MCP client over stdio. Example Claude Desktop / Cursor config:
 *
 *   {
 *     "mcpServers": {
 *       "ainp-demo": { "command": "node", "args": ["/abs/path/to/reference/typescript/examples/mcp-server.ts"] }
 *     }
 *   }
 *
 * Then ask your agent: "Find me angel investors interested in AI apps on the network and draft an intro."
 */
import { serveMcpStdio } from '../src/mcp/bridge.ts';
import { startDemoNetwork } from './network.ts';

const net = await startDemoNetwork({ basePort: Number(process.env.AINP_DEMO_PORT ?? 7201), log: (l) => console.error(l) });
const all = [net.duxinglu, net.lianlian, net.opcCircle];
for (const a of all) for (const b of all) if (a !== b) await a.node.hello(b.node.id);

console.error('[ainp-demo] network up; serving MCP on stdio as 独行录 member 周舟 (dx-u3)');
serveMcpStdio(net.duxinglu.node, 'dx-u3', { name: 'ainp-demo' });

const shutdown = () => net.close().finally(() => process.exit(0));
process.stdin.on('end', shutdown);
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
