import { TerminalIcon } from 'lucide-react';
import { formatDuration, oneLine } from '../field-utils';
import type { ToolRenderContext, ToolRenderer } from '../registry';

/**
 * worker 的 `run_process`（packages/core tools/run-process.ts）：`command` 是 argv 数组（不经 shell），
 * 结果是 JSON 字符串——前台 `{ exitCode, signal, stdout, stderr, durationMs }`，后台 `{ pid, logFile }`。
 * 与 `bash` 同是「执行命令」，同一图标与标签，字段按各自的结果形态读。
 */
export const runProcessRenderer: ToolRenderer = {
  name: 'run_process',
  icon: TerminalIcon,
  label: '执行命令',
  summary: ({ args }) => commandLine(args.command),
  fields: [
    { key: 'command', label: '命令', kind: 'code', maxLines: 20, value: ({ args }) => commandLine(args.command) },
    { key: 'cwd', label: '工作目录', kind: 'code', value: ({ args }) => argString(args.cwd) },
    {
      key: 'mode',
      label: '运行方式',
      value: ({ args }) => (typeof args.background === 'boolean' ? (args.background ? '后台（输出写入日志文件）' : '前台') : undefined),
    },
    { key: 'exit', label: '退出状态', value: exitStatus },
    { key: 'duration', label: '耗时', value: ({ result }) => formatDuration(field(result, 'durationMs')) },
    { key: 'log', label: '日志文件', kind: 'code', value: ({ result }) => argString(field(result, 'logFile')) },
    { key: 'output', label: '输出', kind: 'code', muted: true, output: true, maxLines: 40, value: output },
  ],
};

/** argv 数组 → 一行命令文本（压成单行、截断）；不是字符串数组时 undefined。 */
function commandLine(value: unknown): string | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const parts = value.filter((part): part is string => typeof part === 'string');
  return parts.length > 0 ? oneLine(parts.join(' ')) : undefined;
}

function argString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function field(source: unknown, key: string): unknown {
  return typeof source === 'object' && source !== null ? (source as Record<string, unknown>)[key] : undefined;
}

function exitStatus({ tool, result }: ToolRenderContext): string | undefined {
  if (tool.status === 'loading') return undefined;
  if (tool.status === 'error') return '失败';
  const pid = field(result, 'pid');
  if (typeof pid === 'number') return `已启动（pid ${pid}）`;
  const error = field(result, 'error');
  if (typeof error === 'string') return `失败（${error}）`;
  const code = field(result, 'exitCode');
  const signal = field(result, 'signal');
  if (typeof code === 'number') return code === 0 ? '成功（退出码 0）' : `失败（退出码 ${code}）`;
  if (typeof signal === 'string') return `失败（信号 ${signal}）`;
  return undefined;
}

/** 前台结果里的 stdout / stderr 分段拼出输出；结果不是 JSON（旧记录 / 异常）就退回原始结果文本。 */
function output({ tool, result }: ToolRenderContext): string | undefined {
  if (typeof result !== 'object' || result === null) return tool.resultText;
  const stdout = field(result, 'stdout');
  const stderr = field(result, 'stderr');
  const parts: string[] = [];
  if (typeof stdout === 'string' && stdout !== '') parts.push(stdout);
  if (typeof stderr === 'string' && stderr.trim() !== '') parts.push(`[stderr]\n${stderr}`);
  return parts.length > 0 ? parts.join('\n') : undefined;
}
