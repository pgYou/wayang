# issue #101 方案：会话恢复时的冷启动压缩不再挡住 READY

> 状态：已实施，改前改后的对比见第 8 节。基线 `release/desktop/1.1.0 @ 19f00f7`（#124 已合入）。
> 上一版是按 `main @ 7b4ae8a` 写的调研和选项对比，在 git 历史里。这一版在 #124 之后逐条对照过代码，只留最终方案。

## 0. 一句话

恢复大会话时，server 要先把一次压缩跑完才告诉客户端「我好了」。压缩是一次 LLM 调用，issue 里记的是 40–90 秒；客户端只等 30 秒，到点就把 server 杀掉。压缩没做完就不落盘，下次启动原样再来，这个会话就永远恢复不了。

修法：READY 不等压缩。压缩挪到 READY 之后，由 controller 循环在后台做；桌面端补上「压缩中」的提示。

## 1. 几个词

- **READY**：server 启动完成后发给客户端的一条通知（`NOTIFY.READY`）。收到它客户端才开始收发。
- **冷启动压缩**：恢复会话时，带在身上的历史已经超过上下文窗口的 60%，开跑前先压缩一次。
- **controller 循环**：每一轮「查要不要压缩 → 取信号 → 处理 → 等下一个信号」。
- **摘要器**：压缩时那次 LLM 调用，把旧历史写成一段摘要。

## 2. 问题

- 恢复大型历史会话，CLI 启动报 `Fatal: Wayang server did not become ready within 30000ms.`
- 30 秒到点，客户端 `SIGKILL` 掉 server。再启动还是先压缩、还是超时、还是被杀，这个会话彻底恢复不了。
- 桌面端同一条路：就绪超时也是 30 秒，失败后带退避重试，最多 5 次，然后 fatal。

## 3. 现状

逐条对照现在的代码：

| 环节 | 位置 | 事实 |
| --- | --- | --- |
| 启动顺序 | `server/wayang-server.ts` | `supervisor.restore()` → `supervisor.start()` → 才建 RPC 通道 → 发 READY。READY 之前没有任何通道 |
| 冷启动压缩 | `services/supervisor.ts` `start()` | `needsCompaction()` 为真就 `await performCompaction()`，然后才启动 controller 循环 |
| 压缩有多久 | `services/agents/context/compaction.ts` | 摘要器一次最多 60 秒，失败重试 2 次，最多 3 次 |
| 什么时候落盘 | `context-manager.ts` `compact()` | 摘要器返回之后才追加标记。中途被杀，磁盘上什么都没多 |
| 客户端超时 | CLI `client/connect.ts`、桌面 `main/server-process-host.ts` | 都是写死的 30 秒，到点杀进程。CLI 预留了 `readyTimeoutMs` 参数，没有调用方传值 |
| controller 循环 | `services/controller-loop.ts` | 每一轮开头先 `needsCompaction()` → `performCompaction()`，再取信号 |
| 压缩状态 | `controller-agent/agent-base.ts` | `performCompaction()` 第一句就把 `dynamicState.compacting` 置真，`finally` 里复位。没有重入保护：两个调用方同时调，就跑两次摘要器，先结束的那个把标志清掉 |
| 桌面端的提示 | `pages/chat/parts/context-ring.tsx`、`parts/composer.tsx` | 没有。`compacting` 只是压缩按钮自己的本地状态，没绑 server 的 `dynamicState.compacting`。状态行只有「思考中」和连接状态 |
| CLI 的提示 | `tui/components/status-bar.tsx` | 有 `compacting…`；压缩期间 ESC 是空操作 |
| 会话锁 | `infra/session-lock.ts` | 同一台机器上，持有者进程没了就判为僵尸锁，下次启动直接接管。强杀不留后遗症 |

为什么必然被杀：READY 等压缩，压缩至少一次摘要器调用；摘要器一次的耗时超过 30 秒时，客户端一定先到点。被杀的时点在摘要器返回之前，标记没写，下次启动的输入和这次一模一样。

## 4. 相对上一版，核实之后改了什么

