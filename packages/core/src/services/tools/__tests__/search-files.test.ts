import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { searchFilesTool } from '@/services/tools/search-files';

async function exec(toolObj: any, args: any): Promise<string> {
  return toolObj.execute(args);
}

describe('searchFilesTool', () => {
  let cwd: string;

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'wayang-test-'));
    // Create test file structure
    mkdirSync(join(cwd, 'src'), { recursive: true });
    mkdirSync(join(cwd, 'src/utils'), { recursive: true });
    writeFileSync(join(cwd, 'src/index.ts'), 'export {}', 'utf-8');
    writeFileSync(join(cwd, 'src/utils.ts'), 'export const x = 1', 'utf-8');
    writeFileSync(join(cwd, 'src/utils/helper.ts'), 'export const y = 2', 'utf-8');
    writeFileSync(join(cwd, 'README.md'), '# Test', 'utf-8');
  });

  afterEach(() => {
    rmSync(cwd, { recursive: true, force: true });
  });

  it('should find files matching a glob pattern', async () => {
    const tool = searchFilesTool({ cwd });
    const result = await exec(tool, { pattern: '**/*.ts' });
    expect(result).toContain('src/index.ts');
    expect(result).toContain('src/utils.ts');
    expect(result).toContain('src/utils/helper.ts');
    expect(result).not.toContain('README.md');
  });

  it('should find files with a specific name pattern', async () => {
    const tool = searchFilesTool({ cwd });
    const result = await exec(tool, { pattern: '**/*.md' });
    expect(result).toContain('README.md');
    expect(result).not.toContain('.ts');
  });

  it('should search within a subdirectory using path parameter', async () => {
    const tool = searchFilesTool({ cwd });
    const result = await exec(tool, { pattern: '**/*.ts', path: 'src/utils' });
    expect(result).toContain('helper.ts');
    expect(result).not.toContain('index.ts');
  });

  it('should return no match message for empty results', async () => {
    const tool = searchFilesTool({ cwd });
    const result = await exec(tool, { pattern: '**/*.xyz' });
    expect(result).toBe('No files matched the pattern');
  });

});

/**
 * The read gate. These cases pass `userHome`, which switches on
 * `decideAccess({ access: 'read', ... })`: reads must stay inside home, and
 * the sensitive list (~/.ssh, ~/.aws, ~/.npmrc, …) wins over "inside home" —
 * while wayang's own paths (~/.wayang and ~/.wayang.config.json) have been
 * readable since 0.8.3.
 */
describe('searchFilesTool read boundary', () => {
  let home: string;
  let workspace: string;
  let realHome: string | undefined;

  beforeEach(() => {
    // Layout: home/{project/src,a.ts ; documents/note.md ; .ssh/id_rsa ; .wayang/}
    home = realpathSync(mkdtempSync(join(tmpdir(), 'wayang-search-home-')));
    workspace = join(home, 'project');
    mkdirSync(join(workspace, 'src'), { recursive: true });
    writeFileSync(join(workspace, 'src', 'a.ts'), 'export {}', 'utf-8');
    mkdirSync(join(home, 'documents'), { recursive: true });
    writeFileSync(join(home, 'documents', 'note.md'), '# hi', 'utf-8');
    mkdirSync(join(home, '.ssh'), { recursive: true });
    writeFileSync(join(home, '.ssh', 'id_rsa'), 'secret', 'utf-8');
    mkdirSync(join(home, '.wayang'), { recursive: true });
    // `~` expands against the PROCESS home (os.homedir() reads $HOME on
    // POSIX), so point $HOME at the temp home for the tilde cases.
    realHome = process.env.HOME;
    process.env.HOME = home;
  });

  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
    process.env.HOME = realHome;
  });

  it('allows an ordinary directory inside home', async () => {
    const tool = searchFilesTool({ cwd: workspace, userHome: home });
    const result = await exec(tool, { pattern: '**/*.ts' });
    expect(result).toContain('src/a.ts');
  });

  it('allows reading a sibling directory inside home (outside the workspace)', async () => {
    const tool = searchFilesTool({ cwd: workspace, userHome: home });
    const result = await exec(tool, { pattern: '**/*.md', path: join(home, 'documents') });
    expect(result).toContain('note.md');
  });

  it('refuses a sensitive path (~/.ssh) without reading any files', async () => {
    const tool = searchFilesTool({ cwd: workspace, userHome: home });
    const result = await exec(tool, { pattern: '**/*', path: join(home, '.ssh') });
    // Sensitive-list wording, and no leaked file listing from the protected dir.
    // (This reader has no approval channel, so the policy's `ask` is a refusal.)
    expect(result).toContain('sensitive list');
    expect(result).not.toContain('id_rsa');
  });

  it('allows reading the wayang data dir (~/.wayang) — released in 0.8.3', async () => {
    writeFileSync(join(home, '.wayang', 'note.txt'), 'scratch', 'utf-8');
    const tool = searchFilesTool({ cwd: workspace, userHome: home });
    const result = await exec(tool, { pattern: '**/*', path: join(home, '.wayang') });
    expect(result).not.toContain('sensitive list');
    expect(result).toContain('note.txt');
  });

  it('refuses a path outside home with a message distinct from the sensitive list', async () => {
    const tool = searchFilesTool({ cwd: workspace, userHome: home });
    const result = await exec(tool, { pattern: '**/*', path: '/etc' });
    expect(result).toContain('outside the home boundary');
    expect(result).not.toContain('sensitive list');
  });

  it('refuses a symlink whose ancestor resolves into ~/.ssh (target leaf may not exist)', async () => {
    // home/innocent -> home/.ssh ; requesting home/innocent/<missing> must
    // canonicalize via the existing ancestor and still hit the sensitive list.
    symlinkSync(join(home, '.ssh'), join(home, 'innocent'));
    const tool = searchFilesTool({ cwd: workspace, userHome: home });
    const result = await exec(tool, {
      pattern: '**/*',
      path: join(home, 'innocent', 'nonexistent_key'),
    });
    expect(result).toContain('sensitive list');
  });

  it('resolves a relative path against the workspace and allows it inside home', async () => {
    const tool = searchFilesTool({ cwd: workspace, userHome: home });
    const result = await exec(tool, { pattern: '**/*.ts', path: 'src' });
    expect(result).toContain('a.ts');
  });

  it('expands a leading ~/ against the process home, then judges that path', async () => {
    const tool = searchFilesTool({ cwd: workspace, userHome: home });
    const result = await exec(tool, { pattern: '**/*.md', path: '~/documents' });
    expect(result).toContain('note.md');
  });

  it('a ~/ path expanding outside the boundary is refused, never silently searched', async () => {
    const other = mkdtempSync(join(tmpdir(), 'wayang-search-other-'));
    try {
      // $HOME points elsewhere while the gate anchors at the temp home: the
      // expanded path lands OUTSIDE the boundary and must be refused.
      process.env.HOME = other;
      const tool = searchFilesTool({ cwd: workspace, userHome: home });
      const result = await exec(tool, { pattern: '**/*.md', path: '~/documents' });
      expect(result).toContain('outside the home boundary');
    } finally {
      process.env.HOME = home;
      rmSync(other, { recursive: true, force: true });
    }
  });
});

