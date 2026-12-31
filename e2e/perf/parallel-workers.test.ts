import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import inspector from 'node:inspector';
import {
  encodeChatCompletionSSE,
  isControllerRequest,
  isWorkerRequest,
  type ChatRequestBody,
  type ResolvedToolCall,
} from '@/__tests__/fake-openai-provider';
import { RpcClient } from '../../packages/protocol/dist/rpc/rpc-client.js';
import { createStreamTransport } from '../../packages/protocol/dist/rpc/transport.js';
import { METHOD, NOTIFY } from '../../packages/protocol/dist/rpc/protocol.js';
import type { WayangConfig } from '../../packages/protocol/dist/types/index.js';
import { runWayangServer } from '../../packages/core/dist/server/wayang-server.js';

/**
 * #121 压测：并行 worker 时 core 卡不卡、一步输出完多久才看得到。
 *
 * 进程内起真实的 wayang server（Supervisor、controller、puppet worker 都是真的），LLM 换成
 * 一个有状态的假模型：controller 第一轮派 N 个任务、之后一律 finish_turn；每个 worker 跑
 * 固定几步，每步流式输出一段文字再调一个工具（update_progress 或 bash），最后 done。
 * 脚本扮演桌面客户端：订阅 controller 对话，给每个出现的 worker 订阅对话，每 100ms 发一次
 * GET_STATUS 量 RPC 往返。
 *
 * 量四样：事件循环延迟、RPC 往返、状态事件的条数和字节、一步输出完到页面看得到的延迟。
 *
 * 默认不跑（CI 也不跑）。用法：
 *   WAYANG_PERF=1 pnpm exec vitest run --config e2e.config.ts e2e/perf
 *   WAYANG_PERF_SCENARIOS=stream,bash,bash-long   WAYANG_PERF_N=1,2,4,8
 *   WAYANG_PERF_CPU=1  另采一份 CPU profile，打印自身耗时最高的函数
 */

interface Scenario {
  /** 每个 worker 跑几步（不含最后 done 那一步）。 */
  steps: number;
  /** 每步流式输出的字符数。 */
  charsPerStep: number;
  /** 假模型每输出一块（8 个字符）隔多久。 */
  pieceDelayMs: number;
  /** 每步调的工具：update_progress，或 bash 跑一条命令。 */
  tool: 'progress' | 'bash';
  bashCommand?: string;
  /** controller 每次被信号唤醒时也流式输出一段文字（worker 被唤醒的次数 × N）。 */
  controllerStreams?: boolean;
}

const SCENARIOS: Record<string, Scenario> = {
  stream: { steps: 2, charsPerStep: 1200, pieceDelayMs: 25, tool: 'progress', controllerStreams: true },
  bash: { steps: 3, charsPerStep: 400, pieceDelayMs: 25, tool: 'bash', bashCommand: 'sleep 0.5' },
  'bash-long': { steps: 1, charsPerStep: 400, pieceDelayMs: 25, tool: 'bash', bashCommand: 'sleep 3' },
};

type Message = { role: string; content: string };
interface StreamEnd { worker: number; step: number; at: number }

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const percentile = (values: number[], rank: number): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((rank / 100) * sorted.length))] ?? 0;
};
const spread = (values: number[]) => ({ samples: values.length, p50: r(percentile(values, 50)), p95: r(percentile(values, 95)), max: r(Math.max(0, ...values)) });
const r = (n: number): number => Math.round(n * 10) / 10;
const workerTitle = (worker: number): string => `PERF-WORKER-${worker}`;
const stepKey = (worker: number, step: number, steps: number): string => (step <= steps ? `W${worker} STEP ${step}` : `W${worker} done`);