| 上一版 | 核实结果 | 这一版 |
| --- | --- | --- |
| READY 不等压缩，压缩交给循环首轮 | 成立。循环开头本来就有这个检查，`compacting` 在第一次让出之前就置真，客户端收到的第一个快照里就是压缩中 | 保留 |
| `performCompaction()` 加重入保护 | 成立。桌面端的压缩按钮只在「思考中」禁用，server 自己压缩时按钮能点，点了就并发 | 保留 |
| 选项「READY 提前到 restore 之前」 | #124 之后恢复不再把整个会话读进内存：读一遍文件建索引，正文只留最近 500 条。它要解决的问题小了很多 | 不做。实测恢复耗时接近 30 秒再拿出来 |
| 风险「截半回退时页面当众缩短」 | #124 已解决：截半只挪起点，不删记录 | 去掉 |
| 待核实「桌面端有没有压缩中提示」 | 没有 | 升成必做项：不做的话，READY 之后会话看着正常，输入却最长三分钟没人理 |
| 待核实「强杀后会话锁」 | 没问题 | 去掉 |
| 推断「标记只在成功后追加」 | 读了代码，是事实 | 改成事实 |
| 就绪超时放宽 | CLI 加参数；桌面端 READY 不再依赖 LLM，30 秒够用 | CLI 做，桌面端不动 |
| 待决「冷启动压缩要不要限制次数」 | 现状：压不下去只打一条警告，每轮再压，到 5 次降级截半 | 不改策略，只让它在桌面上看得见 |
| 待决「压缩期间拒绝输入还是入队」 | 现状：入队，压缩后处理 | 不改 |

## 5. 做法

1. **READY 不等压缩。** `supervisor.start()` 里删掉那次 `await performCompaction()`，启动循环后直接返回。
2. **压缩由循环首轮做。** 循环开头的检查是现成的，不新写。首轮在第一次让出之前就把 `compacting` 置真、把摘要器的请求发出去，然后才轮到 READY。
3. **重入保护。** `performCompaction()` 同时被两个地方调时共用同一次压缩：后到的等前一个结束，不另起一次摘要器；`compacting` 等共用的那次结束再清。
4. **桌面端：自动触发和手动触发一视同仁。** 两种压缩走的是同一个 `dynamicState.compacting`，把它订阅进来：
   - 压缩中：composer 的状态行显示「压缩中」，圆点同「思考中」一样闪；上下文圆环里的「压缩上下文」按钮禁用、显示「压缩中…」。
   - 压缩完：列表里那一行「上下文已压缩 · N tokens」就是完成提示，两种触发都有。手动点按钮后弹的成功提示去掉，和自动的一致；按钮的调用本身失败（请求没发到 server 这类）时仍弹失败提示。
5. **CLI 的就绪超时可以调。** 加 `--ready-timeout <ms>`，也认环境变量 `WAYANG_READY_TIMEOUT_MS`，默认还是 30 秒。

不改的：压缩期间的输入照旧入队、压缩后处理；ESC 在压缩期间照旧是空操作；压不下去时的策略不变。

改后的时序：

```
server:  restore → start()[循环启动：compacting=true，摘要器请求发出]
       → 建 RPC 通道 → READY ──────────────┐
循环:     等摘要器（后台，不占事件循环）      │ 客户端：看到历史，状态行「压缩中」
       → 标记落盘，compacting=false ────────┘ 输入在这期间入队
       → 取信号，恢复常态
```

## 6. 改动清单

core

- `services/supervisor.ts`：`start()` 去掉冷启动压缩，循环启动后即返回。
- `services/agents/controller-agent/agent-base.ts`：`performCompaction()` 加重入保护。
- `services/controller-loop.ts`：逻辑不变，冷启动那一轮加一条能检索的日志。

cli

- `cli-args.ts`、`client/connect.ts`、`bootstrap.ts`：`--ready-timeout` 和 `WAYANG_READY_TIMEOUT_MS` 传到 `readyTimeoutMs`。

desktop

- `shared/ipc-contract.ts`：订阅 `controllerAgent` 的 `dynamicState.compacting`，加一个切片。
- `renderer/main-window/pages/chat/parts/composer.tsx`：状态行加「压缩中」。
- `renderer/main-window/pages/chat/parts/context-ring.tsx`：按钮的禁用和文案改由 server 的压缩状态驱动；删掉按钮本地的压缩状态和成功提示，失败提示保留。

文档

- `apps/desktop/CHANGELOG.md`：#101 条目改成已完成。CLI 的新参数属于 CLI 版本组，这里只提一句，等 CLI 下次发版再记进它的 CHANGELOG。

## 7. 测试

