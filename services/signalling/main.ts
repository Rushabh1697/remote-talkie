import {
  DEFAULT_HOST,
  DEFAULT_PORT,
  SignallingConfigError,
  createSignallingServer,
} from './server.ts';

function parseAllowInsecureLocalhost(raw: string | undefined): boolean {
  if (raw === undefined || raw === 'false') return false;
  if (raw === 'true') return true;
  throw new SignallingConfigError(
    'INVALID_OPTION',
    'ALLOW_INSECURE_LOCALHOST must be true or false when set',
  );
}

function parsePort(raw: string | undefined): number {
  if (raw === undefined || raw === '') return DEFAULT_PORT;
  if (!/^\d+$/.test(raw)) {
    throw new SignallingConfigError('INVALID_PORT', 'PORT must be an integer between 0 and 65535');
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0 || value > 65535) {
    throw new SignallingConfigError('INVALID_PORT', 'PORT must be an integer between 0 and 65535');
  }
  return value;
}

async function main(): Promise<void> {
  const publicOrigin = process.env.PUBLIC_ORIGIN ?? '';
  const allowInsecureLocalhost = parseAllowInsecureLocalhost(process.env.ALLOW_INSECURE_LOCALHOST);
  const host = process.env.HOST ?? DEFAULT_HOST;
  const port = parsePort(process.env.PORT);
  const receiverAssets = process.argv.includes('--receiver') ? new Map(await Promise.all(
    [
      ['/', 'apps/receiver/index.html', 'text/html'],
      ['/receiver.css', 'apps/receiver/receiver.css', 'text/css'],
      ['/receiver.js', 'dist/receiver.js', 'text/javascript'],
    ].map(async ([path, file, mime]) => [
      path,
      { body: await readFile(new URL('../../' + file, import.meta.url), 'utf8'), contentType: mime + '; charset=utf-8' },
    ] as const),
  )) : undefined;

  const server = createSignallingServer({
    publicOrigin,
    allowInsecureLocalhost,
    host,
    port,
    receiverAssets,
  });

  const boundPort = await server.listen();
  process.stdout.write(`Signalling server listening on http://${host}:${boundPort}/v1/signal\n`);

  let stopping = false;
  const shutdown = (): void => {
    if (stopping) return;
    stopping = true;
    server
      .close()
      .then(() => {
        process.exitCode = 0;
      })
      .catch(() => {
        process.stderr.write('Signalling server shutdown failed\n');
        process.exitCode = 1;
      });
  };

  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

main().catch(err => {
  if (err instanceof SignallingConfigError) {
    process.stderr.write(`Configuration error (${err.code}): ${err.message}\n`);
  } else {
    process.stderr.write('Signalling server failed to start\n');
  }
  process.exitCode = 1;
});
import { readFile } from 'node:fs/promises';
