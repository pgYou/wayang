import { TerminalIcon } from 'lucide-react';
import type { PairedTool } from '../../paired-tool';
import { argText } from '../field-utils';
import type { ToolRenderer } from '../registry';

/**
 * worker 的 `bash`（packages/core tools/bash.ts）：参数只有 `command`；结果成功时是命令输出
 * （execSync 的 stdout，空输出时为「(no output)」），失败时工具不抛错、把
 * 「Exit code N\n<stderr>」当普通结果文本返回——所以退出状态要从结果首行读，不能只看 isError。
 */
const EXIT_CODE_RE = /^Exit code (\d+)/;

export const bashRenderer: ToolRenderer = {
  name: 'bash',
  icon: TerminalIcon,
  label: '执行命令',
  summary: argText('command'),
  fields: [
    { key: 'command', label: '命令', kind: 'code', maxLines: 20, value: argText('command') },
    { key: 'exit', label: '退出状态', value: ({ tool }) => exitStatus(tool) },
    // 输出可能很长（构建日志）：主面板只留前 40 行，完整输出在「原始数据」里。
    { key: 'output', label: '输出', kind: 'code', muted: true, output: true, maxLines: 40, value: ({ tool }) => tool.resultText },
  ],
};

function exitStatus(tool: PairedTool): string | undefined {
  if (tool.status === 'loading') return undefined;
  if (tool.status === 'error') return '失败';
  const match = EXIT_CODE_RE.exec(tool.resultText ?? '');
  return match ? `失败（退出码 ${match[1]}）` : '成功';
}