/** 有状态的假模型：按请求里的内容决定这一步回什么。 */
function startModel(scenario: Scenario, workers: number) {
  const streamEnds: StreamEnd[] = [];
  const requestKinds: Record<string, number> = {};

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      void (async () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as ChatRequestBody;
        const messages = (body.messages ?? []) as Message[];
        const done = messages.filter((m) => m.role === 'assistant').length;
        let text = '';
        let toolCalls: ResolvedToolCall[] = [];
        let worker = 0;
        let step = 0;

        if (isWorkerRequest(body)) {
          const firstUser = messages.find((m) => m.role === 'user')?.content ?? '';
          worker = Number(/PERF-WORKER-(\d+)/.exec(firstUser)?.[1] ?? 0);
          step = done + 1;
          requestKinds.worker = (requestKinds.worker ?? 0) + 1;
          if (step <= scenario.steps) {
            text = `W${worker} STEP ${step} ` + 'lorem ipsum dolor sit amet '.repeat(Math.ceil(scenario.charsPerStep / 27)).slice(0, scenario.charsPerStep);
            toolCalls = scenario.tool === 'bash'
              ? [{ name: 'bash', args: { command: scenario.bashCommand ?? 'true' } }]
              : [{ name: 'update_progress', args: { message: `step ${step} of ${scenario.steps}` } }];
          } else {
            text = `W${worker} done`;
            toolCalls = [{ name: 'done', args: { summary: `worker ${worker} finished` } }];
          }
        } else if (isControllerRequest(body)) {
          requestKinds.controller = (requestKinds.controller ?? 0) + 1;
          if (done > 0 && scenario.controllerStreams) text = `controller note ${done} ` + 'lorem ipsum dolor sit amet '.repeat(Math.ceil(scenario.charsPerStep / 27)).slice(0, scenario.charsPerStep);
          toolCalls = done === 0
            ? Array.from({ length: workers }, (_, i) => ({
                name: 'add_task',
                args: { title: workerTitle(i + 1), description: `${workerTitle(i + 1)}: run the scripted steps`, priority: 'normal' },
              }))
            : scenario.controllerStreams ? [] : [{ name: 'finish_turn', args: {} }];
        } else {
          requestKinds.other = (requestKinds.other ?? 0) + 1;
          text = 'SUMMARY';
        }

        if (body.stream !== true) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            id: 'chatcmpl-fake', object: 'chat.completion', created: 1, model: 'fake',
            choices: [{
              index: 0,
              message: {
                role: 'assistant', content: text,
                ...(toolCalls.length > 0 && {
                  tool_calls: toolCalls.map((call, i) => ({ id: `call-fake-${i}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) } })),
                }),
              },
              finish_reason: toolCalls.length > 0 ? 'tool_calls' : 'stop',
            }],
            usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
          }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
        for (const frame of encodeChatCompletionSSE({ match: () => false, text }, toolCalls)) {
          // 只在正文块之间等：模型每秒吐 1000 / pieceDelayMs 块。
          if (frame.includes('"delta":{"content":"') && frame.length > 45) await sleep(scenario.pieceDelayMs);
          res.write(frame);
        }
        res.end();
        if (worker > 0) streamEnds.push({ worker, step, at: performance.now() });
      })().catch((err: unknown) => {
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: `perf model failed: ${String(err)}` } }));
        }
      });
    });
  });
  return new Promise<{ baseURL: string; streamEnds: StreamEnd[]; requestKinds: Record<string, number>; close: () => Promise<void> }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
        streamEnds,
        requestKinds,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

interface StateEventPayload { subscriptionId: string; target: string; path: string; data: unknown }
interface ListChangeLike { appended?: Array<Record<string, unknown>>; committed?: Record<string, unknown>; pending?: unknown }
interface Line {
  scenario: string;
  workers: number;
  totalMs: number;
  eventLoop: { p50: number; p95: number; p99: number; max: number; over50ms: number; over100ms: number; over500ms: number; blockedMs: number };
  rpcRoundTrip: ReturnType<typeof spread>;
  rpcWait: ReturnType<typeof spread> & { over500ms: number };
  subs: { workers: number; subscribed: number; errors: string[] };
  events: Record<string, { count: number; mb: number }>;
  stepToVisible: ReturnType<typeof spread>;
  doneToController: ReturnType<typeof spread>;
  requests: Record<string, number>;
}

interface CpuProfile {
  nodes: Array<{ id: number; callFrame: { functionName: string; url: string; lineNumber: number } }>;
  samples: number[];
  timeDeltas: number[];
}

async function run(scenario: Scenario, name: string, workers: number, cpuProfile: boolean): Promise<Line> {
  const model = await startModel(scenario, workers);
  const root = mkdtempSync(join(tmpdir(), 'wayang-perf-'));
  const dataDir = join(root, 'home');
  const workspaceDir = join(root, 'ws');
  mkdirSync(dataDir);
  mkdirSync(workspaceDir);
  const config = {
    providers: { fake: { baseURL: model.baseURL, apiKey: 'perf-key' } },
    models: { fake: { provider: 'fake', name: 'fake-model' } },
    controller: { model: 'fake' },
    worker: { model: 'fake', maxConcurrency: workers },
  } as WayangConfig;

  const serverIn = new PassThrough();
  const serverOut = new PassThrough();
  const client = new RpcClient(createStreamTransport(serverOut, serverIn));
  client.on('ready', p => { if (p.stage === 'configLoaded') void client.request('activate_session', { mode: 'new' }); });
  const ready = new Promise<void>((resolve) => client.on(NOTIFY.READY, (p) => p.stage === 'sessionStarted' && resolve()));
  void runWayangServer(
    { config, dataDir, workspaceDir, session: { mode: 'new' }, logLevel: 'silent' },
    { stdin: serverIn, stdout: serverOut },
  );
  await Promise.race([ready, sleep(20_000).then(() => { throw new Error('server not ready'); })]);

  // --- 观测：事件循环、RPC 往返、状态事件、时间线 ---
  const histogram = monitorEventLoopDelay({ resolution: 20 });
  // 迟到探针：每 20ms 该醒一次，醒了量自己迟到了多久。事件循环被卡住时排着的只有
  // 一个定时器，所以「迟到超过 50ms 的那些加起来」约等于总共被卡住的时间。
  const lags: number[] = [];
  let due = performance.now() + 20;
  const lagProbe = setInterval(() => {
    const now = performance.now();
    lags.push(Math.max(0, now - due));
    due = now + 20;
  }, 20);
  const rpc: number[] = [];
  const rpcWait: number[] = [];

  const events: Record<string, { count: number; bytes: number }> = {};
  const controllerSub = (await client.request<{ subscriptionId: string }>(METHOD.SUBSCRIBE, { target: 'controllerAgent', path: 'conversation', limit: 200 })).subscriptionId;
  const workerSubs = new Map<string, string>(); // subscriptionId → workerId
  const subErrors: string[] = [];
  const subAttempts: string[] = [];
  const taskOfWorker = new Map<string, string>(); // workerId → taskId
  const taskOfTitle = new Map<string, string>(); // PERF-WORKER-n → taskId
  const stepVisible = new Map<string, number>(); // `W1 STEP 2` / `W1 done` → 页面看到的时间
  const completionSeen = new Map<string, number>(); // taskId → controller 页面看到 worker_completed 的时间
  let historyDone = 0;

  client.on(NOTIFY.STATE_EVENT, (raw: unknown) => {
    const p = raw as StateEventPayload;
    const now = performance.now();
    if (p.target === 'engine' && p.path === 'activeWorkers' && Array.isArray(p.data)) {
      for (const w of p.data as Array<{ workerId: string; taskId: string; taskTitle: string }>) {
        if (taskOfWorker.has(w.workerId)) continue;
        taskOfWorker.set(w.workerId, w.taskId);
        taskOfTitle.set(w.taskTitle, w.taskId);
        subAttempts.push(w.workerId);
        // 同进程的管道是同步的：这条事件送到时引擎还没走到建实例那一步。真客户端隔着一个
        // 进程，不会撞上；这里等一拍再订阅。
        void sleep(5).then(() => client.request<{ subscriptionId: string }>(METHOD.SUBSCRIBE, { target: 'worker', workerId: w.workerId, path: 'conversation', limit: 200 }))
          .then(({ subscriptionId }) => { workerSubs.set(subscriptionId, w.workerId); }, (err: unknown) => { subErrors.push(String(err)); });
      }
      return;
    }
    if (p.target === 'engine' && p.path === 'tasks.history') {
      if (Array.isArray(p.data)) historyDone = (p.data as Array<{ status?: string }>).filter((t) => t.status === 'completed' || t.status === 'failed').length;
      return;
    }
    const change = p.data as ListChangeLike | null;
    const kind = change && typeof change === 'object'
      ? change.appended ? 'appended' : change.committed ? 'committed' : 'pending' in change ? 'pending' : 'other'
      : 'other';
    const key = `${p.target === 'worker' ? 'worker' : p.target} ${kind}`;
    events[key] ??= { count: 0, bytes: 0 };
    events[key].count += 1;
    events[key].bytes += JSON.stringify(p.data ?? null).length;
    if (p.target === 'worker') {
      // puppet worker 不流式（collectLoop）：一步结束才整条落下来，走的是 appended。
      const landed = [...(change?.appended ?? []), ...(change?.committed ? [change.committed] : [])];
      for (const entry of landed) {
        const content = String((entry.message as { content?: string } | undefined)?.content ?? '');
        for (const hit of content.match(/W\d+ (?:STEP \d+|done)/g) ?? []) stepVisible.set(hit, now);
      }
    }
    if (p.subscriptionId === controllerSub && change?.appended) {
      for (const entry of change.appended) {
        if (entry.type === 'signal' && entry.subtype === 'worker_completed') completionSeen.set(String(entry.taskId), now);
      }
    }
  });
  await client.request(METHOD.SUBSCRIBE, { target: 'engine', path: 'activeWorkers' });
  await client.request(METHOD.SUBSCRIBE, { target: 'engine', path: 'tasks.history' });

  const profiler = cpuProfile ? new inspector.Session() : undefined;
  if (profiler) {
    profiler.connect();
    const post = (method: string, params?: object) => new Promise<void>((resolve) => profiler.post(method as 'Profiler.enable', params as never, () => resolve()));
    await post('Profiler.enable');
    await post('Profiler.setSamplingInterval', { interval: 500 });
    await post('Profiler.start');
  }

  histogram.enable();
  const started = performance.now();
  // RPC 往返：每 100ms 一次最便宜的请求。
  let pingDue = performance.now() + 100;
  const ping = setInterval(() => {
    const now = performance.now();
    // 同进程里，事件循环卡住期间这个请求根本发不出去；它迟到了多久，就是一个在那一刻
    // 到达的请求要等多久。
    rpcWait.push(Math.max(0, now - pingDue));
    pingDue = now + 100;
    void client.request(METHOD.GET_STATUS).then(() => rpc.push(performance.now() - now), () => undefined);
  }, 100);
  await client.request(METHOD.SUBMIT_INPUT, { text: `run the perf scenario with ${workers} workers` });
  const deadline = started + 240_000;
  while (historyDone < workers && performance.now() < deadline) await sleep(100);
  // 等最后几条事件落到客户端。
  await sleep(500);
  const totalMs = performance.now() - started;
  // controller 被信号唤醒后要把手头这轮跑完才处理下一条，完成的信号可能排在后面：
  // 再等它把 N 条完成信号都写进对话（最多 3 秒），时间线才量得全。总耗时在上面就记下了。
  const settleBy = performance.now() + 3_000;
  while (completionSeen.size < workers && performance.now() < settleBy) await sleep(100);
  clearInterval(ping);
  clearInterval(lagProbe);
  histogram.disable();
  const loop = {
    over50: lags.filter((ms) => ms > 50).length,
    over100: lags.filter((ms) => ms > 100).length,
    over500: lags.filter((ms) => ms > 500).length,
    blockedMs: lags.filter((ms) => ms > 50).reduce((a, b) => a + b, 0),
  };

  // 一步输出完 → worker 页面看到这一步：假模型写完那一步的响应，到客户端收到它的转正。
  const stepToVisible: number[] = [];
  for (const end of model.streamEnds) {
    const seen = stepVisible.get(stepKey(end.worker, end.step, scenario.steps));
    if (seen !== undefined) stepToVisible.push(seen - end.at);
  }
  // worker 最后一步输出完 → controller 页面看到它完成的信号。
  const doneToController: number[] = [];
  for (const end of model.streamEnds.filter((e) => e.step > scenario.steps)) {
    const seen = completionSeen.get(taskOfTitle.get(workerTitle(end.worker)) ?? '');
    if (seen !== undefined) doneToController.push(seen - end.at);
  }

  const line: Line = {
    scenario: name,
    workers,
    totalMs: r(totalMs),
    eventLoop: {
      p50: r(histogram.percentile(50) / 1e6), p95: r(histogram.percentile(95) / 1e6),
      p99: r(histogram.percentile(99) / 1e6), max: r(histogram.max / 1e6),
      over50ms: loop.over50, over100ms: loop.over100, over500ms: loop.over500, blockedMs: r(loop.blockedMs),
    },
    rpcRoundTrip: spread(rpc),
    rpcWait: { ...spread(rpcWait), over500ms: rpcWait.filter((ms) => ms > 500).length },
    subs: { workers: subAttempts.length, subscribed: workerSubs.size, errors: subErrors.slice(0, 3) },
    events: Object.fromEntries(Object.entries(events).map(([key, v]) => [key, { count: v.count, mb: r(v.bytes / 1_048_576 * 100) / 100 }])),
    stepToVisible: spread(stepToVisible),
    doneToController: spread(doneToController),
    requests: { ...model.requestKinds },
  };

  if (profiler) {
    const { profile } = await new Promise<{ profile: CpuProfile }>((resolve) => profiler.post('Profiler.stop', (_err, result) => resolve(result as never)));
    profiler.disconnect();
    const outDir = join(process.cwd(), '.agents', 'tmp', '121-perf');
    mkdirSync(outDir, { recursive: true });
    const file = join(outDir, `${name}-N${workers}.cpuprofile`);
    writeFileSync(file, JSON.stringify(profile));
    // 自身耗时：每个采样记在它所在的那个函数上。
    const self = new Map<number, number>();
    profile.samples.forEach((id, i) => self.set(id, (self.get(id) ?? 0) + (profile.timeDeltas[i] ?? 0)));
    const totalUs = [...self.values()].reduce((a, b) => a + b, 0) || 1;
    const top = [...self.entries()]
      .map(([id, us]) => ({ us, frame: profile.nodes.find((n) => n.id === id)?.callFrame }))
      .filter((e): e is { us: number; frame: CpuProfile['nodes'][number]['callFrame'] } => Boolean(e.frame))
      .sort((a, b) => b.us - a.us)
      .slice(0, 18)
      .map((e) => `${(e.us / totalUs * 100).toFixed(1).padStart(5)}%  ${e.frame.functionName || '(anonymous)'}  ${String(e.frame.url).split('/').slice(-2).join('/')}:${e.frame.lineNumber + 1}`);
    console.log(`PERF cpu ${name} N=${workers} → ${file}\nPERF cpu top self time:\n  ${top.join('\n  ')}`);
  }

  await client.request(METHOD.SHUTDOWN).catch(() => undefined);
  await sleep(200);
  await model.close();
  rmSync(root, { recursive: true, force: true });
  return line;
}

const enabled = process.env.WAYANG_PERF === '1';

describe.runIf(enabled)('#121 perf: parallel puppet workers', () => {
  beforeAll(() => {
    // SHUTDOWN 最后会 process.exit；进程内跑，拦掉。
    vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  });
  afterAll(() => {
    vi.restoreAllMocks();
  });

  it('measures event loop delay, RPC round trips, event volume and time to visible', async () => {
    const names = (process.env.WAYANG_PERF_SCENARIOS ?? 'stream,bash,bash-long').split(',').filter((n) => SCENARIOS[n]);
    const counts = (process.env.WAYANG_PERF_N ?? '1,2,4,8').split(',').map(Number);
    const lines: Line[] = [];
    for (const name of names) {
      for (const workers of counts) {
        const line = await run(SCENARIOS[name]!, name, workers, process.env.WAYANG_PERF_CPU === '1');
        lines.push(line);
        console.log(`PERF|${JSON.stringify(line)}`);
      }
    }
    const outDir = join(process.cwd(), '.agents', 'tmp', '121-perf');
    mkdirSync(outDir, { recursive: true });
    const file = join(outDir, `summary-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    writeFileSync(file, JSON.stringify(lines, null, 2));
    console.log(`PERF summary → ${file}`);
    expect(lines.length).toBe(names.length * counts.length);
  }, 900_000);
});
