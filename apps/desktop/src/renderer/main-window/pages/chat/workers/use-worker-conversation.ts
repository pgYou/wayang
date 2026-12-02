import { useEffect, useRef, useState } from 'react';
import type { ConversationEntry } from '@wayang-ai/protocol';
import { wayang } from '@/renderer/shared/lib/wayang-api';

/**
 * 一个 worker 的会话（侧边页的数据源）。server 那头：worker 还在跑就读内存里的会话，结束后读
 * 落盘的 transcript。这里先把整份读进来；worker 还在跑就每秒问一次「从第 N 条起有什么新的」
 * （通常什么都没有）。只追加新增的条目；server 那头整份被换掉了（上下文压缩）时，按第一条的
 * uuid 认出来，整份重读。
 */

export interface WorkerConversationState {
  entries: ConversationEntry[];
  /** 第一页还没读回来。 */
  loading: boolean;
  /** 读完第一页后：server 找没找到这个 worker 的会话。 */
  found: boolean | undefined;
  /** 最近一次读取失败的原因（保留已读到的内容）。 */
  error: string | null;
}

export const WORKER_CONVERSATION_POLL_MS = 1000;

export const INITIAL_WORKER_CONVERSATION: WorkerConversationState = { entries: [], loading: true, found: undefined, error: null };

type ReadPage = typeof wayang.readWorkerConversation;

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * 读写逻辑，不依赖 React：持有已读到的条目，按需整份读或增量读，把结果交给 emit。
 * 同一时刻只有一个请求在飞；dispose 之后回来的响应一律丢弃。
 */
export class WorkerConversationLoader {
  private entries: ConversationEntry[] = [];
  private head: string | null = null;
  /** 上一次发出去的 found；undefined = 还没发过。 */
  private found: boolean | undefined;
  /** 上一次发出去的是错误——之后有一次成功的读就得发一次把错误清掉。 */
  private failed = false;
  private inFlight = false;
  private disposed = false;

  constructor(
    private readonly request: ReadPage,
    private readonly workerId: string,
    private readonly taskId: string | undefined,
    private readonly emit: (state: WorkerConversationState) => void,
  ) {}

  /** 整份（重新）读。 */
  load = async (): Promise<void> => {
    await this.run(0);
  };

  /** 增量读：只要第 N 条之后的；server 那头的开头变了就改成整份重读。 */
  refresh = async (): Promise<void> => {
    await this.run(this.entries.length);
  };

  dispose = (): void => {
    this.disposed = true;
  };

  private async run(from: number): Promise<void> {
    if (this.disposed || this.inFlight) return;
    this.inFlight = true;
    try {
      let page = await this.request({ workerId: this.workerId, offset: from, taskId: this.taskId });
      if (this.disposed) return;
      // 同一次在飞里直接整份重读（再调 run 会被「单请求在飞」挡掉）。
      if (from > 0 && page.head !== this.head) {
        page = await this.request({ workerId: this.workerId, offset: 0, taskId: this.taskId });
        if (this.disposed) return;
        from = 0;
      }
      // 增量读什么都没带回来：不发。每秒一次的轮询不该让整张会话列表跟着重渲染。
      // 上一次是失败的除外——那得发一次把错误清掉。
      if (from > 0 && page.entries.length === 0 && page.found === this.found && !this.failed) return;
      this.entries = from > 0 ? [...this.entries, ...page.entries] : page.entries;
      this.head = page.head;
      this.found = page.found;
      this.failed = false;
      this.emit({ entries: this.entries, loading: false, found: page.found, error: null });
    } catch (err) {
      if (!this.disposed) {
        this.failed = true;
        this.emit({ entries: this.entries, loading: false, found: undefined, error: describe(err) });
      }
    } finally {
      this.inFlight = false;
    }
  }
}

export function useWorkerConversation(workerId: string | null, taskId: string | undefined, running: boolean): WorkerConversationState {
  const [state, setState] = useState<WorkerConversationState>(INITIAL_WORKER_CONVERSATION);
  const loader = useRef<WorkerConversationLoader | null>(null);

  // 换了 worker：整份重读。
  useEffect(() => {
    if (!workerId) {
      loader.current = null;
      setState(INITIAL_WORKER_CONVERSATION);
      return;
    }
    const next = new WorkerConversationLoader(wayang.readWorkerConversation, workerId, taskId, setState);
    loader.current = next;
    void next.load();
    return () => {
      next.dispose();
      if (loader.current === next) loader.current = null;
    };
  }, [workerId, taskId]);

  // worker 在跑才轮询；结束后再读一次收尾（done / fail 那几条往往落在最后一刻）。
  const wasRunning = useRef(running);
  useEffect(() => {
    if (wasRunning.current && !running) void loader.current?.refresh();
    wasRunning.current = running;
  }, [running]);
  useEffect(() => {
    if (!workerId || !running) return;
    const id = window.setInterval(() => void loader.current?.refresh(), WORKER_CONVERSATION_POLL_MS);
    return () => window.clearInterval(id);
  }, [workerId, running]);

  return state;
}
