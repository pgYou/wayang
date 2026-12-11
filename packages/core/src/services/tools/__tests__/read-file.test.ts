// read_file output caps and secret redaction.
//
// maxChars / maxLineChars bound what a single call can pull into the context
// (huge JSONL records were the driver); redact masks credential-like values
// BEFORE any cut, so a truncated slice can never leak a partial secret.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readFileTool } from '@/services/tools/read-file';

/** Helper to call a defineTool's execute function. */
async function exec(toolLike: any, args: Record<string, unknown>): Promise<string> {
  const execute = toolLike.execute;
  return execute(args);
}

let cwd: string;

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'wayang-read-file-'));
});

afterEach(() => {
  rmSync(cwd, { recursive: true, force: true });
});

describe('read_file output caps', () => {
  it('maxLineChars truncates an over-long line with a marker, other lines intact', async () => {
    writeFileSync(join(cwd, 'long-line.txt'), `${'a'.repeat(500)}\nshort`, 'utf-8');
    const out = await exec(readFileTool({ cwd }), { path: 'long-line.txt', maxLineChars: 100 });
    expect(out).toContain(`1\t${'a'.repeat(100)}[line truncated: 100/500 chars]`);
    expect(out).toContain('2\tshort');
    expect(out).not.toContain('a'.repeat(101));
    expect(out).not.toContain('3\t');
  });

  it('maxChars truncates total output with a marker', async () => {
    writeFileSync(join(cwd, 'bulk.txt'), 'x'.repeat(3000), 'utf-8');
    const out = await exec(readFileTool({ cwd }), { path: 'bulk.txt', maxChars: 1000 });
    expect(out.startsWith(`1\t${'x'.repeat(998)}`)).toBe(true);
    expect(out).toContain('[Truncated: maxChars=1000; showing 1000 of 3002 chars.');
    expect(out).not.toContain('x'.repeat(999));
    // Content before the marker note is exactly the cap (markers excluded).
    expect(out.slice(0, out.indexOf('\n\n[Truncated')).length).toBe(1000);
  });
});

describe('read_file maxChars schema cap', () => {
  it('rejects maxChars above the transport-layer cap as a parameter error', () => {
    const tool = readFileTool({ cwd }) as any;
    const result = tool.inputSchema.safeParse({ path: 'bulk.txt', maxChars: 9000 });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(JSON.stringify(result.error.issues)).toContain('8000');
    }
  });

  it('accepts maxChars at the cap', () => {
    const tool = readFileTool({ cwd }) as any;
    const result = tool.inputSchema.safeParse({ path: 'bulk.txt', maxChars: 8000 });
    expect(result.success).toBe(true);
  });
});

