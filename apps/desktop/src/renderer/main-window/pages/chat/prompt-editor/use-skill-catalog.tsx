import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ConnectionPhase } from '@/shared/ipc-contract';
import { wayang } from '@/renderer/shared/lib/wayang-api';

/**
 * skill 列表（issue 128 2.6）：候选面板和用户气泡共用 Server 的
 * `SkillRegistry`，和 agent 能加载的一致。
 *
 * 由 `SkillCatalogProvider` 在对话页提供，挂载时取一次、换会话再取；拿不到（还没进对话页、
 * 或在测试里）时是一份空列表，调用方不用判空。
 */

export interface SkillSummary {
  name: string;
  description: string;
}

export type SkillCatalogStatus = 'loading' | 'ready' | 'error';

interface SkillCatalogValue {
  skills: readonly SkillSummary[];
  status: SkillCatalogStatus;
  /** 保存配置等场景下重新取一次。 */
  reload: () => Promise<void>;
}

const EMPTY: SkillCatalogValue = { skills: [], status: 'ready', reload: async () => {} };

const SkillCatalogContext = createContext<SkillCatalogValue>(EMPTY);

export function SkillCatalogProvider({
  phase,
  sessionKey,
  initialSkills,
  children,
}: {
  /** 换了它就重新取：传会话身份，新会话（懒创建，首条消息才建）也会换。不传就只取一次。 */
  sessionKey?: string;
  phase?: ConnectionPhase;
  /** 一开始就有的列表（测试里用；取到结果前也先显示它）。 */
  initialSkills?: readonly SkillSummary[];
  children: ReactNode;
}) {
  const [skills, setSkills] = useState<readonly SkillSummary[]>(initialSkills ?? []);
  const [status, setStatus] = useState<SkillCatalogStatus>('loading');
  // 只采用最后一次请求的结果：换会话时前一次的响应晚到，不能盖掉新的。
  const cycle = useRef({ success: false, pending: false });
  const requestSeq = useRef(0);

  const load = useCallback(async () => {
    const seq = ++requestSeq.current;
    cycle.current.pending = true;
    setStatus('loading');
    try {
      const result = await wayang.listSkills();
      if (seq !== requestSeq.current) return;
      cycle.current.success = true;
      setSkills(result.skills);
      setStatus('ready');
    } catch {
      if (seq !== requestSeq.current) return;
      // 读不到不影响输入：面板提示读取失败，气泡按纯文字显示；手上的列表留着。
      setStatus('error');
    } finally {
      if (seq === requestSeq.current) cycle.current.pending = false;
    }
  }, []);

  const previous = useRef<{ phase?: ConnectionPhase; sessionKey?: string }>({});
  useEffect(() => {
    const last = previous.current;
    previous.current = { phase, sessionKey: sessionKey ?? last.sessionKey };
    if (phase === 'crashed' || phase === 'stopped') {
      requestSeq.current++;
      cycle.current = { success: false, pending: false };
      setStatus('error');
      return;
    }
    const reconnect = phase === 'connecting' || phase === 'reconnecting';
    if (reconnect || !last.phase || (sessionKey && last.sessionKey && last.sessionKey !== sessionKey)) {
      cycle.current = { success: false, pending: false };
      void load();
    } else if (phase === 'ready' && !cycle.current.success && !cycle.current.pending) {
      void load();
    }
  }, [load, sessionKey, phase]);

  const value = useMemo<SkillCatalogValue>(() => ({ skills, status, reload: load }), [skills, status, load]);
  return <SkillCatalogContext.Provider value={value}>{children}</SkillCatalogContext.Provider>;
}

export function useSkillCatalog(): SkillCatalogValue {
  return useContext(SkillCatalogContext);
}
