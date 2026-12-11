import type { PairedTool } from '../paired-tool';
import type { FieldValue, ToolRenderContext, WorkspaceAnchor } from './registry';

/**
 * 字段取值的小工具：所有读取都是防御式的——transcript 里的参数来自三个通道、形态不一
 * （JSON 字符串 / 对象 / 截断过的文本），畸形输入一律退成 undefined，绝不让一行工具调用
 * 因为参数读不出来而整条渲染失败。
 */

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** callArgs（字符串化 JSON 或对象）→ 参数对象；解析失败 / 不是对象时为空对象。 */
export function parseArgs(raw: unknown): Record<string, unknown> {
  if (isPlainObject(raw)) return raw;
  if (typeof raw !== 'string' || raw === '') return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return isPlainObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** resultText 能解析成 JSON 就返回解析值（对象 / 数组 / 标量），否则 undefined（纯文本结果）。 */
export function parseResult(raw: string | undefined): unknown {
  if (raw === undefined || raw === '') return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

/** 从 PairedTool 建渲染上下文：参数与结果各解析一次，字段函数只读现成的值。会话锚点（根与 home）来自 WorkspaceRootContext（issue 130）。 */
export function buildToolRenderContext(tool: PairedTool, anchor?: WorkspaceAnchor): ToolRenderContext {
  return { tool, args: parseArgs(tool.callArgs), result: parseResult(tool.resultText), workspaceRoot: anchor?.root, home: anchor?.home };
}

/** 标量转展示文本：string 原样（去首尾空白）、number / boolean / bigint 转字符串，其余 undefined。 */
export function scalarText(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed === '' ? undefined : trimmed;
  }
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : undefined;
  if (typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  return undefined;
}

/** 按点路径读参数（`command`、`params.command`）并转成展示文本；路径上任何一级不是对象、或值不是标量都返回 undefined。 */
export function argText(path: string): FieldValue {
  return ({ args }) => scalarText(readPath(args, path));
}

/** 读取结果对象上的标量字段（run_process 的 exitCode / durationMs 等）。 */
export function resultText(path: string): FieldValue {
  return ({ result }) => scalarText(readPath(result, path));
}

/** 参数里第一个出现的字符串键（claude-code 的 Read 用 file_path、puppet 的 read_file 用 path——同一字段两种落盘键名）。 */
export function firstArg(...paths: string[]): FieldValue {
  return ({ args }) => {
    for (const path of paths) {
      const text = scalarText(readPath(args, path));
      if (text !== undefined) return text;
    }
    return undefined;
  };
}

/**
 * 检索范围字段的取值（issue 130）：与 firstArg 同口径读第一个读得出的标量，再按会话锚点补全
 * 成绝对路径——对齐执行语义（不是显示约定）：相对入参按会话根归一（core 里 deps.cwd 的基准），
 * `~` 入参按用户 home 展开——core 的结构化工具（read-file / search-files / search-content /
 * edit-file 等）执行前都先经 expandHome 把 `~` / `~/…` 展开到进程 home，bash 里的 `~` 由
 * shell 按 $HOME 展开，两条执行路径都不按会话根（home-expansion.ts 明说该锚点 "never a
 * Wayang flag or the session layout"）：
 * - 入参缺省：有根 → 根本身；没根 → 「(工作区根目录)」占位。
 * - `~` / `~/…`：有 home → 展开成 home 下的绝对路径；没 home → 原样，不加根。
 *   `~<name>`（别的用户的 home）core 视为不可解析（expandHome 报 unresolvable），同样原样。
 * - `/` 开头：原样。
 * - 相对路径：有根 → 拼到根下再做纯字符串规范化；没根 → 原样 +「（相对路径）」标注。
 * 「没有根 / home」只出现在测试里，或锚点还没取回来的时候。
 */
export function scopePath(...keys: string[]): FieldValue {
  return ({ args, workspaceRoot, home }) => {
    let raw: string | undefined;
    for (const key of keys) {
      raw = scalarText(readPath(args, key));
      if (raw !== undefined) break;
    }
    if (raw === undefined) return workspaceRoot ?? '(工作区根目录)';
    // `~` 固定按用户 home 展开，与有没有会话根无关；`~<name>` core 不可解析，原样。
    if (raw.startsWith('~')) {
      if (home === undefined || (raw !== '~' && !raw.startsWith('~/'))) return raw;
      return normalizeLexicalPath(raw === '~' ? home : `${home}/${raw.slice(2)}`);
    }
    if (raw.startsWith('/')) return raw;
    if (workspaceRoot === undefined) return `${raw}（相对路径）`;
    return normalizeLexicalPath(`${workspaceRoot}/${raw}`);
  };
}

/** 纯字符串的路径规范化：处理 `.`、`..`、重复斜杠，不访问文件系统（renderer 没有文件系统）。 */
export function normalizeLexicalPath(path: string): string {
  const absolute = path.startsWith('/');
  const segments: string[] = [];
  for (const segment of path.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (segments.length > 0 && segments[segments.length - 1] !== '..') segments.pop();
      else if (!absolute) segments.push('..');
      continue;
    }
    segments.push(segment);
  }
  const joined = segments.join('/');
  return absolute ? `/${joined}` : joined;
}

/** 字符串数组参数 → 逗号分隔的一行（inspect_json 的 pointers、WebSearch 的 allowed_domains）；不是字符串数组时 undefined。 */
export function stringListArg(path: string): FieldValue {
  return ({ args }) => {
    const value = readPath(args, path);
    if (!Array.isArray(value)) return undefined;
    const parts = value.filter((item): item is string => typeof item === 'string' && item.trim() !== '');
    return parts.length > 0 ? parts.join(', ') : undefined;
  };
}

/**
 * 读「结果侧」字段的公共前置：进行中还没有结果（undefined）、调用失败统一报「失败」
 * （错误原文在「原始数据」里），完成后才交给 read 读结果文本。计数 / 状态摘要类字段都走这里，
 * 失败态不会把半截结果算成「0 条」。
 */
export function readResult(tool: PairedTool, read: (resultText: string) => string | undefined): string | undefined {
  if (tool.status === 'loading') return undefined;
  if (tool.status === 'error') return '失败';
  return read(tool.resultText ?? '');
}

/** 结果里的非空行数（命中数 / 条数）；noMatch 是工具无命中时固定返回的那句，算 0。 */
export function countResultLines(resultText: string, noMatch: Iterable<string> = []): number {
  const trimmed = resultText.trim();
  if (trimmed === '') return 0;
  for (const text of noMatch) if (trimmed === text) return 0;
  return resultText.split('\n').filter((line) => line.trim() !== '').length;
}

/**
 * core 的分页 / 状态类工具在结果末尾附的一行机器可读元数据（`[transcript-meta] {json}`、
 * `[conversation-meta] {json}`、`[worker-status] [...]`）→ 解析值。只认最后一行里的这一标记；
 * 找不到 / 不是 JSON 时 undefined（结果可能被 maxResultChars 截掉了尾行）。
 */
export function resultMetaLine(resultText: string | undefined, tag: string): unknown {
  if (resultText === undefined) return undefined;
  const lines = resultText.split('\n');
  const marker = `[${tag}] `;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim();
    if (line.startsWith(marker)) {
      try {
        return JSON.parse(line.slice(marker.length)) as unknown;
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

function readPath(source: unknown, path: string): unknown {
  let current: unknown = source;
  for (const segment of path.split('.')) {
    if (!isPlainObject(current)) return undefined;
    current = current[segment];
  }
  return current;
}

/**
 * ACP worker 经 MCP 桥调用的工具，参数包在 `params` 里、外层挂着 toolName（有时再包一层 params）；
 * puppet / claude-code 的参数就在顶层。沿 params 往下取到最底下那层参数对象（与 progress-report
 * 的 progressFields 同一口径），一个 renderer 才能同时服务三个通道的同名工具。
 */
export function unwrapParams(args: Record<string, unknown>): Record<string, unknown> {
  let level: Record<string, unknown> = args;
  for (let depth = 0; depth < 3; depth++) {
    const inner = level.params;
    if (!isPlainObject(inner)) break;
    level = inner;
  }
  return level;
}

/** 行头摘要用：压成单行并截到 max 字符（超出加「…」）；空串返回 undefined。 */
export function oneLine(text: string, max = 120): string | undefined {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat === '') return undefined;
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/** 首个非空行（笔记、描述的摘要用）；没有返回 undefined。 */
export function firstLine(text: string): string | undefined {
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed !== '') return trimmed;
  }
  return undefined;
}

/** 行数：按换行切分后计数；空串为 0，末尾的换行不多算一行。 */
export function countLines(text: string): number {
  if (text === '') return 0;
  const lines = text.split('\n');
  return lines[lines.length - 1] === '' ? lines.length - 1 : lines.length;
}

/** 多行字段截断：超过 maxLines 行只留前 maxLines 行，末尾显式标注「还有 N 行」；未超或未设上限原样返回。 */
export function clipLines(text: string, maxLines?: number): string {
  if (maxLines === undefined) return text;
  const lines = text.split('\n');
  if (lines.length <= maxLines) return text;
  return `${lines.slice(0, maxLines).join('\n')}\n… 还有 ${lines.length - maxLines} 行（完整内容见「原始数据」）`;
}

/** 毫秒 → 人读时长：不足 1 秒写毫秒，否则一位小数的秒；非有限数字返回 undefined。 */
export function formatDuration(ms: unknown): string | undefined {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return undefined;
  return ms < 1000 ? `${Math.round(ms)} 毫秒` : `${(ms / 1000).toFixed(1)} 秒`;
}