describe('read_file redact', () => {
  it('redact=true masks apiKey/token/secret/password values in JSON double-quote form', async () => {
    const content = [
      '{',
      '  "apiKey": "sk-json-111",',
      '  "auth_token": "tok-json-222",',
      '  "client-secret": "sec-json-333",',
      '  "PASSWORD": "pwd-json-444",',
      '  "name": "plain"',
      '}',
    ].join('\n');
    writeFileSync(join(cwd, 'creds.json'), content, 'utf-8');
    const out = await exec(readFileTool({ cwd }), { path: 'creds.json', redact: true });
    expect(out).toContain('"apiKey": "***"');
    expect(out).toContain('"auth_token": "***"');
    expect(out).toContain('"client-secret": "***"');
    expect(out).toContain('"PASSWORD": "***"');
    expect(out).toContain('"name": "plain"');
    for (const secret of ['sk-json-111', 'tok-json-222', 'sec-json-333', 'pwd-json-444']) {
      expect(out).not.toContain(secret);
    }
  });

  it('redact=true masks apiKey/token/secret/password values in YAML colon form', async () => {
    const content = [
      'apiKey: sk-yaml-111',
      'token: tok-yaml-222',
      'secret: sec-yaml-333',
      'password: pwd-yaml-444',
      'name: plain-value',
    ].join('\n');
    writeFileSync(join(cwd, 'creds.yaml'), content, 'utf-8');
    const out = await exec(readFileTool({ cwd }), { path: 'creds.yaml', redact: true });
    expect(out).toContain('apiKey: ***');
    expect(out).toContain('token: ***');
    expect(out).toContain('secret: ***');
    expect(out).toContain('password: ***');
    expect(out).toContain('name: plain-value');
    for (const secret of ['sk-yaml-111', 'tok-yaml-222', 'sec-yaml-333', 'pwd-yaml-444']) {
      expect(out).not.toContain(secret);
    }
  });

  it('redact=true masks Authorization (YAML colon form) and Cookie (JSON quoted form) — credentials routinely live in headers', async () => {
    writeFileSync(join(cwd, 'headers.yaml'), 'Authorization: Bearer x\nCookie: session=abc', 'utf-8');
    const yaml = await exec(readFileTool({ cwd }), { path: 'headers.yaml', redact: true });
    expect(yaml).toContain('Authorization: ***');
    expect(yaml).toContain('Cookie: ***');
    expect(yaml).not.toContain('Bearer x');
    expect(yaml).not.toContain('session=abc');

    writeFileSync(join(cwd, 'headers.json'), '{\n  "Cookie": "a=b"\n}', 'utf-8');
    const json = await exec(readFileTool({ cwd }), { path: 'headers.json', redact: true });
    expect(json).toContain('"Cookie": "***"');
    expect(json).not.toContain('a=b');
  });

  it('redact=true masks privateKey/accessKey/accessKeyId/passwd/credentials values in JSON quoted form', async () => {
    const content = [
      '{',
      '  "privateKey": "LEAK-PRIVATEKEY",',
      '  "accessKey": "LEAK-ACCESSKEY",',
      '  "accessKeyId": "LEAK-ACCESSKEYID",',
      '  "passwd": "LEAK-PASSWD",',
      '  "credentials": "LEAK-CREDENTIALS",',
      '  "keyName": "plain-keyname",',
      '  "keys": "plain-keys",',
      '  "monkey": "plain-monkey",',
      '}',
    ].join('\n');
    writeFileSync(join(cwd, 'families.json'), content, 'utf-8');
    const out = await exec(readFileTool({ cwd }), { path: 'families.json', redact: true });
    expect(out).toContain('"privateKey": "***"');
    expect(out).toContain('"accessKey": "***"');
    expect(out).toContain('"accessKeyId": "***"');
    expect(out).toContain('"passwd": "***"');
    expect(out).toContain('"credentials": "***"');
    for (const secret of ['LEAK-PRIVATEKEY', 'LEAK-ACCESSKEY', 'LEAK-ACCESSKEYID', 'LEAK-PASSWD', 'LEAK-CREDENTIALS']) {
      expect(out).not.toContain(secret);
    }
    // Controls: a bare "key" shape must not be masked.
    expect(out).toContain('"keyName": "plain-keyname"');
    expect(out).toContain('"keys": "plain-keys"');
    expect(out).toContain('"monkey": "plain-monkey"');
  });

  it('redact=true masks the new families in YAML colon form too', async () => {
    const content = [
      'privateKey: LEAK-PRIVATEKEY',
      'accessKey: LEAK-ACCESSKEY',
      'passwd: LEAK-PASSWD',
      'credentials: LEAK-CREDENTIALS',
      'keyName: plain-keyname',
      'monkey: plain-monkey',
    ].join('\n');
    writeFileSync(join(cwd, 'families.yaml'), content, 'utf-8');
    const out = await exec(readFileTool({ cwd }), { path: 'families.yaml', redact: true });
    expect(out).toContain('privateKey: ***');
    expect(out).toContain('accessKey: ***');
    expect(out).toContain('passwd: ***');
    expect(out).toContain('credentials: ***');
    for (const secret of ['LEAK-PRIVATEKEY', 'LEAK-ACCESSKEY', 'LEAK-PASSWD', 'LEAK-CREDENTIALS']) {
      expect(out).not.toContain(secret);
    }
    expect(out).toContain('keyName: plain-keyname');
    expect(out).toContain('monkey: plain-monkey');
  });

  it('redact defaults to false — omitted and explicit false leave values intact', async () => {
    writeFileSync(join(cwd, 'plain.json'), '{"apiKey": "sk-plain"}', 'utf-8');
    const omitted = await exec(readFileTool({ cwd }), { path: 'plain.json' });
    expect(omitted).toContain('sk-plain');
    expect(omitted).not.toContain('***');
    const explicit = await exec(readFileTool({ cwd }), { path: 'plain.json', redact: false });
    expect(explicit).toContain('sk-plain');
    expect(explicit).not.toContain('***');
  });
});

