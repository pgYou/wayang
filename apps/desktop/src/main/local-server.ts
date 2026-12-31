import { utilityProcess, type UtilityProcess } from 'electron';
import { messagePortToStreams, type MessagePortLike } from '@wayang-ai/protocol/rpc/message-port';
import { CONFIG_OBJECT_ENV } from '../shared/config-env';
import { createLineSplitter } from './log-lines';
import { join } from 'node:path';
import type { WayangConfig } from '@wayang-ai/protocol';
import { METHOD } from '@wayang-ai/protocol/rpc/protocol';
import type { MainLogger } from './logger';
import type { HostSessionOptions, ServerWiring } from './server-process-host';

/**
 * Electron's message direction is asymmetric: parent→child delivers
 * MessageEvent-shaped events, but child→parent (UtilityProcess 'message')
 * delivers the payload directly. The port adapter speaks the MessageEvent
 * shape, so translate here — protocol stays shape-agnostic.
 */
function asMessagePort(child: UtilityProcess): MessagePortLike {
  const shims = new Map<(event: { data: unknown }) => void, (message: unknown) => void>();
  return {
    postMessage: (data) => child.postMessage(data),
    addListener: (event, listener) => {
      const shim = (message: unknown): void => listener({ data: message });
      shims.set(listener, shim);
      child.addListener(event, shim);
    },
    removeListener: (event, listener) => {
      const shim = shims.get(listener);
      if (shim) {
        child.removeListener(event, shim);
        shims.delete(listener);
      }
    },
  };
}

export function forkServer(options: HostSessionOptions, config: WayangConfig, sessionArg: string, serverLog: MainLogger) {
  const child = utilityProcess.fork(join(__dirname, 'utility-entry.js'), [
    '--config', options.configPath,
    '--data-dir', options.dataDir,
    '--workspace-dir', options.workspaceDir,
    // Explicit injection surface (§2.5): the utility entry turns these into
    // StoragePaths / WorkspacePolicy for serverMain; the legacy pair above
    // mirrors contract members so there is no second semantic source.
    '--log-dir', options.logDir,
    '--cache-dir', options.cacheDir,
    '--default-worker-workspace', options.defaultWorkerWorkspace,
    // `latest` is a host-only decision (GET_LATEST_SESSION + ACTIVATE_SESSION
    // over the connection); the server's --session accepts `new` | `resume:<id>`
    // only and rejects anything else fatally before READY.
    '--session', sessionArg === 'latest' ? 'new' : sessionArg,
    '--log-level', options.logLevel,
  ], {
    stdio: 'pipe',
    serviceName: 'wayang-server',
    env: { ...process.env, [CONFIG_OBJECT_ENV]: JSON.stringify(config) },
  });

  // The wayang server logs to its log dir, so its stdio carries only fatal
  // output — echo to the console and persist to main.log. The tail feeds
  // crash/timeout diagnostics.
  let stderrTail = '';
  const stderrLines = createLineSplitter((line) => serverLog.error(line));
  child.stderr?.setEncoding('utf-8');
  child.stderr?.on('data', (chunk: string) => {
    process.stderr.write(`[server] ${chunk}`);
    stderrTail = (stderrTail + chunk).slice(-4000);
    stderrLines(chunk);
  });
  const stdoutLines = createLineSplitter((line) => serverLog.debug(line));
  child.stdout?.setEncoding('utf-8');
  child.stdout?.on('data', (chunk: string) => {
    process.stdout.write(`[server] ${chunk}`);
    stdoutLines(chunk);
  });

  // The UtilityProcess object is structurally a message port for our framing,
  // modulo Electron's event-shape asymmetry (see asMessagePort).
  const io = messagePortToStreams(asMessagePort(child));
  const exited = new Promise<number | null>(resolve => child.once('exit', resolve));
  return { child, io, exited, stderrTail: () => stderrTail };
}

export async function gracefulStop(wiring: ServerWiring): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>(resolve => {
    timer = setTimeout(() => {
      wiring.child.kill();
      resolve();
    }, 5000);
  });
  try {
    // The child may exit before the shutdown response is delivered.
    void wiring.rpc.request(METHOD.SHUTDOWN).catch(() => {});
    await Promise.race([wiring.exited, deadline]);
  } finally {
    clearTimeout(timer);
    wiring.connection.close();
  }
}
