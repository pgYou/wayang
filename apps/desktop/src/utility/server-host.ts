/**
 * Desktop utility entry — hosts the wayang server inside an Electron
 * UtilityProcess.
 *
 * The parent (main process) is structurally a message port; the adapter turns
 * it into the io stream pair that serverMain already knows how to consume.
 * Everything process-specific lives here; all logic stays in core.
 */

import { readFileSync } from 'node:fs';
import { withHostPrompts, type WayangConfig } from '@wayang-ai/protocol';
import { messagePortToStreams, type MessagePortLike } from '@wayang-ai/protocol/rpc/message-port';
import { serverMain } from '@wayang-ai/core/server/main';
import { CONFIG_OBJECT_ENV } from '../shared/config-env';
import { assertCanonicalConfig, isEnvelopeLike, parseConfigEnvelope, validateOrReject } from '../shared/config-envelope';
import { parseHostFlags } from './flags';
import { buildStoragePaths, buildWorkspacePolicy, CONTROLLER_READ_LIMIT } from './server-options';
import { HOST_PROMPT_TEXT } from './host-prompts';

function fatal(err: unknown): never {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr?.write(`[wayang-desktop utility] fatal: ${message}\n`);
  process.exit(1);
}

/**
 * The config object, never a path (design 4.1: the host owns config loading
 * and core never reads files): from the main-process env handoff, or a
 * single read of `--config` for standalone manual runs — the utility-side
 * mirror of the CLI server-entry's standalone fallback. The file read
 * accepts the desktop envelope (决策九) or a plain `WayangConfig` document,
 * so manual runs work against either artifact.
 */
function resolveUtilityConfig(configPath: string): WayangConfig {
  const injected = process.env[CONFIG_OBJECT_ENV];
  if (injected !== undefined) {
    // The desktop main process already validated this object.
    return JSON.parse(injected) as WayangConfig;
  }
  const raw = readFileSync(configPath, 'utf-8');
  const parsed: unknown = JSON.parse(raw);
  if (isEnvelopeLike(parsed)) return parseConfigEnvelope(raw).wayangConfig;
  const config = parsed as WayangConfig;
  // Canonical only, like core's own intake: the desktop never translates a
  // config here — the one translation point is the CLI import (main process).
  assertCanonicalConfig(config, `config ${configPath}`);
  validateOrReject(config, `config ${configPath}`);
  return config;
}

try {
  // Electron types this only when the electron module is in scope, which it is
  // not inside the utility bundle — reach for it structurally.
  const port = (process as unknown as { parentPort?: MessagePortLike }).parentPort;
  if (!port) throw new Error('process.parentPort is unavailable — must run inside a UtilityProcess');

  const flags = parseHostFlags(process.argv.slice(2));
  void serverMain(
    {
      // The desktop's own prompt line (issue #120) goes into `controller.prompt`
      // here, after the user's; core reads that one field.
      serverId: 'desktop-local',
      config: withHostPrompts(resolveUtilityConfig(flags.config), HOST_PROMPT_TEXT),
      // The legacy dataDir/workspaceDir pair now mirrors the injected
      // contract members (§2.5 storage switch); core prefers the explicit
      // injection whenever it is present.
      dataDir: flags.dataDir,
      workspaceDir: flags.workspaceDir,
      storagePaths: buildStoragePaths(flags),
      workspacePolicy: buildWorkspacePolicy(flags),
      // Read budget (issue #122 §2.5): the desktop pins 5 per turn; core owns
      // the default but the host states its value explicitly.
      controllerReadLimit: CONTROLLER_READ_LIMIT,
      session: flags.session,
      injectPreviousTasks: flags.injectPreviousTasks,
      logLevel: flags.logLevel,
    },
    messagePortToStreams(port),
  ).catch(fatal);
} catch (err) {
  fatal(err);
}
