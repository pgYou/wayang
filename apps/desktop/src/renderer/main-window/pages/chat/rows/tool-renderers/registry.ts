import { createContext, type Context } from 'react';
import { WrenchIcon, type LucideIcon } from 'lucide-react';
import type { PairedTool } from '../paired-tool';

/**
 * 工具行注册表的数据形状：toolName → renderer 描述对象。assistant-row 对每条配对工具
 * 先查注册表（见 ./index 的 getToolRenderer），命中就画结构化面板（ToolRendererItem），
 * 未命中走默认兜底（DefaultToolItem：原始工具名 + 原始参数 / 结果）。
 *
 * 描述对象只说「是什么、读哪些字段」，不写 JSX：icon + 中文 label + 行头摘要 + 字段清单。
 * 字段用声明式描述（label + 取值 + 截断规则），由 ToolRendererItem 统一画成
 * LineBlock；确需自定义布局的工具再另立组件（如进度行 progress-report 有自己的专属行）。
 *
 * 两种登记形态：首批的 7 个工具各占一个文件、带自己的语义图标与行头摘要（renderers/*.ts）；
 * 其余是「仅 label + 字段」的轻量条目——icon 缺省走 DEFAULT_TOOL_ICON、summary 缺省行头只剩标签，
 * 按通道汇成数据表（renderers/controller-tools / worker-tools / claude-code-tools / acp-kinds）。
 */

/** 字段读取的上下文：配对工具本身 + 解析后的参数 / 结果（解析失败不抛，退成空值）。 */
export interface ToolRenderContext {
  tool: PairedTool;
  /** callArgs 解析出的对象；不是 JSON、不是对象（含数组 / null）时为空对象。 */
  args: Record<string, unknown>;
  /** resultText 能解析成 JSON 时的值（run_process 的结果就是 JSON）；纯文本结果为 undefined。 */
  result: unknown;
  /**
   * 该行所属会话的工作区根（issue #130）：controller 时间线是 controllerWorkspace，
   * worker 会话是任务 workspace（回退 controllerWorkspace）。锚点未取回 / 测试环境时
   * undefined，范围字段退「原样标注」分支。经 WorkspaceRootContext 注入，不逐层传 prop。
   * 只承担相对入参的拼接与缺省补全——`~` 入参的展开基准是 home，不走它。
   */
  workspaceRoot?: string;
  /**
   * `~` 入参的展开基准（issue #130）：用户 home，对齐执行语义——core 的结构化工具执行时
   * 经 expandHome 把 `~` / `~/…` 展开到进程 home（read_file / search_files 等都调它），
   * bash 里的 `~` 则由 shell 按 $HOME 展开，两条路径都从不按会话根。经 WorkspaceRootContext
   * 注入；未取回时 `~` 入参原样展示（绝不退回按根展开）。
   */
  home?: string;
}

/** 会话锚点：root 与 home 两个语义不同的基准（issue #130 修正后拆开）。 */
export interface WorkspaceAnchor {
  /** 会话的工作区根：相对入参拼接与缺省补全的基准。 */
  root?: string;
  /** 用户 home：`~` 入参的展开基准。 */
  home?: string;
}

/**
 * 会话锚点的注入通道：chat-area（controller 时间线）与 worker-conversation（worker 会话）
 * 各自 Provider 一个值，中间的 conversation-display-entry / render-row / AssistantRow 不用改签名。
 * root 管相对路径与缺省；home 管 `~`——worker 会话里两者不相等（任务 workspace ≠ 用户 home）。
 */
export const WorkspaceRootContext: Context<WorkspaceAnchor | undefined> = createContext<WorkspaceAnchor | undefined>(undefined);

/** 一行字段的取值：返回 undefined / 空串即不渲染这一字段（参数缺失不是错误）。 */
export type FieldValue = (ctx: ToolRenderContext) => string | undefined;

export interface FieldSpec {
  /** 稳定键：React key + `data-testid` 后缀（`tool-field-<key>`）。 */
  key: string;
  /** 中文标签。 */
  label: string;
  /** 取值：按工具参数 / 结果算出展示文本；畸形输入一律返回 undefined，不抛。 */
  value: FieldValue;
  /**
   * 展示形态：'text' 正文（保留换行、自动折行）；'code' 等宽（命令、路径、文件内容、输出，
   * 超长可滚动）；'path' 路径（LinePath：单行、尾段始终可见、title 携带完整值）。默认 'text'。
   */
  kind?: 'text' | 'code' | 'path';
  /** 'code' 形态最多展示的行数；超出截掉并显式标注「还有 N 行」（原文仍在「原始数据」里）。 */
  maxLines?: number;
  /** 弱化为 muted（大段输出 / 内容用），默认 false。 */
  muted?: boolean;
  /** 这一字段是工具的输出：调用失败时整段转 destructive。 */
  output?: boolean;
}

/**
 * 轻量条目缺省的行头图标：中性扳手，颜色仍由 ToolRendererItem 按状态上。本轮不给每个工具定制图标
 * （首批 7 个除外），同一颗图标避免「随便挑一个近似图标」的误导。
 */
export const DEFAULT_TOOL_ICON: LucideIcon = WrenchIcon;

export interface ToolRenderer {
  /** 注册的裸工具名（puppet 通道落盘名）；claude-code / ACP 的 `mcp__wayang__` 前缀名在查找时归一化。 */
  name: string;
  /**
   * 行头最前的语义图标（颜色由 ToolRendererItem 按状态上：进行中 sky / 完成 success / 失败 destructive）。
   * 缺省用 DEFAULT_TOOL_ICON。
   */
  icon?: LucideIcon;
  /** 中文工具名，替代行头上的原始工具名。 */
  label: string;
  /**
   * 行头标签后的那句摘要（命令、路径、标题…），单行截断；读不到（或未声明）时不渲染，行头只剩标签。
   * 字段函数里读得出摘要的工具（路径 / 命令 / 标题）都该声明——行头一眼能分辨是哪一次调用。
   */
  summary?: FieldValue;
  /** 展开卡里的字段清单，按顺序渲染；取值为 undefined 的字段跳过。 */
  fields: FieldSpec[];
}

/**
 * claude-code / ACP worker 经 MCP 桥注入工具时带的服务器前缀（服务器名 `wayang` 由 core 的
 * MCP_SERVER_NAME 固定，桥只注入这一个服务器）。只剥这一个前缀——其他 MCP 服务器恰好同名的
 * 工具不是我们的工具，不做通用的 `mcp__<server>__` 剥除（与 progress-report 的
 * isUpdateProgressTool 同一口径）。大小写敏感：claude-code SDK 自带工具是 PascalCase
 * （`Bash` / `Read` / `Edit`），与 puppet 的 `bash` / `read_file` 不是同一个落盘名。
 */
export const WAYANG_MCP_PREFIX = 'mcp__wayang__';

/** 落盘名 → 注册键：剥掉 `mcp__wayang__` 前缀，其余原样（不改写 transcript 里的真实名）。 */
export function normalizeToolName(toolName: string): string {
  return toolName.startsWith(WAYANG_MCP_PREFIX) ? toolName.slice(WAYANG_MCP_PREFIX.length) : toolName;
}
