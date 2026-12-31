import { action, makeObservable, observable, observableRef } from 'mobx';

export type SidePage = { kind: 'workers' } | { kind: 'worker'; workerId: string; taskId?: string };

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
    makeObservable(this, { tabs: observableRef, activeTab: observable, open: action, select: action, close: action, reset: action });
  }

  open = (page: SidePage) => {
    const key = pageKey(page);
    // 多阶段任务复用 worker。点历史行时更新同一页签所展示的任务。
    this.tabs = this.tabs.some(t => pageKey(t) === key)
      ? this.tabs.map(t => pageKey(t) === key ? page : t)
      : [...this.tabs, page];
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
