# issue #121 现状调研与瓶颈定位方案：并行 worker 时 core 卡顿、消息完成后不立刻上屏

基线与调研性质
- 代码基线：main @ 7b4ae8a9dc27（tag desktop-v1.0.1），实测 git log -1。文中 file:line 相对仓库根、基于该基线。
- 方式：只读代码走读 + issue 正文（#121/#124/#97）。未跑任何性能实验，一切量级与归因判断为推断，待第 3 节实验证实；代码结构事实为实测（已读相应行段），个别引用外部记载处单独标注。
- 两个症状分开归因：S1「core 卡顿」（候选 a/b/c/e，都落在 core 单线程事件循环）；S2「turn 完成后条目不立刻上屏」（d 为主：轮询间隔 + 收尾整文件读）。

## 1. 已知事实逐条复核

F1 桌面 1s 轮询、仅 running 时轮询 —— 真（实测）。use-worker-conversation.ts:22（WORKER_CONVERSATION_POLL_MS=1000）、:124-128（setInterval 仅 running）。补充：:118-123 在 running→false 沿上立即补一次收尾 refresh；:67-95 增量 offset 读、:74-77 head 变化触发整份重读、:81 空结果不 emit。
F2 jsonl 同步写 —— 真（实测）。jsonl-file.ts:39-42 appendFileSync；且 :40 每次 append 都先 mkdirSync recursive（热路径多余 syscall，见速赢 4）。
F3 SignalQueue discarded 合并 —— 真（实测），修正：仅 source=worker && type=progress 的入队触发（signal-queue.ts:62）。触发时：全窗口扫描同 worker 未读 progress 标 discarded（:65-77）→ state.set('signals',[...allSigs])（:79，整组浅拷贝+notify）→ 再 state.append('signals',full)（:87，再一次 notify）→ appendFileSync 落盘。即每条 worker progress 入队 = O(window) 扫描 + 两次整组 notify + 一次同步写。窗口有界（:32 signalWindowSize，默认值待复核）。
F4 controller 会话订阅按整路径值推送 —— 真（实测）。wayang-server.ts:95-106 SUBSCRIBE（快照+订阅），:103 每事件 rpc.notify(STATE_EVENT,{...,data:event.data})；event.data 即整路径现值（base-state.ts:134），祖先订阅拿到更大子树（:146）。桌面确实订阅 controller conversation（#124 实证）；桌面是否订阅 signals 路径待复核。
F5 base-state append 浅拷贝整组数组 → 同步 persist → notify；事件 data 取整路径值 —— 真（实测）。base-state.ts:63-80：push 后 set(this.data,path,[...arr])（:77）、:78 persist、:79 notify。persist 双形态：append 模式只写单条（jsonl-file.ts:33-35，op!=='append' 直接 return——signals 的 set 不落盘）；snapshot 模式整文件重写。另发现：update() 每次对整路径值 cloneDeep（base-state.ts:52），高频路径走 update 同量级放大（哪些路径用 update 待复核）。
F6 有界读已存在、WORKER_CONVERSATION 离线口仍用整文件版 —— 真（调用点实测）。窗口读 windowed-read.ts:82 readWorkerTranscriptWindow（stat+尾窗+倍增、MAX_TRANSCRIPT_WINDOW_BYTES 封顶）；离线口 wayang-server.ts:243 调的是 readWorkerTranscript（整文件实现，jsonl-file.ts:44-61 read() 封装——推断引用，待抽查）。
F7 worker 结束后读取整文件 readFileSync+逐行 JSON.parse —— 真（实测）。wayang-server.ts:235-238 live 优先、:239-249 落盘读。桌面收尾 refresh 恰落在落盘分支 → 收尾读 = O(文件大小)，是 S2 的关键链路。

## 2. 瓶颈假设清单（按可能性排序）

H-a 事件循环被同步 IO 串行化（可能性最高，解释 S1）。机制：core 单线程；热路径同步 IO（每条 append 的 appendFileSync+mkdirSync 小而频繁；落盘整读大，发生在收尾/首屏/head 变化；snapshot set 整文件重写）与 JSON 序列化在同一事件循环排队，单 tick 拉长 → RPC 迟滞 → 桌面卡。验证：monitorEventLoopDelay 直方图、--cpu-prof 火焰图、jsonl read/append 分段打点。预期：N=1→8 tick p99 随 N 恶化；收尾读期间 tick 尖刺与 read 耗时同量级。
H-b 整路径值推送的序列化/IPC 开销（解释 S1）。机制：notify 的 event.data 是整路径现值——conversation 每次 append 即整个会话数组序列化推送；signals 每条 progress 入队两次整组推送（前提是客户端订阅该路径，待复核）。序列化 CPU 在 core 主线程；payload 随会话长度线性膨胀、随 N 线性放大频率。验证：notify 层按 path 统计频率/payload 字节。预期：单条推送百 KB–MB 级、同路径每秒多次全量推、JSON.stringify 帧可见。
H-c SignalQueue 合并扫描（次因或可排除）。机制：O(window) 扫描 + 两次整组浅拷贝 + 两次 notify；单条 progress payload 可达 capText 20000 字符。验证：enqueue 分段打点 + 火焰图占比。预期：merge 段 p99 > 5ms 或 signal-queue 帧 > 5% 则成立；否则排除。
H-d 1s×N 轮询与结束后整文件重读（S2 直接机制）。机制：running 期间每 worker 每 1s 一次增量 poll；turn 完成后最长等 1s 才可见（子情形 i）；结束沿收尾 refresh 落整文件读分支（子情形 ii），长会话响应 O(文件)。验证：RPC 往返延迟按 offset 分桶 + 时间线对齐。预期：收尾请求延迟显著高于稳态轮询；turn 完成→可见 P95 ≈ 轮询周期+收尾读耗时。
H-e 流式 set 频率（放大器，非独立根因）。机制：流式输出每个落盘粒度触发 append→persist→notify 全链路，无上游节流则单 worker 每秒数十次、N 并行 ×N。落盘粒度逐 chunk 还是逐消息待复核。验证：set/notify 按 path 频率统计 + chunk→append 间隔分布。预期：set 频率曲线与卡顿时间窗吻合。

