import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { searchContentTool, grepErrorMessage } from '@/services/tools/search-content';

async function exec(toolObj: any, args: any): Promise<string> {
  return toolObj.execute(args);
}

describe('searchContentTool', () => {
  let cwd: string;

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'wayang-test-'));
    mkdirSync(join(cwd, 'src'), { recursive: true });
    writeFileSync(join(cwd, 'src/a.ts'), 'const greeting = "hello";\nconst name = "world";\n', 'utf-8');
    writeFileSync(join(cwd, 'src/b.ts'), 'const farewell = "goodbye";\n', 'utf-8');
    writeFileSync(join(cwd, 'src/c.py'), 'def hello():\n    print("hello from python")\n', 'utf-8');
  });

  afterEach(() => {
    rmSync(cwd, { recursive: true, force: true });
  });

  it('should find matching text in files', async () => {
    const tool = searchContentTool({ cwd });
    const result = await exec(tool, { query: 'hello' });
    expect(result).toContain('hello');
    expect(result).not.toContain('No matches');
  });

  it('should return no matches when nothing found', async () => {
    const tool = searchContentTool({ cwd });
    const result = await exec(tool, { query: 'nonexistent_pattern_xyz' });
    expect(result).toBe('No matches found');
  });

  it('should filter by include pattern', async () => {
    const tool = searchContentTool({ cwd });
    const result = await exec(tool, { query: 'hello', include: '*.py' });
    expect(result).toContain('c.py');
    expect(result).not.toContain('a.ts');
  });

  it('should search within a subdirectory', async () => {
    const tool = searchContentTool({ cwd });
    const result = await exec(tool, { query: 'hello', path: 'src' });
    expect(result).toContain('hello');
  });

});

/**
 * The controller form (issue #122 §2.3): path is REQUIRED (the controller's
 * cwd on the desktop is the whole home), the search directory passes the
 * shared read gate, every hit FILE passes it again (refused files drop out),
 * node_modules/.git are excluded by default, and results are capped at 200
 * lines / 6000 chars. The execFile switch and the distinct timeout / buffer
 * error messages apply to BOTH forms.
 */