/**
 * The two rules the shared read gate adds for the controller form (issue
 * #122 §2.1): configured `permission.sensitiveDirs` are honored, and the
 * wayang sessions dir (`<dataDir>/sessions`) is off-limits — the controller
 * reads transcripts through its dedicated tools, never the jsonl files.
 * Plus the controller-form result cap (§2.4).
 */
describe('searchFilesTool read gate extensions (issue #122)', () => {
  let home: string;
  let workspace: string;
  let sessionsDir: string;
  let realHome: string | undefined;

  beforeEach(() => {
    home = realpathSync(mkdtempSync(join(tmpdir(), 'wayang-search-ext-')));
    workspace = join(home, 'project');
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, 'a.ts'), 'export {}', 'utf-8');
    // A directory the USER marked sensitive via permission.sensitiveDirs.
    mkdirSync(join(home, 'secrets'), { recursive: true });
    writeFileSync(join(home, 'secrets', 'key.txt'), 'secret', 'utf-8');
    // <dataDir>/sessions under ~/.wayang: a location the policy itself
    // RELEASES (0.8.3) — only the sessions rule makes it off-limits.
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

  it('refuses a directory listed in the configured sensitiveDirs', async () => {
    const tool = searchFilesTool({
      cwd: workspace,
      userHome: home,
      extraSensitiveDirs: [join(home, 'secrets')],
    });
    const result = await exec(tool, { pattern: '**/*', path: join(home, 'secrets') });
    // Same sensitive-list wording as the built-ins, and no file listing leaks.
    expect(result).toContain('sensitive list');
    expect(result).not.toContain('key.txt');
  });

  it('refuses the sessions dir and every path under it, with its own wording', async () => {
    const tool = searchFilesTool({ cwd: workspace, userHome: home, sessionsDir });
    const dir = await exec(tool, { pattern: '**/*', path: sessionsDir });
    expect(dir).toContain('sessions directory');
    expect(dir).not.toContain('conversation.jsonl');
    // The rule covers files INSIDE the dir, not just the dir itself.
    const file = await exec(tool, { pattern: '**/*', path: join(sessionsDir, 's-1') });
    expect(file).toContain('sessions directory');
    expect(file).not.toContain('conversation.jsonl');
  });

  it('caps controller results at 200 entries with a truncation note', async () => {
    const bulk = join(workspace, 'bulk');
    mkdirSync(bulk, { recursive: true });
    for (let i = 0; i < 205; i += 1) {
      writeFileSync(join(bulk, `f${i}.txt`), 'x', 'utf-8');
    }
    const tool = searchFilesTool({ cwd: workspace, userHome: home });
    const result = await exec(tool, { pattern: '**/*.txt', path: bulk });
    expect(result).toContain('[Truncated: showing 200 of 205 matches.');
    expect(result.split('\n').filter((line) => line.includes('.txt'))).toHaveLength(200);
  });

  it('leaves the worker form uncapped', async () => {
    const bulk = join(workspace, 'bulk');
    mkdirSync(bulk, { recursive: true });
    for (let i = 0; i < 205; i += 1) {
      writeFileSync(join(bulk, `f${i}.txt`), 'x', 'utf-8');
    }
    // No userHome → worker form: the gate (and with it the cap) is absent.
    const tool = searchFilesTool({ cwd: workspace });
    const result = await exec(tool, { pattern: '**/*.txt', path: bulk });
    expect(result).not.toContain('[Truncated');
    expect(result.split('\n')).toHaveLength(205);
  });
});
