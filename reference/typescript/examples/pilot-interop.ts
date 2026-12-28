/**
 * Run with "npm run --silent pilot". See docs/pilot.zh-CN.md before setting AINP_PEER_URL.
 * Local mode binds only to ephemeral loopback ports and uses no environment credentials.
 */
import { pathToFileURL } from 'node:url';
import { Report } from './pilot/common.ts';
import { runLocal } from './pilot/local.ts';
import { runRemote, type RemoteIO } from './pilot/remote.ts';

export async function runPilot(env: NodeJS.ProcessEnv = {}, io: RemoteIO = {}) {
  const remote = env.AINP_PEER_URL !== undefined || env.AINP_PEER_ENDPOINT !== undefined || env.AINP_NODE_URL !== undefined;
  const report = new Report(remote ? 'remote' : 'local');
  try {
    if (remote) await runRemote(report, env, io);
    else await runLocal(report);
  } catch {
    if (!report.checks.some((item) => item.status === 'fail')) {
      report.checks.push({ name: 'pilot', status: 'fail', reason: 'unexpected_failure' });
    }
  }
  return report.result();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== '--local')) {
    console.log(JSON.stringify({ ok: false, checks: [{ name: 'arguments', status: 'fail', reason: 'unsupported_arguments' }] }));
    process.exitCode = 1;
  } else {
    const result = await runPilot(args[0] === '--local' ? {} : process.env);
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
  }
}