describe('search_content controller form (issue #122)', () => {
  let home: string;
  let workspace: string;
  let sessionsDir: string;
  let realHome: string | undefined;

  beforeEach(() => {
    home = realpathSync(mkdtempSync(join(tmpdir(), 'wayang-search-content-home-')));
    workspace = join(home, 'project');
    mkdirSync(workspace, { recursive: true });
    mkdirSync(join(workspace, 'node_modules', 'dep'), { recursive: true });
    mkdirSync(join(workspace, '.git'), { recursive: true });
    writeFileSync(join(workspace, 'a.ts'), 'const greeting = "hello";\n', 'utf-8');
    writeFileSync(join(workspace, 'node_modules', 'dep', 'd.ts'), 'const greeting = "hello";\n', 'utf-8');
    writeFileSync(join(workspace, '.git', 'config'), 'hello = world\n', 'utf-8');
    // A sensitive FILE inside the PERMITTED workspace dir (the anchor-
    // independent `.ssh` segment rule): only the per-hit post-filter can keep
    // it out of the results — the directory gate would let the dir through.
    mkdirSync(join(workspace, '.ssh'), { recursive: true });
    writeFileSync(join(workspace, '.ssh', 'id_rsa'), 'hello secret\n', 'utf-8');
    sessionsDir = join(home, '.wayang', 'sessions');
    mkdirSync(join(sessionsDir, 's-1'), { recursive: true });
    writeFileSync(join(sessionsDir, 's-1', 'conversation.jsonl'), 'hello from session\n', 'utf-8');
    realHome = process.env.HOME;
    process.env.HOME = home;
  });

  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
    process.env.HOME = realHome;
  });

  /** The controller registration values (see services/tools/index.ts). */
  const controllerTool = (overrides: { maxResultLines?: number; maxResultChars?: number } = {}) =>
    searchContentTool({
      cwd: workspace,
      userHome: home,
      sessionsDir,
      requirePath: true,
      maxResultLines: overrides.maxResultLines ?? 200,
      maxResultChars: overrides.maxResultChars ?? 6000,
    });

  it('rejects a missing path at parameter validation', () => {
    const tool = controllerTool() as any;
    const result = tool.inputSchema.safeParse({ query: 'hello' });
    expect(result.success).toBe(false);
    // The worker form still accepts an omitted path.
    const worker = searchContentTool({ cwd: workspace }) as any;
    expect(worker.inputSchema.safeParse({ query: 'hello' }).success).toBe(true);
  });

  it('refuses a sensitive search directory', async () => {
    const tool = controllerTool();
    const result = await exec(tool, { query: 'hello', path: join(home, '.ssh') });
    expect(result).toMatch(/^\[ERROR\] search_content: refusing to search/);
    expect(result).toContain('sensitive list');
  });

  it('post-filters hits whose FILES are sensitive, inside a permitted directory', async () => {
    const tool = controllerTool();
    const result = await exec(tool, { query: 'hello', path: workspace });
    // The permitted workspace hit survives...
    expect(result).toContain('a.ts');
    // ...the sensitive file inside it does not.
    expect(result).not.toContain('id_rsa');
    expect(result).not.toContain('hello secret');
  });

  it('drops hits inside the sessions dir when searching a permitted parent (per-file post-filter)', async () => {
    // Layer 2: the search dir (home/.wayang) itself is permitted — only the
    // per-file pass can keep the session transcript out of the results.
    const tool = controllerTool();
    const result = await exec(tool, { query: 'hello', path: join(home, '.wayang') });
    expect(result).toBe('No matches found');
  });

  it('excludes node_modules and .git by default in the controller form', async () => {
    const tool = controllerTool();
    const result = await exec(tool, { query: 'hello', path: workspace });
    expect(result).toContain('a.ts');
    expect(result).not.toContain('node_modules');
    expect(result).not.toContain('.git');
  });

  it('caps results at maxResultLines with a truncation note', async () => {
    const bulk = join(workspace, 'bulk');
    mkdirSync(bulk, { recursive: true });
    for (let i = 0; i < 12; i += 1) {
      writeFileSync(join(bulk, `f${i}.ts`), 'const hello = 1;\n', 'utf-8');
    }
    const tool = controllerTool({ maxResultLines: 5 });
    const result = await exec(tool, { query: 'hello', path: bulk });
    expect(result).toContain('[Truncated: showing 5 of 12 matching lines.');
    // Exactly 5 match lines survive (the note line is not a match line).
    expect(result.split('\n').filter((l) => /f\d+\.ts:\d+:/.test(l))).toHaveLength(5);
  });

  it('caps results at maxResultChars with a truncation note', async () => {
    const bulk = join(workspace, 'bulk');
    mkdirSync(bulk, { recursive: true });
    for (let i = 0; i < 12; i += 1) {
      writeFileSync(join(bulk, `f${i}.ts`), `const hello = "${'x'.repeat(200)}";\n`, 'utf-8');
    }
    const tool = controllerTool({ maxResultChars: 600 });
    const result = await exec(tool, { query: 'hello', path: bulk });
    expect(result).toContain('[Truncated: showing 600 of');
    expect(result.length).toBeLessThanOrEqual(8000);
  });

  it('resolves a symlinked ancestor before judging the search directory', async () => {
    // The symlink target must EXIST: canonicalization peels to the deepest
    // existing ancestor, and a dangling symlink would fall back to the
    // (innocent) lexical path.
    mkdirSync(join(home, '.ssh'), { recursive: true });
    writeFileSync(join(home, '.ssh', 'id_rsa'), 'secret', 'utf-8');
    symlinkSync(join(home, '.ssh'), join(home, 'innocent'));
    const result = await exec(controllerTool(), {
      query: 'hello',
      path: join(home, 'innocent', 'nonexistent'),
    });
    expect(result).toContain('sensitive list');
  });
});

describe('search_content error mapping (execFile, both forms)', () => {
  it('reports buffer overflow distinctly (ERR_CHILD_PROCESS_STDIO_MAXBUFFER / ENOBUFS)', () => {
    for (const code of ['ERR_CHILD_PROCESS_STDIO_MAXBUFFER', 'ENOBUFS']) {
      const message = grepErrorMessage({ code } as never);
      expect(message).toMatch(/^\[ERROR\] search_content: /);
      expect(message).toContain('1 MB buffer limit');
      expect(message).not.toContain('timed out');
    }
  });

  it('reports timeout distinctly (killed + SIGTERM, no buffer error)', () => {
    // Verified against Node 20.19: { code: null, killed: true, signal: 'SIGTERM' }.
    const message = grepErrorMessage({ code: null, killed: true, signal: 'SIGTERM' } as never);
    expect(message).toMatch(/^\[ERROR\] search_content: /);
    expect(message).toContain('timed out after 15 seconds');
    expect(message).not.toContain('buffer');
  });

  it('other failures carry the exit code and stderr', () => {
    const message = grepErrorMessage({ status: 2, stderr: 'grep: no such directory' } as never);
    expect(message).toContain('exited with code 2');
    expect(message).toContain('grep: no such directory');
  });
});
