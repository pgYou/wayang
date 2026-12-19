/**
 * E2E: resuming a session whose inherited context is over the budget (issue #101).
 *
 * The server used to run the cold-start compaction before NOTIFY.READY, so
 * READY waited for the summarizer and the clients' 30s ready timeout killed
 * the server mid-summary — every time, over the same unchanged history. Now
 * READY comes first and the compaction runs in the controller loop's first
 * iteration: `compacting` is already true in the first snapshot, input typed
 * during the compaction is queued, and once the summary lands the queued
 * input is processed.
 */

import { describe, it, expect, afterAll } from 'vitest';
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setupE2E, type E2ESetup } from '../harness';
import { isControllerRequest, isSummarizerRequest } from '@/__tests__/fake-openai-provider';
import { METHOD } from '@/rpc/protocol';

const setups: E2ESetup[] = [];
let leftoverRoot: string | undefined;

afterAll(async () => {
  for (const s of setups) await s.dispose();
  // If the test failed between the throwaway server's shutdown and the resumed
  // server's cleanup.
  if (leftoverRoot) rmSync(leftoverRoot, { recursive: true, force: true });
});

const SESSION_ID = '20261219-000000-cold';
const SUMMARY_TEXT = 'E2E COLD-START SUMMARY 5150';
const REPLY_TEXT = 'Processed after the cold-start compaction.';

/**
 * A session whose inherited context is far over the default budget: 300
 * entries of ~1000 tokens each (≈300k tokens against a 153k threshold), no
 * compaction marker. Only meta.json and conversation.jsonl are needed.
 */
function writeOversizedSession(root: string): void {
  const sessionDir = join(root, 'home', '.wayang', 'sessions', SESSION_ID);
  mkdirSync(sessionDir, { recursive: true });
  const workspace = realpathSync(join(root, 'workspace'));
  writeFileSync(
    join(sessionDir, 'meta.json'),
    JSON.stringify({
      sessionId: SESSION_ID,
      workspace,
      workspaces: [{ path: workspace, slug: 'workspace' }],
      firstInput: 'filler',
      createdAt: 1_760_000_000_000,
      lastActiveAt: 1_760_000_000_000,
    }),
  );
  const lines: string[] = [];
  for (let i = 0; i < 300; i += 1) {
    const role = i % 2 === 0 ? 'user' : 'assistant';
    lines.push(JSON.stringify({
      type: role,
      uuid: `${role[0]}-${i}`,
      parentUuid: null,
      sessionId: SESSION_ID,
      timestamp: new Date(1_760_000_000_000 + i * 1000).toISOString(),
      message: { role, content: `entry ${i} ` + 'x'.repeat(4000) },
    }));
  }
  writeFileSync(join(sessionDir, 'conversation.jsonl'), `${lines.join('\n')}\n`);
}

describe('e2e: cold-start compaction (issue #101)', () => {
  it('READY arrives while the cold-start summarizer is still thinking; input waits for the compaction', async () => {
    // A root holding config.json and the workspace, created by a throwaway server.
    const boot = await setupE2E([]);
    setups.push(boot);
    const { root, provider } = boot;
    leftoverRoot = root;
    await boot.dispose({ root: true, provider: true });
    writeOversizedSession(root);

    // Resume it against a summarizer that answers only when the test says so.
    let release!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    provider.reset([
      { match: isSummarizerRequest, text: SUMMARY_TEXT, hold: () => released },
      { match: isControllerRequest, text: REPLY_TEXT },
    ]);
    const s = await setupE2E([], { session: `resume:${SESSION_ID}`, root, provider });
    setups.push(s);

    // setupE2E resolves on READY and gives up after 30s, the same limit the
    // clients use. The summarizer is still held, so reaching this line means
    // READY did not wait for the compaction. READY even got here first: the
    // summarizer request is still on its way.
    const summarizerDeadline = Date.now() + 10_000;
    while (!provider.requests.some(isSummarizerRequest) && Date.now() < summarizerDeadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(provider.requests.some(isSummarizerRequest)).toBe(true);
    expect(JSON.stringify(s.state.conversation)).not.toContain(SUMMARY_TEXT);

    // The first snapshot already says the controller is compacting.
    const compactingNow = async (): Promise<unknown> => {
      const subscribed = await s.client.request<{ subscriptionId: string; data: unknown }>(METHOD.SUBSCRIBE, {
        target: 'controllerAgent',
        path: 'dynamicState.compacting',
      });
      await s.client.request(METHOD.UNSUBSCRIBE, { subscriptionId: subscribed.subscriptionId });
      return subscribed.data;
    };
    expect(await compactingNow()).toBe(true);

    // Input typed during the compaction is queued, not processed.
    await s.submit('typed while compacting');
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(provider.requests.filter(isControllerRequest)).toHaveLength(0);
    expect(JSON.stringify(s.state.conversation)).not.toContain(REPLY_TEXT);

    release();
    await s.waitFor('summary appended', (snap) => JSON.stringify(snap.conversation).includes(SUMMARY_TEXT));
    await s.waitFor('queued input processed', (snap) => JSON.stringify(snap.conversation).includes(REPLY_TEXT));
    expect(provider.requests.filter(isSummarizerRequest)).toHaveLength(1);
    expect(await compactingNow()).toBe(false);

    // One compaction marker, carrying the summary as its own content (the #124 format).
    const markers = s.state.conversation.filter((e) => e.type === 'system' && e.subtype === 'compact');
    expect(markers).toHaveLength(1);
    expect(markers[0]?.content).toBe(SUMMARY_TEXT);

    leftoverRoot = undefined; // s.dispose() (afterAll) removes the root
  }, 60_000);
});
