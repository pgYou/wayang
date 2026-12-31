import { EEntryType, type ConversationEntry, type ExecutionReport, type TaskDetail, type ToolCallRecord, type ToolResultRecord } from '@wayang-ai/protocol';
import type { AppendOnlyList } from '../infra/persistence/append-only-list';

type Call = {
  name: string;
  id: string;
  started?: number;
  ended?: number;
  entryId?: string;
  position?: number;
  command?: string;
  error?: string;
  exitCode?: number;
  status: ExecutionReport['commands'][number]['status'];
  operations?: ToolResultRecord['fileOperations'];
  path?: string;
  seen?: boolean;
  result?: boolean;
};

function preview(value: string): string {
  return value.slice(0, 1024).replace(/[\r\n\t]+/g, ' ')
    .replace(/(?:authorization|bearer|password|passwd|secret|token|api[-_]?key|cookie|--header| -H | -p |PRIVATE KEY|:\/\/[^/ ]+@).*/gi, '[redacted]')
    .replace(/\b[A-Z_][A-Z0-9_]*=\S+|\b(?:sk-|gh[pousr]_)[\w-]+/g, '[redacted]')
    .slice(0, 180);
}

function parse(text: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' ? value as Record<string, unknown> : {};
  } catch { return {}; }
}

export function emptyReport(coverage: ExecutionReport['coverage'], asOf: number): ExecutionReport {
  return {
    version: 1, phase: 'final', asOf, revision: 0, coverage, reasons: [],
    current: [], commands: [], tools: [], failures: [], files: [], unknownFileEffects: 0,
    totals: { calls: 0, failed: 0, files: 0 },
  };
}

/** Never retain raw arguments, output bodies or conversation entries in live state. */
export class TaskReportCollector {
  private calls = new Map<string, Call>();
  private usage = new Map<string, NonNullable<ExecutionReport['usage']>[number]>();
  private steps = 0;
  private revision = 0;
  private cursor: number;
  private reasons = new Set<string>();
  private finishReason?: string;
  private lastActivity?: ExecutionReport['lastActivity'];
  private latest?: string;

  constructor(private list: AppendOnlyList<ConversationEntry>, private source: NonNullable<TaskDetail['reportSource']>,
    private startedAt?: number, private workspace?: string) {
    this.cursor = source.start;
  }

  observe(record: ToolCallRecord | ToolResultRecord, position?: number, entryId?: string): void {
    try {
      const { toolCallId: id, toolName: name } = record;
      if (!id || typeof name !== 'string') { this.reasons.add('invalid tool identity'); return; }
      const c: Call = this.calls.get(id) ?? { name, id, status: 'running' };
      if (c.position !== undefined && position === undefined) return;
      if (position !== undefined) Object.assign(c, { position, entryId });
      if (record.startedAt && Number.isFinite(Date.parse(record.startedAt))) c.started ??= Date.parse(record.startedAt);
      if (record.endedAt) c.ended = Date.parse(record.endedAt);
      if ('arguments' in record) {
        c.seen = true;
        c.name = name;
        const args = parse(record.arguments);
        const path = args.file_path ?? args.path ?? args.filePath;
        if (typeof path === 'string') c.path = path;
        const cmd = Array.isArray(args.command) ? args.command.join(' ') : args.command ?? args.cmd;
        if (typeof cmd === 'string') c.command = preview(cmd);
        if (!c.result && record.status && record.status !== 'pending') c.status = record.status;
      } else {
        c.result = true;
        const output = record.output.value;
        const processResult = name === 'run_process' ? parse(output) : {};
        const code = /^Exit code (-?\d+)\b/.exec(output);
        c.exitCode = typeof processResult.exitCode === 'number' ? processResult.exitCode :
          code && /^bash$/i.test(name) ? Number(code[1]) : undefined;
        const failed = record.isError || record.status === 'failed' || output.startsWith('[ERROR]') ||
          !!c.exitCode || processResult.timedOut || processResult.signal || processResult.error ||
          (/^bash$/i.test(name) && output.startsWith('Exit code null'));
        c.status = record.status === 'cancelled' || output.startsWith('Exit code null\nCommand aborted:') ? 'cancelled' : failed ? 'failed' : 'succeeded';
        c.error = failed ? preview((typeof processResult.stderr === 'string' && processResult.stderr) || output || record.errorType || 'Tool failed') : undefined;
        c.operations = record.fileOperations?.filter(op => typeof op?.path === 'string' &&
          ['create', 'modify', 'delete'].includes(op.operation));
      }
      this.calls.set(id, c);
      this.latest = id;
      this.revision++;
    } catch { this.reasons.add('invalid tool record'); }
  }

