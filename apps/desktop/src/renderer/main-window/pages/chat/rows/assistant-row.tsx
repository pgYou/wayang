import { memo, useMemo } from 'react';
import type { DisplayItem } from '@/renderer/shared/lib/display';
import { formatMessageTime } from '@/renderer/shared/lib/chat-metrics';
import { Badge } from '@/renderer/shared/components/ui/badge';
import { Thinking } from '@/renderer/shared/components/ui/thinking';
import { cn } from '@/renderer/shared/lib/cn';
import { MarkdownContent } from '../markdown/markdown-content';
import { pairToolSections } from './paired-tool';
import { AskRecordItem, isAskUserTool, parseAskRecord } from './ask-records';
import { isUpdateProgressTool, ProgressReportItem } from './progress-report';
import { PermissionDecisionRow, WorkerReplyRow } from './paired-events';
import {
  isPermissionDecisionTool,
  isWorkerAnswerTool,
  parsePermissionDecision,
  parseWorkerAnswer,
  type PairLookups,
} from './paired-events-model';
import { DefaultToolItem, getToolRenderer, ToolRendererItem } from './tool-renderers';

export type { PairedTool } from './paired-tool';

/**
 * Controller 输出 Borderless 撑开，按步骤里真实发生的顺序排：
 * - 思考过程：移植的 Thinking（loading 自动展开、结束自动收起）
 * - 正文：x-markdown 排版（无外框卡片）
 * - 工具调用：配对后的紧凑状态行，按 toolName 分发——成对事件与进度上报有自己的行（见 ask-records、
 *   paired-events、progress-report），其余查 tool-renderers 注册表：登记过的画结构化面板、未登记走默认兜底——
 *   一步之内模型先写字再调工具，所以正文在上、工具在下
 * - 操作栏（复制、点赞/点踩、时间戳）只在「连续 assistant 块的最后一条」渲染（`showActions`，
 *   由 ChatArea 依据块尾判定传入），且 hover 时才显现。
 *
 * `streaming` 由调用方传入（流式行由 ChatArea 单独渲染），不在 DisplayItem 上造字段。
 */
export const AssistantRow = memo(function AssistantRow({
  item,
  streaming = false,
  showActions = false,
  pinnedActions = false,
  pairs,
}: {
  item: DisplayItem;
  streaming?: boolean;
  /** 连续 assistant 块的最后一条才展示操作栏。 */
  showActions?: boolean;
  /** 拼接序列的最后一条 assistant：操作栏常驻展示（不需 hover）。 */
  pinnedActions?: boolean;
  /** 成对事件的双向索引（ChatArea 从时间线建）：回应行据此找到答给谁、问了什么。 */
  pairs?: PairLookups;
}) {
  const sections = item.sections ?? [];
  const content = sections.find((s) => s.kind === 'content');
  const reasoning = sections.find((s) => s.kind === 'reasoning');
  const pairedTools = useMemo(() => pairToolSections(sections), [sections]);

  // 仍在推理：流式中、有 reasoning、尚无正文也没有工具回来。
  const reasoningActive = streaming && Boolean(reasoning) && !content && pairedTools.length === 0;

  return (
    <div className="wayang-assistant-row group flex flex-col">
      {/* 思考过程：可折叠（loading 自动展开、结束自动收起）；耗时标签——
          进行中以 step 开始时刻（entry timestamp）起算，完成态用记录的
          timing.durationMs（历史会话同样有效）。 */}
      {reasoning && (
        <Thinking loading={reasoningActive} startedAt={item.timestamp} durationMs={item.thinkingMs}>
          <span className="whitespace-pre-wrap">{reasoning.text}</span>
        </Thinking>
      )}

      {/* Borderless Markdown prose body — before the tools: within one step the
          model writes first and calls tools after, so this is the order things
          happened in. (Tools used to sit above the text; fine for thin status
          lines, misleading once a step leads into an ask_user_question card.) */}
      {content && <MarkdownContent content={content.text} streaming={streaming} />}

      {pairedTools.length > 0 && (
        <div className={cn('flex flex-col gap-1', content && 'mt-2')}>
          {pairedTools.map((tool) => {
            // 成对事件不画成通用的工具行：controller 问用户是问答卡，回答 worker 提问 /
            // 处理权限申请是成对事件行（入参不是问题的形状时退回通用工具行）。
            // 进度上报（update_progress）也有自己的行：仪表盘图标 + message 可读文案。
            // claude-code / ACP worker 的名字带 MCP 前缀（mcp__wayang__update_progress），
            // isUpdateProgressTool 显式枚举了裸名与这个带前缀名；transcript 里的真实名不改写。
            if (isAskUserTool(tool.toolName) && parseAskRecord(tool.callArgs, tool.resultText)) {
              return <AskRecordItem key={tool.id} tool={tool} />;
            }
            if (isWorkerAnswerTool(tool.toolName)) {
              const { inquiryId } = parseWorkerAnswer(tool.callArgs);
              return (
                <WorkerReplyRow key={tool.id} tool={tool} inquiry={inquiryId ? pairs?.inquiries.get(inquiryId) : undefined} />
              );
            }
            if (isPermissionDecisionTool(tool.toolName)) {
              const { requestId } = parsePermissionDecision(tool.callArgs);
              return (
                <PermissionDecisionRow
                  key={tool.id}
                  tool={tool}
                  request={requestId ? pairs?.permissions.get(requestId) : undefined}
                />
              );
            }
            // 进度上报（update_progress）有自己的行：信封图标 + 可读文案（专属路由，见 progress-report）。
            // 其余工具按 toolName 查注册表（tool-renderers）：登记过的画结构化面板，未登记走默认兜底。
            if (isUpdateProgressTool(tool.toolName)) {
              return <ProgressReportItem key={tool.id} tool={tool} />;
            }
            const renderer = getToolRenderer(tool.toolName);
            if (renderer) return <ToolRendererItem key={tool.id} tool={tool} renderer={renderer} />;
            return <DefaultToolItem key={tool.id} tool={tool} />;
          })}
        </div>
      )}

      {item.interrupted && (
        <div className="mt-2">
          <Badge variant="destructive" data-testid="interrupted-badge">
            已被中断
          </Badge>
        </div>
      )}

      {/* 时间戳（块尾才渲染；最后一条常驻展示，其余 hover 显现）。 */}
      {content && showActions && (
        <div
          className={cn(
            'mt-1 flex h-6 items-center gap-1 text-[13px] text-muted-foreground transition-opacity',
            pinnedActions ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
          )}
        >
          {item.timestamp > 0 && (
            <span className="font-mono text-[12px] leading-none text-muted-foreground/70">
              {formatMessageTime(item.timestamp)}
            </span>
          )}
        </div>
      )}
    </div>
  );
});
