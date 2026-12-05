import { ListPlusIcon } from 'lucide-react';
import { argText } from '../field-utils';
import type { ToolRenderContext, ToolRenderer } from '../registry';

/**
 * controller 的 `add_task`（packages/core tools/add-task.ts）：`title`（≤50 字）+ `description`
 * + `priority`（normal / high）+ 可选 `workerType`（缺省 puppet）/ `workspace` / `assignToWorker`
 * （复用某个空闲 worker）/ `multiStage`。主面板摆标题、描述（前几行）与这几个关键字段；
 * 结果是 core 的一句说明（任务 id、队列或校验失败原因）。
 */
export const addTaskRenderer: ToolRenderer = {
  name: 'add_task',
  icon: ListPlusIcon,
  label: '添加任务',
  summary: argText('title'),
  fields: [
    { key: 'title', label: '标题', value: argText('title') },
    // 描述可能很长（整份任务说明）：主面板只留前 4 行，全文在「原始数据」里。
    { key: 'description', label: '描述', kind: 'text', maxLines: 4, value: argText('description') },
    { key: 'worker', label: 'Worker', value: workerType },
    { key: 'priority', label: '优先级', value: priority },
    { key: 'workspace', label: '工作区', kind: 'code', value: argText('workspace') },
    { key: 'assign', label: '指派给', kind: 'code', value: argText('assignToWorker') },
    {
      key: 'multiStage',
      label: '多阶段',
      value: ({ args }) => (args.multiStage === true ? '是（完成后驻留，等待后续指派）' : undefined),
    },
    { key: 'result', label: '结果', output: true, value: ({ tool }) => tool.resultText },
  ],
};

function workerType({ args }: ToolRenderContext): string {
  return typeof args.workerType === 'string' && args.workerType.trim() !== '' ? args.workerType.trim() : 'puppet（默认）';
}

function priority({ args }: ToolRenderContext): string {
  if (args.priority === 'high') return '高';
  // 防御：缺省与未知取值都按 core 的缺省（normal）读，不把畸形值裸插值。
  return '普通（默认）';
}
