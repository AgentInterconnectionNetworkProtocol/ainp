/** Long-running AINP Basic sandbox. Run with --local for a loopback-only disposable node. */
import { PilotError } from './pilot/common.ts';
import { startSandbox } from './sandbox/server.ts';

function log(event: object) {
  console.log(JSON.stringify(event));
}

try {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== '--local')) throw new PilotError('unsupported_arguments');
  const local = args[0] === '--local';
  const sandbox = await startSandbox(process.env, {
    local, record: (result) => log({ event: 'callback', ...result }),
  });
  const { node, endpoint, profiles, policy } = sandbox.node.manifest();
  log({ event: 'listening', mode: local ? 'loopback' : 'proxy', listen: sandbox.origin, node, endpoint, profiles, policy });
  process.on('SIGHUP', () => {
    sandbox.reload().then(
      (count) => log({ event: 'admission', status: 'updated', count }),
      () => log({ event: 'admission', status: 'rejected' }),
    );
  });
  const stop = () => sandbox.close().then(
    () => log({ event: 'stopped' }),
    () => { process.exitCode = 1; },
  );
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
} catch (err) {
  log({ event: 'startup', status: 'fail', reason: err instanceof PilotError ? err.reason : 'invalid_settings_or_port' });
  process.exitCode = 1;
}