| 测试 | 内容 |
| --- | --- |
| core `supervisor` | 恢复出的上下文超阈值、摘要器一直不返回时，`start()` 照样结束，压缩被调了一次；在预算之内时启动不压缩 |
| core `controller-agent` | `performCompaction()` 并发调两次只跑一次摘要器，`compacting` 在那次结束后才清；一次结束后再调会起新的一次 |
| core `controller-loop` | 冷启动那一轮：压缩期间不取信号，压缩后才取，日志写的是冷启动；之后的压缩日志不变 |
| e2e `cold-start`（新建） | 超阈值的会话 + 被按住的摘要器：READY 先到，此时 `compacting` 快照为真；期间提交的输入没有被处理；摘要器放开后标记落盘、`compacting` 复位、排队的输入被处理；标记只有一条 |
| cli `cli-args`、`connect` | `--ready-timeout` 解析成原值、缺值报错；flag 优先于环境变量，默认 30 秒，不是正数就报错 |
| desktop `composer`、`context-ring`、`store` | server 压缩中（不分自动还是手动）：状态行「压缩中」、圆点闪、输入框照常可用并提示消息会排队；按钮禁用并显示「压缩中…」，点击不触发；结束后复原。手动压缩成功不再弹提示，调用失败仍弹 |

## 8. 实施结果

启动行为用一个本地脚本量，改前改后各跑一遍，同一台机器。假会话是 30 万 token（300 条、每条 4000 字符），默认窗口下阈值是 15.4 万 token；「摘要器 45 秒才回」是 issue 里 40–90 秒的下沿。

| 场景 | 改前 | 改后 |
| --- | --- | --- |
| 真实会话（6607 条、14 MB），窗口 1M，不触发压缩：到 READY | 265 毫秒 | 258 毫秒 |
| 假会话，摘要器秒回：到 READY | 53 毫秒 | 30 毫秒 |
| 假会话，摘要器 45 秒才回，进程内：到 READY | 45056 毫秒 | 38 毫秒，此时 `compacting` 为真 |
| 假会话，摘要器 45 秒才回，真实的 CLI server + 客户端 30 秒规则，连启三次 | 三次都被 SIGKILL，摘要器白跑 3 次，文件一行没变 | 三次都挂接（603 / 394 / 419 毫秒），都正常退出 |
| 同上，READY 之后保持连接 | 到不了 READY（30 秒就被杀） | 压缩期间一次 RPC 往返 7 毫秒；`compacting` 由真变假；第 45.5 秒标记落盘（301 行、1 个标记），正常退出 |

- 恢复本身很快，READY 晚全是等压缩造成的；压缩挪走之后，三种场景的 READY 都在一秒以内。
- 压缩在后台跑的时候 server 照常应答。
- READY 之后立刻退出，压缩没做完就不落盘，下次启动重做。这和改前「压缩途中被杀」是同一个行为，只是现在不再有东西逼着客户端去杀它。
- 门槛：protocol 107、shared 58、core 2666、cli 620、desktop 800、e2e 24 全过；lint 0 error。
- 量启动行为的脚本是本地的一次性工具，不进仓库；进仓库的是 e2e `cold-start`。

### 8.1 桌面端真机

debug 包、隔离的数据目录、本地假模型（摘要器 20 秒才回），不碰真实数据。会话是 30 万 token 的假会话，模型窗口设成 256k，切过去就会触发冷启动压缩。经调试端口切换会话、读页面、发指针事件。

| 验证点 | 结果 |
| --- | --- |
| 状态行 | 切过去 3.6 秒后显示「压缩中」、圆点闪；第 20.5 秒摘要落盘后回到「已连接」 |
| 输入框 | 压缩期间照常可编辑，占位文案是「controller 正忙，Enter 发送的消息会先排进待处理区…」；压缩后恢复默认文案 |
| 圆环面板里的按钮 | 压缩期间「压缩中…」、禁用；压缩后恢复「压缩上下文」、可点 |
| 压缩期间的输入 | 提交后立刻出现在时间线上，压缩结束后才处理 |
| 列表 | 压缩后多出一行「上下文已压缩 · 293.9k tokens」 |

- 3.6 秒里绝大部分是桌面端切换会话自己的链路（重启 server、恢复、取尾部一页），server 的 READY 在半秒以内；这段链路不在本方案范围。
- 没有验的：真实模型下冷启动压缩的实际耗时和桌面端的完整观感。
