import {
  MessageCircleQuestionIcon,
  MessageCircleReplyIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  ShieldXIcon,
} from 'lucide-react';
import type { DisplayItem } from '@/renderer/shared/lib/display';
import { plainText } from './ask-records';
import { LinePre, LineText } from './line-parts';
import { DeliveryError, MoreBlock, PairEventRow, PairJump, RequestSummary, TaskLine } from './paired-event-line';
import {
  decisionOfTool,
  pairKey,
  replyOfTool,
  requestState,
  responseState,
  shortHandle,
  type PairResponse,
  type PermissionRequestRef,
  type WorkerInquiryRef,
} from './paired-events-model';
import type { PairedTool } from './paired-tool';

/**
 * 成对事件行——worker 发起 ⇄ controller 回应，两对：
 * - 提问：worker 的 ask_question（worker_inquiry 信号）⇄ controller 的 respond_inquiry；
 * - 权限申请：worker 的 permission_request 信号 ⇄ controller 的 respond_permission。
 *
 * 以 controller 工具行为母版（同一套行头按钮、折叠、展开卡）：行头是「语义图标 +
 * 胶囊标签 + 一句摘要」，颜色说状态（骨架见 paired-event-line）：
 * - 气泡问号 → 气泡回复（提问这对）；盾牌感叹号 → 盾牌对勾 / 叉（权限这对）；
 * - 胶囊写明是哪条消息：🧸 提问、回复 🧸 提问、🧸 权限申请、批准 / 拒绝 🧸 权限申请。
 *
 * 展开卡只摆这一行自己的正文：请求行是问题 / 申请（次要信息——背景、原始调用——默认
 * 折叠），回应行是答复 / 决定，并带一个跳转锚点回到被回应的那一行（另一半的内容在它
 * 自己的行里，不在这里重复）；底部一行小字是任务与 worker。
 *
 * 两半各在自己的入口渲染（signal-row / assistant-row），靠 ChatArea 建的
 * PairLookups 互相找到对方：回应行据此知道答给谁，请求行的状态跟着回应走。
 */

/** `Bash {"command": "rm -rf build"}`：参数短就压成一行，长了才展开。 */
export function formatToolCall(toolName: string | undefined, args: Record<string, unknown> | undefined): string {
  const name = toolName ?? 'tool';
  try {
    const compact = JSON.stringify(args ?? {});
    if (compact.length <= 72) return `${name} ${compact}`;
    return `${name} ${JSON.stringify(args, null, 2)}`;
  } catch {
    return `${name} ${String(args)}`;
  }
}

/**
 * worker 提问（ask_question）：`🧸 提问`。状态跟着 controller 的 respond_inquiry 走；
 * inquiry_timeout 信号也走这一行——行头直接写明超时，并与原提问行用同一个短号。
 */
export function WorkerQuestionRow({
  item,
  response,
  context,
  expired,
  timeoutNotice,
}: {
  item: DisplayItem;
  /** 时间线里 controller 的 respond_inquiry（还没出现则没有）。 */
  response?: PairResponse;
  /** 背景只挂在提问信号上：渲染「提问超时」行时从索引里取。 */
  context?: string;
  /** 没等到答复：超时信号到了，或这一行就是那条超时信号。 */
  expired?: boolean;
  /** 这一行是 inquiry_timeout 信号本身。 */
  timeoutNotice?: boolean;
}) {
  const inquiry = item.inquiryMeta;
  const question = plainText(inquiry?.question ?? item.content);
  const background = inquiry?.context ?? context;
  const id = timeoutNotice ? 'inquiry-timeout' : 'worker-question';
  return (
    <PairEventRow
      testId={id}
      cardTestId={`${id}-card`}
      state={requestState(response, expired)}
      Lead={MessageCircleQuestionIcon}
      emoji={item.emoji}
      noun="提问"
      summary={timeoutNotice ? '提问超时，worker 已自行继续' : <RequestSummary taskTitle={item.taskTitle} text={question} />}
      expansionKey={item.id}
      pairKey={inquiry ? pairKey('inquiry', inquiry.inquiryId) : undefined}
    >
      <LineText testId={timeoutNotice ? 'inquiry-timeout-question' : 'worker-question-text'}>{question}</LineText>
      {background && (
        <MoreBlock label="背景" testId={`${id}-context`}>
          <LineText muted testId={`${id}-context-text`}>
            {plainText(background)}
          </LineText>
        </MoreBlock>
      )}
      <TaskLine
        taskTitle={item.taskTitle}
        workerType={item.workerType}
        handle={inquiry ? shortHandle(inquiry.inquiryId) : undefined}
      />
    </PairEventRow>
  );
}

