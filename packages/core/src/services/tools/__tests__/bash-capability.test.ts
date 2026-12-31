// #51 layer 2 — the bash capability gate: exec / network / dynamic / unknown
// verbs ask, reads inside the allowed directories and writes the path policy
// allows (workspace, task allowedDirs, config globalAllowedDirs) allow,
// side-effect-free verbs in a bare segment allow as inert, and write targets
// outside all of them ask with the write-scope rule.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { evaluateBashAccess } from '@/services/tools/permission-rules/bash-access';
import type { WorkerAccessScope } from '@/services/tools/permission-rules/types';

let home: string;
// `ws` and `shared` are siblings under one root, so `../shared/x` is the
// relative spelling of a directory outside the workspace. `ws/a/b` gives a
// nested cwd for the cases that tell the real cursor apart from `ws`.
let root: string;
let ws: string;
let shared: string;
let realHome: string | undefined;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'wayang-cap-home-'));
  root = mkdtempSync(join(tmpdir(), 'wayang-cap-root-'));
  ws = join(root, 'ws');
  shared = join(root, 'shared');
  realHome = process.env.HOME;
  process.env.HOME = home;
  mkdirSync(join(home, '.ssh'), { recursive: true });
  writeFileSync(join(home, '.ssh', 'id_rsa'), 'secret');
  mkdirSync(join(ws, 'src'), { recursive: true });
  writeFileSync(join(ws, 'src', 'index.ts'), 'export {};\n');
  mkdirSync(join(ws, 'a', 'b'), { recursive: true });
  mkdirSync(shared, { recursive: true });
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(root, { recursive: true, force: true });
  process.env.HOME = realHome;
});

function scope(overrides: Partial<WorkerAccessScope> = {}): WorkerAccessScope {
  return { userHome: home, workspace: ws, ...overrides };
}

