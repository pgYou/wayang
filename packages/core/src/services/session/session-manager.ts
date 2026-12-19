/**
 * SessionManager — manages the current session's metadata.
 *
 * 分两步建：先 `plan` 定下身份（id、目录），不碰盘；再 `bind` 接上一份持久化
 * （PersistenceManager），这一步才建 SessionState。Supervisor 就是这么用的——
 * 它要先拿到会话目录去加锁、建 SystemContext，然后才把 `ctx.persistence` 接进来。
 *
 * 独立使用（测试、脚本）走 `create()` / `resume()`：两步并一步，自己建一份文件持久化。
 */

import * as path from 'node:path';
import { formatTimestamp } from '../../utils/id';
import { sessionDisplayTitle } from '../../infra/session-helpers';
import type { SessionMeta } from '../../infra/session-helpers';
import { normalizeWorkspacePath, resolveWorkspaceRef } from '../../infra/workspace-registry';
import type { WorkspaceRef } from '../../infra/workspace-registry';
import { FilePersistenceManager } from '../../infra/persistence/file-persistence-manager';
import type { PersistenceManager } from '../../infra/persistence/persistence-manager';
import { SessionState } from './session-state';

export class SessionManager {
  readonly sessionId: string;
  readonly sessionDir: string;
  readonly isResume: boolean;
  /** Wayang home dir (parent of `sessions/`), or null for ad-hoc session dirs. */
  private readonly wayangDir: string | null;
  private boundState: SessionState | null = null;

  private constructor(sessionId: string, sessionDir: string, isResume: boolean, wayangDir: string | null) {
    this.sessionId = sessionId;
    this.sessionDir = sessionDir;
    this.isResume = isResume;
    this.wayangDir = wayangDir;
  }

  private get state(): SessionState {
    if (this.boundState === null) {
      throw new Error('SessionManager: persistence is not bound yet — call bind(persistence) first');
    }
    return this.boundState;
  }

  /** 给新会话定身份：生成 id 和目录。 */
  static planNew(dataDir: string): { sessionId: string; sessionDir: string } {
    const sessionId = `${formatTimestamp()}-${Math.random().toString(36).slice(2, 6)}`;
    return { sessionId, sessionDir: path.join(dataDir, 'sessions', sessionId) };
  }

  /** 定下会话身份，不碰盘。 */
  static plan(sessionId: string, sessionDir: string, isResume: boolean, wayangDir: string | null): SessionManager {
    return new SessionManager(sessionId, sessionDir, isResume, wayangDir);
  }

  /**
   * 接上一份持久化：建 SessionState。新会话在这一步写入第一份 meta
   * （持久化层负责建目录 + 写文件），所以要带上启动工作区；恢复的会话什么都不写，等 restore()。
   */
  bind(persistence: PersistenceManager, launchWorkspace?: string): void {
    this.boundState = new SessionState(persistence.sessionMeta);
    if (this.isResume) return;

    // `workspace` (single value) stays for older readers; `workspaces` carries
    // the same workspace as its first entry.
    const workspaceDir = launchWorkspace ?? '';
    this.state.set('meta', {
      sessionId: this.sessionId,
      workspace: workspaceDir,
      workspaces: [resolveWorkspaceRef(this.wayangDir ?? '', workspaceDir)],
      firstInput: null,
      createdAt: Date.now(),
      lastActiveAt: Date.now(),
    } satisfies SessionMeta);
  }

  /** Create a new session: generates ID, initializes meta via WayangState (auto mkdir + write). */
  static create(dataDir: string, workspaceDir: string): SessionManager {
    const { sessionId, sessionDir } = SessionManager.planNew(dataDir);
    const mgr = new SessionManager(sessionId, sessionDir, false, dataDir);
    mgr.bind(new FilePersistenceManager(sessionDir), workspaceDir);
    return mgr;
  }

  /**
   * Resume an existing session. State is restored in restore().
   *
   * @param wayangDir  Wayang home dir, used to resolve workspace slugs.
   *   Explicit — null means "no registry to consult" (ad-hoc session dir).
   *   Monorepo-design 4.2 改造二: no layout-derived fallback — callers that
   *   know the data dir pass it; a null degrades registry lookups to the
   *   rule-based slug instead of guessing a parent.
   */
  static resume(sessionId: string, sessionDir: string, wayangDir: string | null): SessionManager {
    const mgr = new SessionManager(sessionId, sessionDir, true, wayangDir);
    mgr.bind(new FilePersistenceManager(sessionDir));
    return mgr;
  }

  /** Restore state from disk (resume only, no-op for new sessions). */
  async restore(): Promise<void> {
    if (!this.isResume) return;
    await this.state.restore();
    this.backfillWorkspaces();
  }

  /** Workspace directory of this session. */
  get workspace(): string {
    return this.state.get<string>('meta.workspace');
  }

  /**
   * Workspace identities of this session, always including the one matching
   * `workspace`. Legacy meta (written before `workspaces` existed) is
   * synthesized on read — see `backfillWorkspaces`.
   */
  get workspaces(): WorkspaceRef[] {
    this.backfillWorkspaces();
    return this.state.get<WorkspaceRef[] | undefined>('meta.workspaces') ?? [];
  }

