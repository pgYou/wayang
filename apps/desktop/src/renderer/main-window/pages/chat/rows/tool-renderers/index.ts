import type { ToolRenderer } from './registry';
import { normalizeToolName } from './registry';
import { bashRenderer } from './renderers/bash';
import { runProcessRenderer } from './renderers/run-process';
import { readFileRenderer } from './renderers/read-file';
import { editFileRenderer } from './renderers/edit-file';
import { searchFilesRenderer } from './renderers/search-files';
import { updateNotebookRenderer } from './renderers/update-notebook';
import { addTaskRenderer } from './renderers/add-task';

/**
 * 工具行注册表（toolName → renderer）。assistant-row 对每条配对工具按 toolName 查这里：
 * - 命中 → ToolRendererItem 的结构化面板（中文标签 + 声明式字段 + 折叠的原始数据）；
 * - 未命中 → DefaultToolItem 的默认兜底（原始工具名 + 原始参数 / 结果），所以未登记的工具
 *   永远有行可画，新工具不注册也不会坏。
 *
 * 首批只登记用户点名的工具（worker：执行命令 bash / run_process、读取文件、编辑文件、查找文件；
 * controller：update_notebook、add_task、查找文件）。claude-code SDK 自带工具（`Bash` / `Read` /
 * `Edit` / `Glob`）的落盘名与 puppet 不同、参数形态也不同，本批不登记，仍走默认兜底。
 * 进度上报（update_progress）有成对事件之外的专属行（progress-report），由 assistant-row
 * 显式路由，不进这张表。
 */
const TOOL_RENDERERS: ReadonlyMap<string, ToolRenderer> = new Map(
  [
    bashRenderer,
    runProcessRenderer,
    readFileRenderer,
    editFileRenderer,
    searchFilesRenderer,
    updateNotebookRenderer,
    addTaskRenderer,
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
export { normalizeToolName, WAYANG_MCP_PREFIX } from './registry';
export { ToolRendererItem } from './tool-renderer-item';
export { DefaultToolItem } from './default-tool-item';
