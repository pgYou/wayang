import type { PairedTool } from '../paired-tool';
import type { FieldValue, ToolRenderContext } from './registry';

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

/** 从 PairedTool 建渲染上下文：参数与结果各解析一次，字段函数只读现成的值。 */
export function buildToolRenderContext(tool: PairedTool): ToolRenderContext {
  return { tool, args: parseArgs(tool.callArgs), result: parseResult(tool.resultText) };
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

function readPath(source: unknown, path: string): unknown {
  let current: unknown = source;
  for (const segment of path.split('.')) {
    if (!isPlainObject(current)) return undefined;
    current = current[segment];
  }
  return current;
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