  /**
   * Workspace this session was *started* in — the backfill target for records
   * that predate workspace attribution (e.g. legacy tasks.json entries).
   *
   * Deliberately not `workspaces[0]`: once a session accumulates more than one
   * workspace, the first array element is merely "the oldest one we happen to
   * have", not necessarily the startup workspace, and stamping old tasks with
   * it would point them at the wrong directory. `meta.workspace` stays
   * authoritative for "where this session was started" (see SessionMeta), so we
   * look up the entry that matches it after canonicalization — the array's
   * `path` is canonical, while `meta.workspace` keeps the original spelling
   * (symlinks, trailing slash).
   *
   * Falls back to the first entry when nothing matches (the startup directory
   * was renamed or removed since), and returns undefined when the session has
   * no workspace identity at all — callers then simply skip the backfill.
   */
  get startupWorkspace(): WorkspaceRef | undefined {
    const workspaces = this.workspaces;
    if (workspaces.length === 0) return undefined;
    const current = this.state.get<string | undefined>('meta.workspace');
    if (current) {
      const normalized = normalizeWorkspacePath(current);
      const match = workspaces.find(ws => normalizeWorkspacePath(ws.path) === normalized);
      if (match) return match;
    }
    return workspaces[0];
  }

  /**
   * Record a workspace this session has touched at runtime.
   *
   * Called when a task is accepted for a workspace other than the one the
   * session was started in, so the session stays discoverable through every
   * directory it dispatched work into — `getLatestSessionForWorkspace`, the
   * interactive session picker and the TUI's "first + N" banner all read
   * `meta.workspaces`. Without this, dispatching into a second workspace left
   * the array frozen at creation time and those readers blind to it.
   *
   * Idempotent by canonical path: re-declaring an already-recorded directory
   * is a no-op (no write, slug untouched). The `slug` always comes from the
   * caller's registry-resolved ref, so one directory keeps one handle for the
   * lifetime of the session. `meta.workspace` (the startup directory) is never
   * rewritten here.
   *
   * Persists through the normal meta write path — a whole-meta snapshot — so
   * the array lands together with every other meta field, exactly like an
   * ordinary input/rename/archive write. Returns true when a new entry was
   * appended (and the write happened).
   */
  addWorkspace(workspace: WorkspaceRef): boolean {
    const canonical = normalizeWorkspacePath(workspace.path);
    const existing = this.workspaces;
    if (existing.some((w) => normalizeWorkspacePath(w.path) === canonical)) {
      return false;
    }
    this.state.set('meta.workspaces', [...existing, { path: canonical, slug: workspace.slug }]);
    return true;
  }

  /**
   * Synthesize `meta.workspaces` from the single-valued `meta.workspace` when a
   * session predates the array. Memory only: nothing is written, so neither
   * resume nor `workspaces` ever rewrites a historical meta.json.
   *
   * Idempotent — a filled array short-circuits, and `resolveWorkspaceRef`
   * returns the same slug for the same canonical path, so repeated reads of one
   * legacy session yield an identical result.
   */
  private backfillWorkspaces(): void {
    const existing = this.state.get<WorkspaceRef[] | undefined>('meta.workspaces');
    if (existing && existing.length > 0) return;
    const workspace = this.state.get<string | undefined>('meta.workspace');
    // An empty/absent workspace means a half-written meta; leave it untouched.
    if (!workspace) return;
    this.state.fillWorkspacesInMemory(resolveWorkspaceRef(this.wayangDir, workspace));
  }

  /** Whether firstInput has already been recorded. */
  get hasFirstInput(): boolean {
    return !!this.state.get<string | null>('meta.firstInput');
  }

  /**
   * Notify that a user input occurred.
   * Records firstInput (idempotent) and updates lastActiveAt.
   */
  onUserInput(text: string): void {
    if (!this.hasFirstInput) {
      this.state.set('meta.firstInput', text);
    }
    this.state.set('meta.lastActiveAt', Date.now());
  }

  /** Current display label: explicit title, else first input. */
  get displayTitle(): string | null {
    return sessionDisplayTitle(this.state.get<SessionMeta>('meta'));
  }

  /** Whether this session is archived (hidden from the default list). */
  get archived(): boolean {
    return this.state.get<boolean | undefined>('meta.archived') ?? false;
  }

  /**
   * Rename the session. Passing null/empty clears the explicit title, so the
   * session falls back to showing its first input.
   */
  rename(title: string | null): void {
    const trimmed = title?.trim();
    this.state.set('meta.title', trimmed && trimmed.length > 0 ? trimmed : undefined);
  }

  /**
   * Toggle the archived flag. Archiving hides the session from the default
   * list without deleting its transcript; unarchiving restores visibility.
   */
  setArchived(archived: boolean): void {
    this.state.set('meta.archived', archived);
    this.state.set('meta.archivedAt', archived ? Date.now() : undefined);
  }
}
