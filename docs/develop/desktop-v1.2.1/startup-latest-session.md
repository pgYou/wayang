# 方案：桌面启动回到最近活跃的会话

- 日期：2026-12-31　分支：`release/desktop/1.2.1`　类型：bug（启动）　规模：S
- 状态：定稿（维护者已确认 2026-12-31，修法 B）　Issue：维护者直下

## 1. 问题与根因

1.2.0（#145）后启动应用停在空白对话，不再打开上次的会话。改前（1.1.1）主进程启动参数默认 `session: 'latest'`，app ready 时从磁盘找最近会话拼成 `resume:<id>`，server 启动即恢复。改后 `apps/desktop/src/main/application.ts:52` 默认改成 `'new'` 并把 `latest` 改写成 `new`；`server-process-host.ts:434` 对非 `resume:` 启动不 activate，直接 `ready` 且 `sessionId` 为空。core 已有 `GET_LATEST_SESSION`，桌面未接。

## 2. 目标行为

- 默认启动：配置就绪后经 `GET_LATEST_SESSION` 拿到最近会话 → 按 `resume:<id>` 路径 activate，与手动续开同一进程、同一连接。
- 无历史会话（新装）、查询失败、activate 失败：回落到无会话 `ready`，**不 fatal**。
- `WAYANG_DESKTOP_SESSION` 显式给 `resume:<id>` / `new` 时行为不变。

## 3. 改动

- `application.ts`：默认 `session` 改回 `'latest'`，去掉改写。
- `server-process-host.ts`：boot 的非 `resume:` 分支里，`sessionArg === 'latest'` 时调 `latestResumeArg()`（`GET_LATEST_SESSION` → `resume:<id>` | undefined），有则 `activate`；抛错则 warn 并回落到无会话 ready。
- 测试：application 默认值与环境变量覆盖；host 四条（有最近会话 / 无 / activate 抛错 / RPC 失败），既有「does not activate for new」用例保持 `new` 路径。

## 4. 不做

- 不改 `packages/core`、不改 CLI（`apps/cli/src/bootstrap.ts` 自己解析）。
- 不做「启动后拉会话列表再由 renderer 选」——启动目标仍归主进程启动参数。

## 5. 验收

- 有历史会话时启动直接回到最近会话（含订阅与历史恢复）；
- 全新数据目录启动为空白对话、首次发送才建会话；
- 四条新测试与 desktop 全量 vitest、lint、build 通过。