describe('evaluateBashAccess capability gate (#51 layer 2)', () => {
  describe('exec / dynamic shapes ask', () => {
    it.each([
      { command: "python -c 'print(1)'", rule: 'exec-capability' },
      { command: "node -e '0'", rule: 'exec-capability' },
      { command: "awk 'BEGIN{system(\"id\")}'", rule: 'exec-capability' },
      // An unquoted heredoc is expanded by the real shell, so the gate asks
      // before it ever reaches the exec classification of the `bash` verb.
      { command: 'bash <<EOF\ntrue\nEOF', rule: 'dynamic-shell' },
      { command: "bash <<< 'true'", rule: 'exec-capability' },
      { command: 'bash <(true)', rule: 'exec-capability' },
      // ksh is NOT on the shell-`-c` recursion table, so the head word itself
      // decides: an interpreter at the command position is exec-capability.
      { command: 'ksh -c true', rule: 'exec-capability' },
      { command: "env -S 'sh -c true'", rule: 'exec-capability' },
      { command: 'script -c true /dev/null', rule: 'unknown-capability' },
      { command: 'su -c true', rule: 'unknown-capability' },
      { command: 'ssh host true', rule: 'unknown-capability' },
      { command: 'source x.sh', rule: 'dynamic-shell' },
    ])('$command → ask ($rule)', ({ command, rule }) => {
      const verdict = evaluateBashAccess(scope(), command);
      expect(verdict.decision).toBe('ask');
      expect(verdict.matchedRule).toBe(rule);
    });

    it('a variable in the command position is a dynamic construct', () => {
      const verdict = evaluateBashAccess(scope(), 'X=rm; $X -rf ./src');
      expect(verdict.decision).toBe('ask');
      expect(verdict.matchedRule).toBe('dynamic-shell');
    });
  });

  describe('unknown verbs ask', () => {
    it.each(['make', 'npm run build'])('%s → ask (unknown-capability)', (command) => {
      const verdict = evaluateBashAccess(scope(), command);
      expect(verdict.decision).toBe('ask');
      expect(verdict.matchedRule).toBe('unknown-capability');
    });
  });

  describe('network verbs ask', () => {
    it('curl → ask (network-capability)', () => {
      const verdict = evaluateBashAccess(scope(), 'curl example.com');
      expect(verdict.decision).toBe('ask');
      expect(verdict.matchedRule).toBe('network-capability');
    });
  });

  describe('reads and in-workspace writes allow', () => {
    it.each([
      'pwd',
      'git status',
      'ls',
      'cat src/index.ts',
      'grep -n foo src/index.ts',
      'echo hi > .agents/tmp/a.txt',
      'cat a && tee b',
      'cd src && cat index.ts',
    ])('%s → allow', (command) => {
      const verdict = evaluateBashAccess(scope(), command);
      expect(verdict.decision).toBe('allow');
    });
  });

  describe('inert (side-effect-free) verbs allow in a bare segment', () => {
    it.each([
      'sleep 1',
      'true',
      'false',
      ':',
      'pwd -P',
      'whoami',
      'id -u',
      'date',
      'date -u',
      'date +%s',
      'test -d src',
      '[ -f src/index.ts ]',
      'exit 0',
      'which node',
      'command -v ls',
      'echo hi',
      "printf '%s\\n' hi",
      // A redirection makes the segment a write, judged by its target:
      // inside the workspace it allows (write-scope below covers the escape).
      'sleep 1 > out.txt',
    ])('%s → allow', (command) => {
      const verdict = evaluateBashAccess(scope(), command);
      expect(verdict.decision).toBe('allow');
    });

    it.each([
      { command: 'sleep 1 > ../x', rule: 'write-scope' },
      { command: 'echo $(id)', rule: 'dynamic-shell' },
      { command: 'date -s now', rule: 'read-only-unverified' },
      { command: 'date --set 2026-01-01', rule: 'read-only-unverified' },
      { command: 'sleep $N', rule: 'unknown-capability' },
      { command: 'sleep 1 < in.txt', rule: 'unknown-capability' },
    ])('$command → ask ($rule)', ({ command, rule }) => {
      const verdict = evaluateBashAccess(scope(), command);
      expect(verdict.decision).toBe('ask');
      expect(verdict.matchedRule).toBe(rule);
    });

    it('an absolute path operand disqualifies inert and is judged as a path', () => {
      const verdict = evaluateBashAccess(scope(), 'test -f /etc/passwd');
      expect(verdict.decision).toBe('ask');
    });

    it('read-only substitutions of inert-table commands stay exempt', () => {
      expect(evaluateBashAccess(scope(), 'echo "$(date)"').decision).toBe('allow');
    });
  });

  describe('write targets escaping the workspace ask (write-scope)', () => {
    it.each(['tee ../y', 'cp x ../y', 'echo x > ../z'])('%s → ask (write-scope)', (command) => {
      const verdict = evaluateBashAccess(scope(), command);
      expect(verdict.decision).toBe('ask');
      expect(verdict.matchedRule).toBe('write-scope');
    });
  });

  describe('relative writes into an allowed directory allow (#183)', () => {
    // The same file spelled absolutely was already silent (config-allowed /
    // task-allowed); the relative spelling must not ask merely for being
    // relative.
    it.each(['echo hi > ../shared/NOTES.md', 'tee ../shared/NOTES.md', 'cp x ../shared/y'])(
      'globalAllowedDirs: %s → allow',
      (command) => {
        const verdict = evaluateBashAccess(scope({ permission: { globalAllowedDirs: [shared] } }), command);
        expect(verdict.decision).toBe('allow');
      },
    );

    it('taskAllowedDirs: echo hi > ../shared/x → allow', () => {
      const verdict = evaluateBashAccess(scope({ taskAllowedDirs: [shared] }), 'echo hi > ../shared/x');
      expect(verdict.decision).toBe('allow');
    });

    // The cwd cursor must follow the `cd`: from `ws/a/b`, `../../../y` is
    // `root/y` — outside the workspace and not the granted directory — while
    // `../../shared/x` is `root/shared/x` (config-allowed). A cursor left
    // behind on `ws` gets the second one wrong (it would resolve above
    // `root` and ask).
    it('resolves against the actual cwd: cd a/b && echo hi > ../../../y → ask (write-scope)', () => {
      const verdict = evaluateBashAccess(
        scope({ permission: { globalAllowedDirs: [shared] } }),
        'cd a/b && echo hi > ../../../y',
      );
      expect(verdict.decision).toBe('ask');
      expect(verdict.matchedRule).toBe('write-scope');
    });

    it('resolves against the actual cwd: cd a/b && echo hi > ../../shared/x → allow', () => {
      const verdict = evaluateBashAccess(
        scope({ permission: { globalAllowedDirs: [shared] } }),
        'cd a/b && echo hi > ../../shared/x',
      );
      expect(verdict.decision).toBe('allow');
    });

    // A relative `cd` chain keeps moving the cursor one link at a time: the
    // target is `shared/x`, granted.
    it('a multi-step relative cd chain: cd a && cd ../shared && echo hi > x → allow', () => {
      const verdict = evaluateBashAccess(
        scope({ permission: { globalAllowedDirs: [shared] } }),
        'cd a && cd ../shared && echo hi > x',
      );
      expect(verdict.decision).toBe('allow');
    });

    it('a read of the shared directory is allowed regardless', () => {
      const verdict = evaluateBashAccess(scope({ permission: { globalAllowedDirs: [shared] } }), 'cat ../shared/x');
      expect(verdict.decision).toBe('allow');
    });

    // The grant covers the listed directory only — anything else outside the
    // workspace keeps asking.
    it.each(['tee ../y', 'echo hi > ../outside.md'])('%s → ask (write-scope)', (command) => {
      const verdict = evaluateBashAccess(scope({ permission: { globalAllowedDirs: [shared] } }), command);
      expect(verdict.decision).toBe('ask');
      expect(verdict.matchedRule).toBe('write-scope');
      expect(verdict.askPaths).toBeUndefined();
    });

    // Side effect accepted by the plan (§4): a relative write that hits the
    // sensitive list used to be silent (inside the workspace); it now asks
    // like the absolute spelling, naming the entry. Both spellings — a
    // redirection and a write-segment operand, source or destination — and
    // neither carries `askPaths`.
    it.each([
      'echo hi > .ssh/x',
      'cp .ssh/id_rsa x',
      'mv a .ssh/x',
    ])('%s → ask (sensitive-list)', (command) => {
      const verdict = evaluateBashAccess(scope(), command);
      expect(verdict.decision).toBe('ask');
      expect(verdict.matchedRule).toBe('sensitive-list');
      expect(verdict.matchedEntry).toBe('.ssh');
      expect(verdict.askPaths).toBeUndefined();
    });

    // Side effect accepted by the plan (§4): a relative write that hits the
    // sensitive list used to be silent (inside the workspace); it now asks
    // like the absolute spelling, naming the entry.
    it('echo hi > .ssh/x → ask (sensitive-list)', () => {
      const verdict = evaluateBashAccess(scope(), 'echo hi > .ssh/x');
      expect(verdict.decision).toBe('ask');
      expect(verdict.matchedRule).toBe('sensitive-list');
      expect(verdict.matchedEntry).toBe('.ssh');
    });

    it('sensitiveMode: deny keeps the relative sensitive write a deny', () => {
      const verdict = evaluateBashAccess(scope({ permission: { sensitiveMode: 'deny' } }), 'echo hi > .ssh/x');
      expect(verdict.decision).toBe('deny');
      expect(verdict.matchedRule).toBe('sensitive-list');
    });
  });

  describe('the sensitive list keeps its priority', () => {
    it('cat ~/.ssh/id_rsa → ask naming .ssh', () => {
      const verdict = evaluateBashAccess(scope(), 'cat ~/.ssh/id_rsa');
      expect(verdict.decision).toBe('ask');
      expect(verdict.matchedRule).toBe('sensitive-list');
      expect(verdict.matchedEntry).toBe('.ssh');
    });
  });
});
