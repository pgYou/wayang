import { action, makeObservable, observable, observableRef } from 'mobx';

export type ListPageState = {
  kind: 'workers';
  segment?: 'active' | 'ended';
  reason?: import('@wayang-ai/protocol').EndReason;
  ascending?: boolean;
  cacheKey?: object;
};
export type SidePage = ListPageState | { kind: 'worker'; workerId: string; taskId?: string; expanded?: boolean };

export function pageKey(page: SidePage): string {
  return page.kind === 'worker' ? 'worker:' + page.workerId : page.kind;
}

export class SideLayout {
  open = false;
  width = 400;

  constructor() {
    makeObservable(this, { open: observable, width: observable, setOpen: action, setWidth: action });
  }

  setOpen = (open: boolean) => { this.open = open; };
  setWidth = (width: number) => { this.width = width; };
}

export class SideTabs {
  tabs: readonly SidePage[] = [];
  activeTab: string | null = null;

  constructor() {
    makeObservable(this, { tabs: observableRef, activeTab: observable, move: action, keep: action, open: action, select: action, close: action, reset: action });
  }

  open = (page: SidePage) => {
    const key = pageKey(page);
    if (page.kind === 'workers' && !this.tabs.some(t => t.kind === 'workers')) page = {...page, cacheKey: {}};
    // 多阶段任务复用 worker。点历史行时更新同一页签所展示的任务。
    this.tabs = this.tabs.some(t => pageKey(t) === key)
      ? this.tabs.map(t => pageKey(t) === key ? {...t, ...page} as SidePage : t)
      : [...this.tabs, page];
    this.activeTab = key;
  };

  move = (key: string, to: number) => {
    const index = this.tabs.findIndex(t => pageKey(t) === key);
    if (index < 0 || to < 0 || to >= this.tabs.length || index === to) return;
    const tabs = [...this.tabs];
    tabs.splice(to, 0, ...tabs.splice(index, 1));
    this.tabs = tabs;
  };

  keep = (key: string) => {
    const target = this.tabs.find(t => pageKey(t) === key);
    if (!target) return;
    this.tabs = [target];
    this.activeTab = key;
  };

  select = (key: string | null) => {
    if (key === null || this.tabs.some(t => pageKey(t) === key)) this.activeTab = key;
  };

  close = (key: string) => {
    const index = this.tabs.findIndex(t => pageKey(t) === key);
    if (index < 0) return;
    this.tabs = this.tabs.filter(t => pageKey(t) !== key);
    if (this.activeTab === key) {
      const next = this.tabs[Math.max(0, index - 1)];
      this.activeTab = next ? pageKey(next) : null;
    }
  };

  reset(): void {
    this.tabs = [];
    this.activeTab = null;
  }
}