  private consume(): void {
    try {
      const end = this.list.count();
      if (end < this.cursor) this.reasons.add('invalid transcript range');
      if (end - this.cursor > 2000) {
        this.cursor = end - 2000;
        this.reasons.add('transcript truncated');
      }
      while (this.cursor < end) {
        const entries = this.list.readRange(this.cursor + 1, Math.min(this.cursor + 32, end));
        if (!entries.length) { this.reasons.add('missing entries'); break; }
        for (const entry of entries) {
          this.cursor++;
          this.revision++;
          if (entry.turnId && entry.turnId !== this.source.turnId) {
            this.reasons.add('different turn');
            continue;
          }
          if (entry.type !== EEntryType.Assistant) continue;
          this.steps++;
          this.finishReason = entry.finishReason;
          this.lastActivity = { position: this.cursor, entryId: entry.uuid, outcome: entry.finishReason };
          this.latest = undefined;
          for (const call of entry.toolCalls ?? []) this.observe(call, this.cursor, entry.uuid);
          for (const result of entry.toolResults ?? []) this.observe(result, this.cursor, entry.uuid);
          const u = entry.message.usage;
          if (u) {
            const model = entry.model?.model;
            const total = this.usage.get(model ?? '') ?? { model };
            total.input = (total.input ?? 0) + u.inputTokens;
            total.output = (total.output ?? 0) + u.outputTokens;
            if (u.cachedInputTokens !== undefined) total.cacheRead = (total.cacheRead ?? 0) + u.cachedInputTokens;
            this.usage.set(model ?? '', total);
          }
        }
      }
    } catch { this.reasons.add('transcript unavailable'); }
  }

  snapshot(asOf: number, phase: ExecutionReport['phase'] = 'live', partial?: string): ExecutionReport {
    this.consume();
    const r = emptyReport('recorded', asOf);
    r.phase = phase;
    r.revision = this.revision;
    r.executionTurnId = this.source.turnId;
    r.range = { startExclusive: this.source.start, endInclusive: this.cursor };
    r.steps = this.steps;
    r.finishReason = this.finishReason;
    r.lastActivity = this.lastActivity;
    if (this.startedAt !== undefined) r.durationMs = Math.max(0, asOf - this.startedAt);
    if (this.usage.size) r.usage = Array.from(this.usage.values(), u => ({ ...u }));
    const tools = new Map<string, ExecutionReport['tools'][number]>();
    const files = new Map<string, ExecutionReport['files'][number]>();
    r.reasons = [...this.reasons];
    if (partial) r.reasons.push(partial);
    for (const c of this.calls.values()) {
      const { name, id: callId, position, entryId, exitCode } = c;
      const status = phase === 'final' && c.status === 'running' ? 'unresolved' : c.status;
      if (!c.seen || status === 'unresolved' || (phase === 'final' && !position)) r.coverage = 'partial';
      const tool = tools.get(name) ?? { name, calls: 0, succeeded: 0, failed: 0, running: 0, unresolved: 0, cancelled: 0 };
      tools.set(name, tool);
      tool.calls++;
      tool[status]++;
      const durationMs = c.started && c.ended ? Math.max(0, c.ended - c.started) : undefined;
      if (durationMs !== undefined) tool.durationMs = (tool.durationMs ?? 0) + durationMs;
      if (exitCode !== undefined) tool.lastExitCode = exitCode;
      if (callId === this.latest) r.lastActivity = { position, entryId, tool: name, outcome: status };
      if (status === 'running') r.current.push({ callId, tool: name, startedAt: c.started, preview: c.command });
      if (status === 'failed') r.failures.push({ name, callId, position, entryId, errorPreview: c.error ?? 'Tool failed' });
      if (c.command) r.commands.push({ callId, position, entryId, status, preview: c.command, durationMs, exitCode });
      if (status !== 'succeeded') {
        if (c.command) r.unknownFileEffects++;
        continue;
      }
      const operations: ToolResultRecord['fileOperations'] = c.operations?.slice() ?? [];
      if (!operations.length && c.path && ['write_file', 'edit_file', 'Edit', 'MultiEdit'].includes(name)) {
        operations.push({ path: c.path, operation: name === 'write_file' ? 'create' : 'modify' });
      }
      if (!operations.length && (c.command || !/^(read(_file)?|glob|grep|ls|list_directory|done|fail|update_progress)$/i.test(name))) r.unknownFileEffects++;
      for (const { path, operation } of operations) {
        const key = this.workspace && path.startsWith(this.workspace + '/') ? path.slice(this.workspace.length + 1) : path.replace(/^\.\//, '');
        const file: ExecutionReport['files'][number] = files.get(key) ?? { path: key, operations: [] };
        if (!file.operations.includes(operation)) file.operations.push(operation);
        files.set(key, file);
      }
    }
    if (r.reasons.length) r.coverage = 'partial';
    r.totals = { calls: this.calls.size, failed: r.failures.length, files: files.size };
    r.tools = [...tools.values()].slice(0, 20);
    r.files = [...files.values()].slice(0, 50);
    r.omitted = { tools: tools.size - r.tools.length, files: files.size - r.files.length,
      commands: Math.max(0, r.commands.length - 20), failures: Math.max(0, r.failures.length - 10) };
    r.commands = r.commands.slice(-20);
    r.failures = r.failures.slice(-10);
    return r;
  }
}

export function reportBrief(r?: ExecutionReport): string | undefined {
  if (!r || r.coverage === 'not_started') return undefined;
  if (r.coverage === 'unavailable') return 'Execution report unavailable';
  const last = r.lastActivity?.tool;
  return ('Execution (' + r.coverage + '): ' + (r.durationMs ?? '?') + 'ms, ' + r.steps + ' steps, ' +
    r.totals.calls + ' calls (' + r.totals.failed + ' failed), ' + r.totals.files + ' confirmed files' +
    (r.unknownFileEffects ? ', unknown file effects: ' + r.unknownFileEffects : '') +
    (last ? ', last tool: ' + preview(last) : '')).slice(0, 600);
}