/** worker 的权限申请：`🧸 权限申请`。状态跟着 controller 的 respond_permission 走。 */
export function PermissionRequestRow({
  item,
  response,
}: {
  item: DisplayItem;
  /** 时间线里 controller 的 respond_permission（还没出现则没有）。 */
  response?: PairResponse;
}) {
  const meta = item.permissionMeta;
  const description = meta?.description ?? item.content;
  return (
    <PairEventRow
      testId="permission-request"
      cardTestId="permission-request-card"
      state={requestState(response)}
      Lead={ShieldAlertIcon}
      emoji={item.emoji}
      noun="权限申请"
      summary={<RequestSummary taskTitle={item.taskTitle} text={description} />}
      expansionKey={item.id}
      pairKey={meta ? pairKey('permission', meta.requestId) : undefined}
    >
      {description && <LineText testId="permission-request-description">{description}</LineText>}
      {meta && (
        <MoreBlock label="调用" testId="permission-request-call">
          <LinePre testId="permission-request-call-args">{formatToolCall(meta.toolName, meta.toolArgs)}</LinePre>
        </MoreBlock>
      )}
      <TaskLine
        taskTitle={item.taskTitle}
        workerType={item.workerType}
        handle={meta ? shortHandle(meta.requestId) : undefined}
      />
    </PairEventRow>
  );
}

/**
 * controller 回答 worker 提问：`回复 🧸 提问`，摘要就是给它的答复。展开卡只摆答复本身
 * ——worker 的问题在它自己的行里，这里给一个跳转锚点回去看。
 */
export function WorkerReplyRow({ tool, inquiry }: { tool: PairedTool; inquiry?: WorkerInquiryRef }) {
  const { inquiryId, response } = replyOfTool(tool);
  const answer = plainText(response.answer ?? '');
  return (
    <PairEventRow
      expansionKey={tool.id}
      testId="worker-answer"
      cardTestId="worker-answer-card"
      state={responseState(response)}
      Lead={MessageCircleReplyIcon}
      verb="回复"
      emoji={inquiry?.emoji}
      noun="提问"
      summary={answer}
    >
      {answer && <LineText testId="worker-answer-reply">{answer}</LineText>}
      {inquiryId && <PairJump target={pairKey('inquiry', inquiryId)} label="查看提问" testId="worker-answer-jump" />}
      <DeliveryError tool={tool} testId="worker-answer-error" />
      <TaskLine
        taskTitle={inquiry?.taskTitle}
        workerType={inquiry?.workerType}
        handle={inquiry ? shortHandle(inquiry.inquiryId) : undefined}
      />
    </PairEventRow>
  );
}

/**
 * controller 处理权限申请：`批准 🧸 权限申请` / `拒绝 🧸 权限申请`。批驳来自调用
 * 参数（所以调用还在执行时标签就已经写明）；拒绝时摘要是理由。展开卡只摆决定本身
 * ——申请内容在它自己的行里，这里给一个跳转锚点回去看。
 */
export function PermissionDecisionRow({
  tool,
  request,
}: {
  tool: PairedTool;
  /** 被处理的申请（时间线里没找到则没有）。 */
  request?: PermissionRequestRef;
}) {
  const { requestId, response } = decisionOfTool(tool);
  const decided = typeof response.approved === 'boolean';
  const denied = response.approved === false;
  const decision = !decided ? '' : denied ? (response.reason ? `已拒绝 · ${response.reason}` : '已拒绝') : '已批准';
  return (
    <PairEventRow
      expansionKey={tool.id}
      testId="permission-decision"
      cardTestId="permission-decision-card"
      state={responseState(response)}
      Lead={denied ? ShieldXIcon : decided ? ShieldCheckIcon : ShieldAlertIcon}
      verb={decided ? (denied ? '拒绝' : '批准') : undefined}
      emoji={request?.emoji}
      noun="权限申请"
      summary={(denied ? response.reason : undefined) ?? request?.description ?? requestId}
    >
      {decision && <LineText testId="permission-decision-text">{decision}</LineText>}
      {requestId && <PairJump target={pairKey('permission', requestId)} label="查看申请" testId="permission-decision-jump" />}
      <DeliveryError tool={tool} testId="permission-decision-error" />
      <TaskLine
        taskTitle={request?.taskTitle}
        workerType={request?.workerType}
        handle={requestId ? shortHandle(requestId) : undefined}
      />
    </PairEventRow>
  );
}
