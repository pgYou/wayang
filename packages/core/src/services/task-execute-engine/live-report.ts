import type { ExecutionReport, TaskDetail } from '@wayang-ai/protocol';
import type { WorkerState } from '../agents/worker-state';
import { TaskReportCollector } from '../task-report';

/** Coalesce state changes on the existing, non-persistent activeWorkers stream. */
export function liveReport(state: WorkerState, task: TaskDetail, turnId: string, publish: (report: ExecutionReport) => void) {
  const source = { start: state.conversation.count(), turnId };
  const collector = new TaskReportCollector(state.conversation, source, task.startedAt, task.workspace?.path);
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sent = -1;
  const changed = () => {
    timer ??= setTimeout(() => {
      timer = undefined;
      if (closed) return;
      const report = collector.snapshot(Date.now());
      if (report.revision === sent) return;
      sent = report.revision;
      publish(report);
    }, 150);
  };
  const off = state.on('conversation', changed, { limit: 1 });
  state.reportTool = record => {
    if (closed) return;
    collector.observe(record);
    changed();
  };
  return {
    source, collector,
    close() {
      closed = true;
      off();
      state.reportTool = undefined;
      clearTimeout(timer);
    },
  };
}