## 3. 定位实验设计（核心）

3.1 压测脚本。形态：独立 node 脚本拉起 core RPC server，脚本扮演桌面客户端（SUBSCRIBE + 1s 轮询 WORKER_CONVERSATION，复刻 use-worker-conversation 行为），隔离桌面渲染变量；E2E 场景接真实桌面测「turn 完成→条目可见」。变量矩阵：N ∈ {1,2,4,8} + 16/20；会话长度 S ∈ {短 ≤20 条，长 ≥500 条}；controller 两档（C0 引擎压测档 LLM 关闭只压信号与状态路径；C1 真实档 + 小 maxTokens）；S3 收尾场景。LLM 省钱：首选 mock provider（80ms/chunk × 300 chunk/turn；progress 200-500ms/条）——model 实例化点是否支持注入待复核；不支持则最便宜真实模型 + maxTokens=32 校准。输出：每 run 落 ndjson 指标流 + 汇总 JSON，同一脚本同一机器可复跑对比。
3.2 观测手段。node --cpu-prof 挂 core 进程（spawn 方式与 flag 透传待复核）；monitorEventLoopDelay 每 1s 采 p50/p95/p99/max 与 >50ms/>100ms tick 计数（直检 H-a）；performance.now 分段打点（env 门控 WAYANG_PERF=1 常驻）：jsonl append/read、base-state persist/notify、signal-queue enqueue 的 merge/set/append 段、WORKER_CONVERSATION handler 总耗时；RPC 往返：客户端每 method 记 t_send→t_recv 与响应字节，STATE_EVENT 单独口径；state 事件统计：notify 按 path 聚合 {次数/s、data 字节、峰值}；时间线四点一线：turn 完成→收尾 refresh→RPC 响应→客户端 emit。
3.3 量化判定阈值（初版，首轮数据后校准；每假设必须有数据，不达标记「排除+数据」）。H-a：单 tick > 50ms 占比 > 0.5% 或 tick p99 > 50ms；jsonl read() 单次 p99 > 20ms 或随文件大小线性；appendFileSync p99 > 20ms。H-b：单条推送 payload > 1MB 频次 ≥ 1 次/min，或推送字节率 > 5MB/s 且 N 增大频率 ×N。H-c：merge 段 p99 > 5ms 或火焰图 signal-queue 帧 > 5%，否则排除。H-d：WORKER_CONVERSATION p99 往返 > 200ms 且响应字节随会话长度线性；turn 完成→可见 P95 > 1s 且延迟主要在收尾读段。H-e：单 worker set 频率 > 20/s、N=8 > 100/s 且与卡顿时间窗吻合。复合判据：N 1→8 某指标线性恶化且时间窗与感知卡顿重合 → 主瓶颈；多项成立按火焰图占比归因排序。
3.4 速赢清单（只列方案不实施，落地关联 #121）。1) 收尾/离线读改窗口读：落盘分支对尾部对齐的读改调 readWorkerTranscriptWindow；注意 head 语义——窗口读需另取文件首行作 head 避免误触发客户端整读；offset 超窗口或首屏整读保留现状、归 #124 分页。2) 完成即推：worker done/fail 时服务端主动推最终窗口，消除「轮询停止+无推送」收尾盲区。3) 轮询错峰：1s interval 加 ±100-200ms jitter。4) mkdirSync 移出热路径（改首写/不存在时执行）。5) 打点先行（后续一切判定与前后对比的基础设施）。

## 4. 与 #124 / #97 的关系
#124（分页数据口前置）：#121 的 H-b/H-d 终局解法正是分页/窗口数据口。顺序建议：#121 先跑压测拿数据 → 数据定 #124 分页参数（页大小、游标、窗口字节档位）→ #124 落数据口 → H-b/H-d 结构性消解，避免两边各造读取口。注意 #124 方向 C（snapshot 推全量）与 H-b 正面冲突，应回避；压测需区分 live/落盘两分支的响应来源再归因。
#97（防抖聚合）：progress-only 信号 5-10s 聚合窗口。对 #121：入队频率下降 → H-c 扫描/双推送与 H-e 放大同频下降；capText 20000 字符是 signals 单条 payload 的放大因子。两者正交：#97 治频率、#124/窗口化治单条大小；若实测 signals 路径成本显著，#97 优先级上调。
依赖图：#121 定位 → 数据 → {#124 分页数据口（大小维）、#97 防抖（频率维）、persist/读盘异步化（IO 维，若 H-a 成立）}。

## 5. 验收映射
验收 1（复现脚本 + 四类指标）：3.1 脚本设计 + 3.2 采集口径即设计交付；脚本编写与跑数是下一步。验收 2（数据定位归属、被排除项也给数据）：3.3 阈值表 + 强制每假设一表的排除规则。验收 3（优化前后同脚本同机器对比）：3.1 可复跑输出即对比基线设计。验收 4（轮询设计改造方向）：3.4 速赢 2（完成即推）与 #124 分页为备选，取舍待数据。

附：待复核点：signalWindowSize 默认值；readWorkerTranscript 函数体；core model/provider 实例化点（mock 注入可行性）；core 进程启动方式与 --cpu-prof 透传；worker-agent 流式落盘粒度；桌面是否订阅 signals 路径；base-state update() 的实际使用路径。
