/** Spin up a small local AINP network: 独行录 (demo), AgentMe (连连AI) (demo) and a tiny OPC community. */
import type { Server } from 'node:http';
import { AinpNode } from '../src/node/node.ts';
import { DemoPlatform } from './demo-platform.ts';
import { duxingluMembers, agentMeMembers, opcCircleMembers } from './members.ts';

export interface DemoNetwork {
  duxinglu: { node: AinpNode; platform: DemoPlatform };
  agentMe: { node: AinpNode; platform: DemoPlatform };
  opcCircle: { node: AinpNode; platform: DemoPlatform };
  close(): Promise<void>;
}

export async function startDemoNetwork(opts: { basePort?: number; fetch?: typeof fetch; log?: (line: string) => void } = {}): Promise<DemoNetwork> {
  const base = opts.basePort ?? 7101;
  const log = opts.log ?? (process.env.AINP_DEBUG ? (l: string) => console.error(l) : undefined);
  const servers: Server[] = [];

  const make = async (port: number, name: string, platform: DemoPlatform, extra: Partial<ConstructorParameters<typeof AinpNode>[0]> = {}) => {
    const node = new AinpNode({
      node: `http://127.0.0.1:${port}`,
      name,
      handleSecret: `demo-secret-${name}`,
      adapter: platform,
      allowInsecureLocalhost: true,
      locales: ['zh-CN', 'en'],
      policy: { channelAcceptance: platform.acceptance },
      logger: log,
      fetch: opts.fetch,
      ...extra,
    });
    servers.push(await node.listen(port));
    return { node, platform };
  };

  async function close() {
    await Promise.all(servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  }

  try {
    // 独行录 opens chats immediately (like its contact_need → conversationId); AgentMe (连连AI) asks the member first.
    const duxinglu = await make(base, '独行录 (demo)', new DemoPlatform('独行录', duxingluMembers, 'auto'), {
      description: '一人公司的发现网络 · The discovery network for one-person companies',
      homepage: 'https://opcmenu.com',
    });
    const agentMe = await make(base + 1, 'AgentMe (连连AI) · demo', new DemoPlatform('AgentMe (连连AI)', agentMeMembers, 'member_consent'), {
      homepage: 'https://agent-me.cn',
      endpoint: `http://127.0.0.1:${base + 1}/api/ainp/v1`,
      description: '连接一切 · Connecting founders, OPCs and investors',
    });
    const opcCircle = await make(base + 2, 'OPC 圈 (demo)', new DemoPlatform('OPC 圈', opcCircleMembers, 'auto'), {
      profiles: ['core', 'intent', 'channel'], // a minimal node: no directory, no feedback
    });

    return { duxinglu, agentMe, opcCircle, close };
  } catch (error) {
    await close();
    throw error;
  }
}
