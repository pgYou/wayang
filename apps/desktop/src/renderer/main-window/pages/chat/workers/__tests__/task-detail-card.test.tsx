// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import type { TaskDetail } from '@wayang-ai/protocol';
import { byTestId, queryByTestId } from '@/renderer/shared/lib/__tests__/anchors';
import { TaskDetailCard } from '../task-detail-card';

/**
 * 任务详情卡的工作区与授权目录两行（issue #129）：工作区显示路径与 slug、等于默认工作区时
 * 加「默认」徽标，缺失显示「未记录（按会话默认工作区执行）」；授权目录逐条 LinePath，
 * 缺失与空数组都显示「无额外授权目录」。卡片默认收起，内容常驻 DOM（高度裁切）。
 */

const NOW = new Date(2026, 10, 30, 8, 11).getTime();

const task = (patch: Partial<TaskDetail>): TaskDetail => ({
  id: 't1',
  title: '迁移订单库',
  description: '',
  priority: 'normal',
  status: 'completed',
  createdAt: NOW,
  ...patch,
});

describe('TaskDetailCard — workspace 与 allowedDirs', () => {
  let root: Root;
  let container: HTMLElement;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  const render = (taskDetail: TaskDetail, defaultWorkspace?: string): void => {
    act(() => {
      root.render(<TaskDetailCard task={taskDetail} now={NOW} defaultWorkspace={defaultWorkspace} testId="task-detail" />);
    });
  };
  const body = (): HTMLElement => byTestId('task-detail-body', container);

  it('workspace: the path and the slug are shown; title carries the full path', () => {
    render(task({ workspace: { path: '/Users/me/work/ws-a', slug: 'ws-a' } }));
    expect(body().textContent).toContain('/Users/me/work/ws-a');
    expect(body().textContent).toContain('ws-a');
    expect(byTestId('task-detail-workspace-path', container).getAttribute('title')).toBe('/Users/me/work/ws-a');
  });

  it('workspace equals the defaultWorkspace → the 默认 badge; otherwise (or without the anchor) it never shows', () => {
    render(task({ workspace: { path: '/Users/me/work/ws-a', slug: 'ws-a' } }), '/Users/me/work/ws-a');
    expect(body().textContent).toContain('默认');
    render(task({ workspace: { path: '/Users/me/work/ws-a', slug: 'ws-a' } }), '/Users/me/work/ws-b');
    expect(body().textContent).not.toContain('默认');
    // 锚点没取回（defaultWorkspace 缺省）：无法判定，不显示「默认」。
    render(task({ workspace: { path: '/Users/me/work/ws-a', slug: 'ws-a' } }));
    expect(body().textContent).not.toContain('默认');
  });

  it('workspace missing: 未记录（按会话默认工作区执行）, nothing throws', () => {
    render(task({}));
    expect(byTestId('task-detail-workspace-missing', container).textContent).toBe('未记录（按会话默认工作区执行）');
    expect(queryByTestId('task-detail-workspace-path', container)).toBeNull();
  });

  it('allowedDirs: one line per dir in storage order; missing and empty both read 无额外授权目录', () => {
    render(task({ taskAllowedDirs: ['/a/one', '/b/two', '/c/three'] }));
    const dirs = container.querySelectorAll('[data-testid="task-detail-allowed-dir"]');
    expect(dirs.length).toBe(3);
    expect(dirs[0].textContent).toBe('/a/one');
    expect(dirs[1].textContent).toBe('/b/two');
    expect(dirs[2].textContent).toBe('/c/three');
    expect(dirs[0].getAttribute('title')).toBe('/a/one');
    render(task({}));
    expect(byTestId('task-detail-allowed-dirs-empty', container).textContent).toBe('无额外授权目录');
    render(task({ taskAllowedDirs: [] }));
    expect(byTestId('task-detail-allowed-dirs-empty', container).textContent).toBe('无额外授权目录');
  });
});