describe('read_file redact-then-truncate ordering', () => {
  it('redacts before truncating: long secret-bearing content never leaks partial values', async () => {
    // The JSON-quoted secret is far longer than maxLineChars. If truncation
    // ran first, the cut would land mid-value and leave an unterminated quote
    // the redaction regex can no longer pair — a partial secret would leak.
    const longSecret = `sk-combo-${'A'.repeat(500)}`;
    const lines = [
      `{"apiKey": "${longSecret}", "ok": 1}`,
      ...Array.from({ length: 30 }, (_, i) => `filler-${i}: ${'f'.repeat(240)}`),
    ];
    writeFileSync(join(cwd, 'combo.json'), lines.join('\n'), 'utf-8');
    const out = await exec(readFileTool({ cwd }), {
      path: 'combo.json',
      redact: true,
      maxLineChars: 200,
      maxChars: 500,
    });
    // Secret fully masked, nothing partial survived any cut.
    expect(out).toContain('"apiKey": "***"');
    expect(out).not.toContain('sk-combo');
    expect(out).not.toContain('A'.repeat(10));
    // Both caps engaged, both marked.
    expect(out).toContain('[line truncated: 200/');
    expect(out).toContain('[Truncated: maxChars=500;');
    expect(out).not.toContain('f'.repeat(201));
  });
});

/**
 * The controller form (issue #122 §2.2): same factory, same parameter face,
 * stricter defaults — 200 lines / 6000 chars / 1000-char lines, redaction ON
 * by default, a 16 MB volume cap, and the shared read gate (§2.1) in front of
 * the read. Allowed reads must be byte-identical to the worker form.
 */
