import type { ToolRenderer } from './registry';
import { normalizeToolName } from './registry';
import { bashRenderer } from './renderers/bash';
import { runProcessRenderer } from './renderers/run-process';
import { readFileRenderer } from './renderers/read-file';
import { editFileRenderer } from './renderers/edit-file';
import { searchFilesRenderer } from './renderers/search-files';
import { updateNotebookRenderer } from './renderers/update-notebook';
import { addTaskRenderer } from './renderers/add-task';
import { controllerToolRenderers } from './renderers/controller-tools';
import { workerToolRenderers } from './renderers/worker-tools';
import { claudeCodeToolRenderers } from './renderers/claude-code-tools';
import { acpKindRenderers } from './renderers/acp-kinds';

/**
 * 工具行注册表（toolName → renderer）。assistant-row 对每条配对工具按 toolName 查这里：
 * - 命中 → ToolRendererItem 的结构化面板（中文标签 + 声明式字段 + 折叠的原始数据）；
 * - 未命中 → DefaultToolItem 的默认兜底（原始工具名 + 原始参数 / 结果），所以未登记的工具
 *   永远有行可画，新工具不注册也不会坏。
 *
 * 覆盖三个通道全部可枚举的工具（枚举清单与测试同步维护，见 __tests__/registry.test）：
 * - puppet：controller 工具集 + worker 工具集（packages/core createControllerTools / createWorkerTools，
 *   加引擎注入的 ask_question、check_controller_messages）；
 * - claude-code SDK 自带工具（PascalCase 落盘名，renderers/claude-code-tools）；
 * - ACP 通道按 kind 落盘的名字（renderers/acp-kinds）。
 * 同名多通道（search_files / list_tasks / use_skill 在 controller 与 worker 都有）共用一个 renderer；
 * `mcp__wayang__` 前缀名在查找时归一化到同一个。
 *
 * 不登记（登记了也是死代码——assistant-row 在查注册表之前已把它们路由走，或 display 层整条隐藏）：
 * - ask_user_question → 问答卡（ask-records 的 AskRecordItem）；
 * - respond_inquiry / respond_permission → 成对事件行（paired-events 的 WorkerReplyRow / PermissionDecisionRow）；
 * - update_progress → 进度行（progress-report 的 ProgressReportItem，含 `mcp__wayang__update_progress`）；
 * - skip_reply → 有正文的 entry 照常渲染，skip_reply 自身的工具段被 display 层过滤（issue #96）。
 * done / fail 没有专属展示（worker 会话列表同样走 renderRow → 本表），所以照常登记。
 */
const TOOL_RENDERERS: ReadonlyMap<string, ToolRenderer> = new Map(
  [
    // 首批：各带语义图标与行头摘要的 7 个。
    bashRenderer,
    runProcessRenderer,
    readFileRenderer,
    editFileRenderer,
    searchFilesRenderer,
    updateNotebookRenderer,
    addTaskRenderer,
    // 其余：仅 label + 字段的轻量条目，图标走注册表缺省。
    ...controllerToolRenderers,
    ...workerToolRenderers,
    ...claudeCodeToolRenderers,
    ...acpKindRenderers,
  ].map((renderer) => [renderer.name, renderer]),
);

/**
 * 按落盘工具名查 renderer：先精确匹配裸名；再剥掉 `mcp__wayang__` 前缀查一次（claude-code /
 * ACP worker 经 MCP 桥注入的工具带这个前缀，归一化后复用同一份 renderer；transcript 里的
 * 真实名不改写，原始数据区块照实显示）。大小写敏感。
 */
export function getToolRenderer(toolName: string): ToolRenderer | undefined {
  return TOOL_RENDERERS.get(toolName) ?? TOOL_RENDERERS.get(normalizeToolName(toolName));
}

/** 已登记的 renderer 清单（按注册顺序），供测试与调试枚举。 */
export function listToolRenderers(): readonly ToolRenderer[] {
  return [...TOOL_RENDERERS.values()];
}

export type { FieldSpec, ToolRenderContext, ToolRenderer } from './registry';
export { DEFAULT_TOOL_ICON, normalizeToolName, WAYANG_MCP_PREFIX, WorkspaceRootContext } from './registry';
export { ToolRendererItem } from './tool-renderer-item';
export { DefaultToolItem } from './default-tool-item';
