/**
 * SessionState — persistence backing for SessionManager.
 */

import type { SessionMeta } from '../../infra/session-helpers';
import type { WorkspaceRef } from '../../infra/workspace-registry';
import type { MutableObject } from '../../infra/persistence/mutable-object';
import { BaseWayangState } from '../../infra/state/base-state';

interface SessionStateData {
  meta: SessionMeta;
}

export class SessionState extends BaseWayangState<SessionStateData> {
  constructor(private readonly meta: MutableObject<SessionMeta>) {
    super(
      {
        meta: {
          sessionId: '',
          workspace: '',
          firstInput: null,
          createdAt: 0,
          lastActiveAt: 0,
          title: undefined,
          archived: false,
          archivedAt: undefined,
        },
      },
      { objects: { meta } },
    );
  }

  async restore(): Promise<void> {
    const data = this.meta.read();
    if (data) {
      this.data.meta = data;
    }
  }

  /**
   * Attach a synthesized `workspaces` entry to the in-memory meta only — no
   * write happens here, so reading a legacy session never rewrites its file.
   * The value reaches disk with the next normal meta write (input, rename,
   * archive), because snapshot persistence serializes the whole meta object.
   */
  fillWorkspacesInMemory(workspace: WorkspaceRef): void {
    const meta = this.data.meta as SessionMeta | undefined;
    if (!meta) return;
    meta.workspaces = [workspace];
  }
}