describe('read_file controller form (issue #122)', () => {
  let home: string;
  let workspace: string;
  let sessionsDir: string;
  let realHome: string | undefined;

  beforeEach(() => {
    // realpath: the gate canonicalizes through it, and the layout must not
    // depend on macOS's /var -> /private/var symlink.
    home = mkdtempSync(join(tmpdir(), 'wayang-read-home-'));
    workspace = join(home, 'project');
    mkdirSync(workspace, { recursive: true });
    mkdirSync(join(home, '.ssh'), { recursive: true });
    writeFileSync(join(home, '.ssh', 'id_rsa'), 'secret', 'utf-8');
    sessionsDir = join(home, '.wayang', 'sessions');
    mkdirSync(join(sessionsDir, 's-1'), { recursive: true });
    writeFileSync(join(sessionsDir, 's-1', 'conversation.jsonl'), '{}', 'utf-8');
    realHome = process.env.HOME;
    process.env.HOME = home;
  });

  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
    process.env.HOME = realHome;
  });

  /** The controller registration values (see services/tools/index.ts). */
  const controllerTool = (overrides: { maxFileBytes?: number } = {}) =>
    readFileTool({
      cwd: workspace,
      userHome: home,
      sessionsDir,
      defaultMaxLines: 200,
      defaultMaxChars: 6000,
      defaultMaxLineChars: 1000,
      defaultRedact: true,
      maxFileBytes: overrides.maxFileBytes ?? 16 * 1024 * 1024,
    });

  it('an allowed read matches the worker form output verbatim', async () => {
    writeFileSync(join(workspace, 'note.md'), 'line one\nline two\nline three', 'utf-8');
    const worker = await exec(readFileTool({ cwd: workspace }), { path: 'note.md' });
    const controller = await exec(controllerTool(), { path: 'note.md' });
    expect(controller).toBe(worker);
    expect(controller).toContain('1\tline one');
    expect(controller).not.toContain('[Truncated');
  });

  it('defaults to 200 lines with a truncation note', async () => {
    const lines = Array.from({ length: 250 }, (_, i) => `line-${i}`);
    writeFileSync(join(workspace, 'many.txt'), lines.join('\n'), 'utf-8');
    const out = await exec(controllerTool(), { path: 'many.txt' });
    expect(out).toContain('[Truncated: showing lines 1-200 of 250.');
    expect(out.split('\n').filter((l) => /^200\tline-199$/.test(l) || /^\d+\tline-/.test(l))).toHaveLength(200);
    expect(out).not.toContain('line-200\t');
  });

  it('defaults to a 6000-char body cap with a truncation note', async () => {
    // 100 lines x 100 chars = ~10.4k chars numbered — over the 6000 cap but
    // under the 200-line cap, so only the char cap engages.
    const lines = Array.from({ length: 100 }, () => 'x'.repeat(100));
    writeFileSync(join(workspace, 'wide.txt'), lines.join('\n'), 'utf-8');
    const out = await exec(controllerTool(), { path: 'wide.txt' });
    expect(out).toContain('[Truncated: maxChars=6000; showing 6000 of');
    // Body before the note is exactly the cap (markers excluded).
    expect(out.slice(0, out.indexOf('\n\n[Truncated')).length).toBe(6000);
    // The note stays inside the transport layer's 8000-char cap.
    expect(out.length).toBeLessThanOrEqual(8000);
  });

  it('defaults to a 1000-char per-line cap with a marker', async () => {
    writeFileSync(join(workspace, 'long.txt'), `${'a'.repeat(2000)}\nshort`, 'utf-8');
    const out = await exec(controllerTool(), { path: 'long.txt' });
    expect(out).toContain(`1\t${'a'.repeat(1000)}[line truncated: 1000/2000 chars]`);
    expect(out).not.toContain('a'.repeat(1001));
    expect(out).toContain('2\tshort');
  });

  it('redacts by default; an explicit redact=false turns it off', async () => {
    writeFileSync(join(workspace, 'creds.yaml'), 'apiKey: sk-live-111\nname: plain', 'utf-8');
    const on = await exec(controllerTool(), { path: 'creds.yaml' });
    expect(on).toContain('apiKey: ***');
    expect(on).not.toContain('sk-live-111');
    const off = await exec(controllerTool(), { path: 'creds.yaml', redact: false });
    expect(off).toContain('sk-live-111');
    expect(off).not.toContain('***');
  });

  it('refuses the three gate rejections: sensitive, outside home, sessions dir', async () => {
    const tool = controllerTool();
    const sensitive = await exec(tool, { path: join(home, '.ssh', 'id_rsa') });
    expect(sensitive).toContain('sensitive list');
    expect(sensitive).not.toContain('secret');
    const outside = await exec(tool, { path: '/etc/hosts' });
    expect(outside).toContain('outside the home boundary');
    const sessions = await exec(tool, { path: join(sessionsDir, 's-1', 'conversation.jsonl') });
    expect(sessions).toContain('sessions directory');
    expect(sessions).not.toContain('{}');
  });

  it('refuses a read whose symlinked ancestor resolves into a sensitive location', async () => {
    symlinkSync(join(home, '.ssh'), join(home, 'innocent'));
    const out = await exec(controllerTool(), { path: join(home, 'innocent', 'nonexistent_key') });
    expect(out).toContain('sensitive list');
  });

  it('refuses files above the volume cap before reading them', async () => {
    writeFileSync(join(workspace, 'big.bin'), 'x'.repeat(2000), 'utf-8');
    const out = await exec(controllerTool({ maxFileBytes: 1024 }), { path: 'big.bin' });
    expect(out).toMatch(/^\[ERROR\] read_file: refusing to read "big\.bin"/);
    expect(out).toContain('above the 1024-byte read limit');
  });
});
