# I · ProCode / HiCode 沙箱 agent 栈调研

> 调研对象（只读）：`hicode-sandbox` 4.5.5、`sandbox-workbench` 0.1.0、`procode-ide` 4.5.0、
> `spec-agent-web`、`popo-sdk`。对照组：`daluo`（本机事件溯源 + OS 沙箱型 agent 基座）。
> 方法：`rg`/`find`/`sed -n`，先摸结构后定点读。所有引用形如 `路径:行号`，路径均相对各自仓库根。

---

## 1. 各仓库定位 + 模块地图

### 1.1 `hicode-sandbox` — 「沙箱即服务」+ 浏览器 SDK（这条线的核心）

一句话：把编码 agent 做成一个**跑在远端沙箱里的常驻服务**（HTTP + socket.io），浏览器/IDE 通过 SDK
连上去派活，沙箱内用嵌入式 OpenCode 真实改代码跑命令。

```
apps/spec-server/                    procode-agent（可执行，打包成 sandbox 镜像/tgz）
  bin/standalone.ts                  独立入口：--port/--workdir/--auth-token/--backend，启动前先 reap 孤儿进程:57-70
  src/standalone-server.ts           组装：env→options、多项目开关、轨迹注册表、平台模块:96-188
  src/sandbox-server/                ← 底层 sandbox 框架（通用内核，10k 行）
    src/index.ts                     Koa + socket.io + 模块注册 + 鉴权 + 端口探测 + SIGINT 收尾
    src/auth.ts                      常量时间 token 比对 + 免鉴权白名单
    src/modules/{exec,port,file-system,project,agent}.ts   5 个能力模块（HTTP + socket 双面）
    src/services/message-transport.ts  1372 行：会话/队列/abort/落盘/节流推送的中枢
    src/services/{process-state-manager,session-manager,message-logger,agent-ask-manager}.ts
    src/utils/{path,port-scan,export,files,socket}.ts
  src/opencode-runtime/src/          ← 嵌入式 OpenCode（worker 池，1.6k 行单文件为主）
    embedded-opencode-instance.ts    worker 池 / 亲和 / 空闲回收 / 隔离 / 自愈 / 传输轮换
    run-ai-task.ts, opencode-session-completion.ts, workdir-*-hub.ts, opencode-tui-sink.ts
  src/execution-log/src/             ← 执行事件日志（可读轨迹）
    jsonl-store.ts(fold 分片+索引), fold.ts(1000 行折叠), recorder.ts(门面), wire.ts(冻结契约)
  src/standalone/                    ← 产品层：三通道编排 + specs 工作流 + 平台资产/技能/规则/钩子/来源
    channels/{router,macro,pre-init,conversation,fast,question-resume,plan-templates}.ts
    specs/*.ts（specify/plan/implement 阶段、原型渲染校验、分片、质量门、资产、技能、钩子、canonical）
    orchestration/{executor,concurrency,parallel}.ts
packages/sdk/                        hi-code-sdk（浏览器/Node 客户端）
  src/client.ts                      HiCodeClient：socket.io 连接 + 重连策略 + 子模块
  src/modules/{agent,file-system,project,exec,port,trajectory,...}.ts
  src/utils/socket.ts                ack 协议 + 断线/超时感知的可靠调用
deploy/                              单端口反代 + 边缘鉴权网关（proxy.mjs）、docker
```

规模：`apps/spec-server/src` 共 213 个 `.ts`、约 63k 行；其中 `sandbox-server` 10k 行、
`standalone`（产品层）26k 行、`execution-log` 约 3.4k 行。

### 1.2 `sandbox-workbench` — 浏览器端前端工作台

一句话：**纯前端**（Vite + React 19 + Tailwind v4），通过 `hi-code-sdk` 连沙箱服务，把 agent
事件流渲染成会话/轨迹/规格/文件/端口视图；自己不跑后端。

```
src/core/sandbox.tsx        SandboxProvider：连接生命周期、默认地址推断（同源反代 vs 5173→3030）:36-46
src/core/{theme,model-config,navigation,specify}.tsx
src/features/agent/         useAgentSession(事件→reducer) / sessionModel / parts / AgentPanel / AskCard
src/features/trajectory/    useTrajectory(HTTP 首屏 + socket 增量防抖重拉) / trajectoryModel / TimelineOverview
src/features/platform/      Skills/Hooks/Assets/Capabilities/Source 五个平台面视图（共 2.7k 行）
src/features/{files,terminal,ports,docs}/  文件/终端/端口/规格文档视图
src/components/{Markdown,CodeView,Panel}.tsx, src/components/ui/*（shadcn）
e2e-*.mjs                   puppeteer 真机 UI 自动化（agent 流、specify、轨迹、路径跳转）
```

### 1.3 `procode-ide` — IDE 侧（lcap-ide monorepo）

一句话：CodeWave 的 **IDE 前端本体 + 沙箱客户端状态层**；它是沙箱服务的**另一个消费者**，
而且比 workbench 多了一整套「平台沙箱生命周期 + 会话快照/确认/回滚」。

```
packages/ide-procode/             Vue 3 IDE 壳（268 个 vue/ts）
  src/services/{sandbox,file,preview,publish}.ts
  src/utils/probe-sandbox-socket-alive.ts       3s ack 探活:1-27
  src/utils/wait-for-sandbox-startup-ready.ts   30s × 10 次指数退避(封顶 10s):1-60
  src/components/s-chat/*, components/{code,spec}/*  （会话、文件树、规格）
packages/spec-client-store-procode/  状态层（57 个 ts，测试很厚）
  src/stores/sandbox.ts           沙箱创建/复用/就绪/连接/重连状态机:24-240
  src/stores/chat.ts              会话事件 → 状态（含重连耗尽后的收尾）:298-330, 852-888
  src/stores/{files,spec,snapshot,editor}.ts    快照/确认/回滚
  src/utils/sandbox-api.ts        HTTP 错误归类（409 = 无待确认变更）+ 结构化错误
packages/spec-ui/                 UI 组件库
```

### 1.4 `spec-agent-web` — **空壳（已确认）**

只有一个 `index.html`（988 字节）+ `assets/index-*.js|css`，是某次前端构建产物被直接摊平的
静态目录，没有源码、没有协议、没有 API 面。**跳过，不构成调研对象**。

### 1.5 `popo-sdk` — **与 agent 无关（已确认）**

POPO 开放平台 Python SDK（STOMP over WebSocket 长连接收 IM 事件：`popo_sdk/{client,dispatcher,
stomp,crypto,auth}.py`），是「机器人收发消息」的库，与沙箱/agent 执行无关。**跳过**。

---

## 2. 专项：沙箱 / 远端执行

### 2.1 隔离怎么做的

**先说结论（重要，跟直觉相反）：在 `hicode-sandbox` 这个仓库里，进程内没有任何 OS 级沙箱**
——没有 seatbelt/bwrap/seccomp/namespaces，也没有文件系统隔离的实现。它的隔离策略是
**「把整个服务整体放进远端容器/VM」**，靠部署边界而不是靠代码：

| 维度 | 做法 | 证据 |
|---|---|---|
| 进程 | agent 执行面是**子进程**：`exec` 模块 `spawn(command,{shell:true,cwd:workDir})`；编码会话是 `opencode serve` 子进程（含 worker 池） | `sandbox-server/src/modules/exec.ts:34-46`；`opencode-runtime/src/embedded-opencode-instance.ts:856-906` |
| 容器 | 单容器镜像 `node:22-bookworm-slim` + `opencode-ai@1.18.18`；`VOLUME /workspace`；**opencode worker 端口只在容器内，不对外暴露** | `deploy/docker/Dockerfile:1-40`；`apps/spec-server/docker/Dockerfile:1-50` |
| 文件系统 | **词法**约束：所有文件 API 的入参走 `resolveInsideWorkdir()`，越界抛 `PathEscapeError`（并显式声明不解析 symlink） | `sandbox-server/src/utils/path.ts:78-114` |
| 网络 | 不隔离。出网是**部署方白名单**的管控面：代码里只做「如实探测通不通」（npm/maven/pypi registry），不通就走离线资产 | `standalone/specs/sandbox-capabilities.ts:60-95` |
| 资源上限 | 只做**非功能性**约束：core dump 用 PATH 前置 launcher `ulimit -c 0` 关掉（不动宿主策略）；worker 有启动/关闭超时 | `opencode-runtime/src/embedded-opencode-instance.ts:660-684`、`:159-165` |

对照 daluo：daluo 走的是**另一条路**——把隔离做在**本机进程内**（seatbelt / bwrap / unshare，
还区分 `full` 白名单与 `partial` 黑名单并如实标注、用前真跑探针）。两边不是「谁更好」，
而是**边界画在不同层**：daluo 保证「同一台机器上 agent 不能乱来」，hicode 保证「agent 不在你机器上」。
hicode 这套缺的正是 daluo 有的东西（指令级围栏）；daluo 缺的是 hicode 有的东西（整机隔离 + 远端）。

### 2.2 任务如何下发与回收

**协议**：不是自定义帧协议，而是 **socket.io 事件 + ack 回调**的统一壳。服务端 `createSocketHandler`
把「事件名 + handler」包成带回调的 RPC，并把 payload 做**摘要化日志**（截断深度 4、数组>20 只留
预览、Buffer 只留字节数），高频事件降级 debug：
`sandbox-server/src/utils/socket.ts:1-46,50-80`。

**生命周期**（服务端中枢 `message-transport.ts`）：

1. 下发：`agent:sendMessage` → 若 `processState.active` 则入队，否则立即跑；**返回值带 `queued`
   布尔**，前端据此提示「已排队」（`modules/agent.ts:120-133`）。
2. 状态机：`setProcessState` 是**唯一写入口**且每次触发队列变更事件（队列事件 100ms 防抖：
   `message-transport.ts:177-198`）——状态与广播天然不分叉（`services/process-state-manager.ts:40-52`）。
3. 排队上限：`maxQueueSize` 超限**抛错**而不是静默丢（`services/process-state-manager.ts:64-72`）。
4. 中止分两级：正在跑的 → `AbortController.abort()` 并 `await executePromise`；还在队列的 →
   只从队列移除（`message-transport.ts:263-293`）。
5. 强制停：`forceStopProcess()` = 清空队列 → **同步落盘当前消息** → 再 abort；用
   `forceStoppedPersistedMessageId` 防止 finally 重复落盘（`message-transport.ts:1260-1283,618-630`）。
6. 超时：
   - 单轮 stall 超时（默认 90s，只对「空闲无进展」收紧，busy 停滞不误杀真实长命令）：
     `standalone/opencode-agent.ts:84-88,267`；
   - LLM 层面 completion 默认 12 分钟（注释说明被上行收紧替代）；
   - worker 启动 30s、关闭 30s、管理面探针 10s：`embedded-opencode-instance.ts:104-108,167-170`；
   - **ask（澄清卡）10 分钟无答 → 用默认答案自动继续**，`0` = 不自动答：
     `services/agent-ask-manager.ts:60-80`；
   - 空闲 30 分钟无 socket 无任务 → `onIdle`（workspace 模式主动摘掉 onIdle）：
     `services/message-transport.ts:1321-1345`、`utils/sandbox-idle-timeout.ts:1-14`。
7. 崩溃/退出：
   - 模块关闭走 `closeAll()`，单模块 close 失败被 catch 住不阻塞其它模块
     （`sandbox-server/src/core/module-registry.ts:105-131`）；
   - SIGINT → `close()` → `io.close()` → HTTP close，**10s 未关完就 `process.exit(1)`**
     （`sandbox-server/src/index.ts:216-240,266-274`）；
   - socket 断开 → `agent.removeSocket`（不杀会话）+ `exec/file-system/port` 的 `destroy` 杀掉
     该 socket 名下所有子进程、中止半成品写入、关掉 watcher（`modules/exec.ts:99-110`、
     `modules/file-system.ts:494-520`）；
   - **硬杀兜底**：宿主被 SIGKILL 时 finally 不执行 → 下次启动「先收尸」，判定保守（只动 PPID=1
     且命令行特征匹配且 cwd 在本目录下，**绝不按端口盲杀**）：`standalone/specs/spec-reap.ts:84-90,178-200`。

**worker 池（嵌入式 OpenCode）是这条线里最厚的一块**：按 fingerprint 分池，session 亲和到 worker，
每 worker 活跃会话上限 8（`OPENCODE_WORKER_MAX_ACTIVE_SESSIONS`）、空闲 15s 回收；启动失败重试 3 次，
**指数退避 + 抖动 + 全局错峰**（避免多池同时重试打崩）：
`embedded-opencode-instance.ts:104-108,147-152,220-228,1413-1443`。

### 2.3 文件如何进出沙箱

进出是**四条不同通道**，各有各的语义（这点比 daluo 的单一本地文件系统丰富）：

| 通道 | 方向 | 实现 |
|---|---|---|
| HTTP 读：`/api/fs/{stat,readFile,read,readdir,files}` | 出 | `modules/file-system.ts:44-230`（`files` 递归 + isBinary + mime 一次性给前端建索引） |
| socket 分块写：`fs:writeFileStart/Chunk/End` | 入 | `modules/file-system.ts:262-333` |
| 附件：`processAttachments` → 落盘 → 图片走多模态、文本拼进消息、**不支持的类型明说** | 入 | `services/message-transport.ts:466-508` |
| 整包导出：`/project/export` tar.gz 流 | 出 | `modules/project.ts:126-186` |
| 变更订阅：chokidar → `fs:file-change:<taskId>` 事件 | 出（增量） | `modules/file-system.ts:390-470` |

**增量同步与冲突处理**（这一块是 daluo 完全没有的）：
- 写文件走 **临时文件 + rename 原子提交**：`<abs>.tmp-<taskId>` → 写完 rename，失败则 destroy + unlink
  （`modules/file-system.ts:276-333,241-247`）——半成品不会污染目标路径。
- **同一路径并发写直接拒绝**：`writingAbsPaths` 集合，`Write already in progress`
  （`modules/file-system.ts:255,266-269,330`）。
- **socket 断开即中止半成品**（`modules/file-system.ts:494-510`）。
- 客户端侧：64KB 分块 + 单块 ack 超时 120s + 等重连最长 300s + **整次最多重试 3 次**，且重试
  必须重新 `writeFileStart`（因为服务端 taskId 随连接销毁）：
  `packages/sdk/src/modules/file-system.ts:14-32,180-243`。
- 客户端把 `Task not found` / `Write already in progress` **也算可重试**——
  因为这两种恰恰是「上一个连接已经死了」的表现（`packages/sdk/src/modules/file-system.ts:22-32`）。
- watcher 用 chokidar `awaitWriteFinish{300ms}` 去抖，并预置一份大忽略清单（`.git/node_modules/
  .venv/target/*.class/opencode-tasks/*.tmp-*`），**且用 taskId 挂在事件名里做多订阅者隔离**
  （`modules/file-system.ts:398-440`）。

### 2.4 沙箱内 agent 与宿主/客户端的职责切分

```
客户端（workbench / IDE）     控制面-交互：选沙箱、发消息、渲染流、答澄清卡、展示队列
宿主/平台（CodeWave 或 standalone 的部署方）  控制面-治理：创建/回收沙箱、鉴权、计费、
                              资产/技能/规则/钩子的分发、轨迹读取、工作区快照与确认
沙箱内 agent（opencode worker）  数据面-执行：read/write/edit/bash/浏览器，真实改代码
```

机制上最值得注意的是**「沙箱不能实时回平台取内容」这条约束如何被化解**：
- 平台面只写库（`资产/技能/`、`资产/依赖/` 就在工作区里），运行时在**每条消息开始时取用一次**
  （`syncPlatformSkills` → 物化到 `<workdir>/.opencode/skills/`），**运行内冻结**，中途上传只影响
  下一条消息；取用后若指纹变了才让在跑的 worker 丢缓存重建：
  `standalone/opencode-agent.ts:160-206`、`standalone/specs/spec-skills.ts:22-23,177-195`。
- 钩子同理：运行开始取一次并冻住，`run.start` 事件在取用**之后**触发（客户脚本要能读到本轮钩子库）
  `standalone/opencode-agent.ts:197-210`。
- 沙箱**出网只用于 LLM**（AGENT_BASE_URL/AGENT_API_KEY）；依赖走离线资产
  （`manifests.json` + `.versions/<v>` 归档 + 保留策略）：
  `standalone/specs/spec-assets.ts:31-32,179-230`。

对照 daluo：daluo 是**单进程单职责**——同一个进程既是控制面又是数据面，没有「跨机器职责切分」
这个问题，也就没有这套「分发/取用/冻结/指纹」机制。

### 2.5 前端如何展示流式过程（协议 / 背压 / 断线重连）

**协议**：socket.io 一组细粒度事件（`agent:` 前缀共 21 个），三类：
增量块（`message-block-added/updated`、`message-tool-block-updated`、子代理四种事件）、
生命周期（`message-send/running/finished`、`message-queue-changed`、`initializing/initialized`）、
命令输出三连（`command-output-message-added/updated/completed`）。
完整清单与类型：`packages/sdk/src/modules/agent.ts:398-440`。

**背压**（三处，层次分明）：
1. **服务端节流**：文本/tool 更新走 `throttle(150ms,{leading:true,trailing:true})`；
   **key 变化先 flush 前一条**保证顺序，`emitFlush` 在消息收尾时强制 flush 尾包不丢最后一帧
   （`services/message-transport.ts:730-770,588-591`）。
2. **队列事件防抖**：100ms（`services/message-transport.ts:186-198`）。
3. **大 payload 不上通道**：轨迹只推 `TrajectoryEventSummary` 摘要，因为 `llm.started.input`
   可能是数十 KB 的整份消息数组；socket buffer 上限 6MB：
   `apps/spec-server/src/modules/trajectory.ts:1-20`、`sandbox-server/src/index.ts:138`、
   `execution-log/src/wire.ts:1-18`。
4. **前端不重算**：workbench 收到推送后不自己 fold，而是**防抖 1.2s 重拉 snapshot**——
   「折叠只有一处真相（服务端 fold.ts）」；空会话时 3s 轮询等会话出现：
   `sandbox-workbench/src/features/trajectory/useTrajectory.ts:1-17,95-103,130-145`。

**断线重连**（客户端三层）：
- 传输层：socket.io `reconnection:true, delay:1000, attempts:5`，token 同时挂到 polling
  `extraHeaders`（跨 transport 一致）：`packages/sdk/src/client.ts:38-58`。
- RPC 层：`createSocketHandlerReliable` 在等 ack 期间**同时监听 disconnect 与超时**，避免永久挂起
  （`packages/sdk/src/utils/socket.ts:67-110`）；`waitForSocketConnect` 支持「等重连或 reconnect_failed」
  （`packages/sdk/src/utils/socket.ts:3-46`）。
- 状态恢复层：`agent.getCurrentState()` 一次性拉回 `{queue,current}`，重连后重建前端队列
  （`packages/sdk/src/modules/agent.ts:520-535`；IDE 侧用法 `procode-ide/packages/spec-client-store-procode/src/stores/chat.ts:305-330`）。
- **重连耗尽不是静默**：把当前消息补一个 error block、标 error、清队列、收所有 session 的 loading
  状态（`procode-ide/packages/spec-client-store-procode/src/stores/chat.ts:852-888`）。
- **「连上」≠「能用」**：另有一条 `startup-ready` ack 探针（3s 超时判活）与「30s × 10 次 + 指数退避
  封顶 10s」的启动等待（`procode-ide/packages/ide-procode/src/utils/probe-sandbox-socket-alive.ts:1-27`、
  `wait-for-sandbox-startup-ready.ts:1-60`）。

对照 daluo：daluo 的 web server 在 `spec/b3-server.md:44-48` 明确把 **WebSocket/SSE 列为 Out of Scope**，
即目前只有「请求/响应」，没有服务端主动推进度这条通道。上面 4 条背压机制在 daluo 里**都没有对应物**。

### 2.6 鉴权与多租户

**单 token 常量时间比对**：HTTP 与 socket 握手两条中间件共用 `tokensMatch`，
先比长度再 `timingSafeEqual`，且整体 try/catch（长度不等或异常一律 false，不抛）：
`sandbox-server/src/auth.ts:13-22,52-95`。
**白名单免鉴权路径**（有意为之）：`/health`、`/debug` 页面、`specs/<x>/prototype/**` 静态预览
（iframe 子资源无法带 Authorization）——`sandbox-server/src/auth.ts:28-32,56-70`。

**边缘网关鉴权**（这是最能借鉴的一层）：hosting 平台会**替换入站 Authorization 头**，用
`Authorization` 带口令在该平台上永远 401。所以口令下沉到边缘，四通道任选：
①浏览器口令页 → 下发 cookie ②`?token=<口令>` 一次性换 cookie ③`X-Sandbox-Token` 头
④直连时 `Authorization`；未授权时按 `Accept` 分流（浏览器给 HTML 口令页、脚本给 JSON）。
后端因此可以**完全不设口令、只监听内部端口**。
`deploy/proxy.mjs:1-40,88-110`。
另外网关**不假定后端端口**：standalone 用 portfinder 会静默换端口，所以默认随机高端口并
**以后端 `/health` 自报的实际端口为准**（否则表现为「口令怎么填都是 401」的离奇现象）：
`deploy/proxy.mjs:45-55`。

**多租户**：
- 平台形态：每个应用一个沙箱，`authToken = "${appId}|${sandboxId}"`（`appId` 来自页面全局，
  `sandboxId` 来自平台下发的沙箱记录）；沙箱列表按应用分页查询、按创建时间倒序取首条
  （`procode-ide/packages/spec-client-store-procode/src/stores/sandbox.ts:24-42,148-190`）。
- 单沙箱内多项目：`?projectId=` / socket `handshake.query.projectId` → 工作区落到
  `projectsRoot/project_<id>`；**只在 workspace 模式生效，否则静默忽略——于是专门加了
  `scopeInfoOf()` 把 requested/applied/resolved 如实回给界面**，避免"填了项目 id 文件还是落本部署"
  （`sandbox-server/src/utils/path.ts:22-74`）。
- 沙箱生命周期三态：`listSandboxes → sandboxStatus==='running' → checkSandboxReady(url,id) → connect`，
  连接超时 30s、重连 5 次（`procode-ide/.../stores/sandbox.ts:148-190`、`.../utils/constants.ts:15-21`）。

---

## 3. 「daluo 没有的机制」清单

> 判据：机制层面 daluo 无对应物且**值得借**（不是已有物的语义微调）。带 ★ 为 TOP 15。

**A. 远端执行与传输（daluo 完全没有这一层）**

1. ★ **沙箱即服务：agent 会话跑在远端进程，客户端只拿事件流**。
   解决：agent 不占用户机器、环境由镜像保证一致、浏览器/IDE 即用。
   `sandbox-server/src/index.ts:127-166` + `packages/sdk/src/client.ts:26-70`
2. ★ **单端口反代 + 边缘鉴权网关（口令四通道 + Accept 分流 + 后端只监听内部端口）**。
   解决：托管平台改写 Authorization 导致永远 401；顺带解掉 CORS（同源）。
   `deploy/proxy.mjs:1-40,88-110`
3. ★ **「以后端自报端口为准」的反代**（上游会静默换端口）。
   解决：端口被占 → portfinder 静默换 → 反代打错进程 → 症状伪装成「口令错」。
   `deploy/proxy.mjs:45-55` + `sandbox-server/src/index.ts:197-204`
4. ★ **socket.io ack RPC 统一壳 + payload 摘要化日志**（截断深度/数组预览/Buffer 只留字节数、
   高频事件降级 debug）。解决：socket 事件无统一错误与日志面，大 payload 刷爆日志。
   `sandbox-server/src/utils/socket.ts:1-46,50-95`
5. ★ **`startup-ready` 就绪探针 + 有界退避等待**（3s 判活；30s × 10 次，退避封顶 10s）。
   解决：「socket 连上」不等于「服务可用」——启动期连上是常态，没有这条会在启动窗口里误判。
   `procode-ide/packages/ide-procode/src/utils/probe-sandbox-socket-alive.ts:1-27` +
   `wait-for-sandbox-startup-ready.ts:1-60`
6. **`getCurrentState()` 断线重连后的队列/当前消息恢复**。
   解决：刷新页面/换设备/断线重连后前端队列丢失，看不到「还在排队的那几条」。
   `packages/sdk/src/modules/agent.ts:520-535`
7. **沙箱创建/复用/就绪三态状态机**（list → status===running → ready 探针 → connect；30s 超时/5 次重连）。
   解决：没有「沙箱」这个资源实体时，无从表达「复用上次那个还是新建」。
   `procode-ide/packages/spec-client-store-procode/src/stores/sandbox.ts:148-240`

**B. 服务端会话与队列语义（daluo 有 steps 调度器，但没有「跨连接的多会话服务端队列」）**

8. ★ **busy 即入队 + 把 `queued:true` 回给调用方**。
   解决：并发派活时调用方不知道该提示「已排队」还是「已经在跑」。
   `sandbox-server/src/modules/agent.ts:120-133`
9. ★ **abort 的两级语义**（正在跑 → abort 并 await；在队列 → 只摘除），且 `aborted` 状态不被
   finally 覆盖回 `finished`。解决：「停止」到底停谁、以及状态被收尾逻辑改回 finished 的失真。
   `services/message-transport.ts:263-293,578-586`
10. ★ **forceStop = 清队列 + 先同步落盘 + 再 abort**，并用 `forceStoppedPersistedMessageId`
    防重复落盘。解决：强停时最怕「消息丢了」或「落盘两次」。
    `services/message-transport.ts:1260-1283,618-630`
11. ★ **落盘串行化（persistChain）+ 显式「不要 await 下一条，否则死锁」**。
    解决：并发/续跑时两条消息同时写同一份历史 → 交叉损坏。
    `services/message-transport.ts:103,568-573,618-624`
12. **队列变更事件 100ms 防抖 + 状态唯一写入口**（改状态自动触发广播，二者不可分叉）。
    `services/process-state-manager.ts:40-52` + `services/message-transport.ts:177-198`
13. **队列/缓存上限**：`maxQueueSize` 超限抛错；agent 缓存 LRU 淘汰最久未用会话。
    `services/process-state-manager.ts:64-72` + `services/session-manager.ts:36-49,57-80`

**C. 沙箱内运行时治理（daluo 只有一个本机 bash 工具）**

14. ★ **worker 池：按 fingerprint 分池 + session 亲和 + 每 worker 活跃会话上限 + 空闲回收**。
    解决：多会话并发时串行化/互相踩；以及「跑完就死」的启动成本。
    `opencode-runtime/src/embedded-opencode-instance.ts:104-108,147-152,1001-1032,1413-1443`
15. ★ **worker 隔离分级：管理面失败只轮换 management transport（不打断在跑的任务），
    执行面故障必须等 lease 排空后换 worker——不允许用一次健康 status 把执行面故障掩盖掉**。
    解决：探针能通但实际执行已坏；以及「修了探针顺手把坏 worker 放回池子」。
    `embedded-opencode-instance.ts:1053-1105,1082-1088`
16. ★ **worker 自愈**：DB 损坏签名 → 改名 `.corrupted-<ts>`（含 -wal/-shm）→ 重启一次；
    启动失败 3 次带指数退避 + 抖动 + 全局错峰。
    `embedded-opencode-instance.ts:688-703,204-228`
17. **用 PATH 前置 launcher 关 core dump**（`ulimit -c 0` 后 exec 真身），不改宿主策略、不改
    宿主进程资源。
    `embedded-opencode-instance.ts:660-684`
18. **SSE 长连接单独 client/连接池**，且重连耗尽时只轮换 SSE transport（不打断同 worker 的 prompt
    与管理请求）。解决：长连接占满连接池把业务请求饿死。
    `embedded-opencode-instance.ts:1035-1051,1114-1150`
19. ★ **进程树归属的端口发现 + 固定基线启发式**（区分「分配空闲端口」与「谁在监听」，只认本沙箱
    后代进程，并固定首次快照做兜底）。解决：用户起的服务在界面里看不见 / 别人的服务混进来。
    `sandbox-server/src/utils/port-scan.ts:1-30,60-100,287-288`
20. ★ **孤儿进程「下次启动先收尸」**（PPID=1 + 命令行特征 + cwd 归属三重判定，绝不按端口盲杀；
    Windows 走 CIM 而非 `ps`）。解决：宿主被 SIGKILL 时 finally 不执行，孤儿累积（真机 3 天 39 个）。
    `standalone/specs/spec-reap.ts:1-30,84-120,178-200` + `bin/standalone.ts:57-70`
21. ★ **杀掉整个进程组（tree-kill）**。解决：`spawn(shell:true)` 的孙进程（vite 等）用
    `child.kill()` 杀不掉，继续占端口。
    `sandbox-server/src/modules/exec.ts:12-24` + `standalone/specs/spec-reap.ts:1-12`
22. **边跑边推的命令输出通道 + 独立 abort**（`cmd:exec-output-<sessionId>` 事件 + `cmd:abort`）。
    daluo 的 bash 工具是同步返回 stdout，没有「流式回显 + 单独停某条命令」。
    `sandbox-server/src/modules/exec.ts:47-58,75-88`

**D. 文件与工作区（daluo 的 write/edit 是单机直写）**

23. ★ **原子写（temp + rename）+ 同路径并发写拒绝 + 断连中止半成品**。
    `sandbox-server/src/modules/file-system.ts:241-247,262-333,494-520`
24. ★ **客户端分块上传（64KB/ack 120s/等重连 300s/整次重试 3 次）+ 把「上一个连接已死」类错误
    也算可重试**。解决：大文件传一半断线，以及「重试才可能成功」的错误被当成不可重试。
    `packages/sdk/src/modules/file-system.ts:14-32,180-243`
25. **文件变更订阅做 UI 增量**（watcher 事件带 taskId 隔离多订阅者 + `awaitWriteFinish` 去抖 +
    忽略清单；前端据此刷新阶段进度/产出清单，**不新增事件协议**）。
    `sandbox-server/src/modules/file-system.ts:390-470` +
    `sandbox-workbench/src/features/agent/useSpecifyProgress.ts:1-20`
26. ★ **工作区导出：先预扫体积再开流（超限 413），并把排除清单与原始体积写进响应头**。
    解决：流式响应一旦开始写 body 就改不了状态码；以及「导出悄悄少东西」。
    `sandbox-server/src/modules/project.ts:126-186`
27. **路径逃逸防护 + 边界如实标注**（用 `path.relative` 而非前缀比较，避免 `workdir-bak` 骗过；
    注释明说「这是词法校验、不解析 symlink，留此说明备查」）。
    `sandbox-server/src/utils/path.ts:78-114`

**E. 可观测与记录（daluo 有 JSONL + fold，但缺下面几条）**

28. ★ **JSONL 崩溃安全：header 与首个事件放同一次 `appendFileSync`；恢复时以分片为真相、
    索引只当缓存；尾部半行截断 / seq 不连续截断 / 首行非 header 截断；损坏分片丢弃并记 notes/repaired**。
    `execution-log/src/jsonl-store.ts:1-14,124-170,215-240,395-475`
29. ★ **「先落盘，失败则内存与 seq 都不前进」**——磁盘是真相，内存是投影。
    `execution-log/src/session-log.ts:190-206`
30. ★ **记录器绝不抛：所有记录方法包在 `safe()` 里，失败降级为一条 warn**。
    解决：日志是旁路，绝不能让一次 agent 运行失败。
    `execution-log/src/recorder.ts:1-10,537-545`
31. **冻结的线上契约文件**（`wire.ts`：只放类型与常量、不 import 内部实现、只增不改；
    全量 payload 不进 socket，用 seq 回查）。
    `execution-log/src/wire.ts:1-18` + `apps/spec-server/src/modules/trajectory.ts:1-20`
32. **单事件体积上限（按事件类型可覆盖）+ 事件入队前 JSON 快照 + 大载荷跳过深冻结**。
    `execution-log/src/session-log.ts:186-206,329-335,337-362`

**F. 内容分发与治理（daluo 的 skills 是本地目录，没有多版本/指纹/层级）**

33. ★ **技能/资产按内容指纹（sha256 前 12）做版本主键 + `<name>/<指纹>/` 目录天然可回滚 +
    「基线层/项目层」双层 + 锁定（首次取用那一版）**。
    `standalone/specs/spec-skills.ts:22-23,79-96,177-195,310-343`
34. ★ **运行内冻结**：技能/钩子在一条消息开始时取用一次并冻住，中途上传只影响下一条消息；
    若指纹变了才让在跑的 worker 丢缓存重建。
    `standalone/opencode-agent.ts:160-206`
35. **离线依赖资产**（`资产/依赖/` + 清单.json + `.versions/<v>` 归档 + 保留条数），
    沙箱不出网也能构建。
    `standalone/specs/spec-assets.ts:31-32,179-230,463-503`
36. ★ **沙箱能力自检**（工具链/浏览器/出网 registry 三类如实探测，落
    `<workdir>/.sandbox-capabilities.json`，`--check-env` 可进镜像健康检查；缺失时只给可用候选 +
    明确原因，**不静默降级**）。
    `standalone/specs/sandbox-capabilities.ts:1-70,80-95`
37. **钩子（hooks）体系**：声明式 `HookDef{event,when,...}` + 基线/项目双层 + 运行结果落日志 +
    失败作为「结果」回给用户（含日志相对路径）。
    `standalone/specs/spec-hooks.ts:124-200,471-520` + `standalone/opencode-agent.ts:440-470`

**G. 前端/编排细节**

38. ★ **「折叠只有一处真相」**：前端收到推送后防抖重拉 snapshot，绝不自己再实现一遍 fold。
    `sandbox-workbench/src/features/trajectory/useTrajectory.ts:1-17,130-145`
39. **重连耗尽 → 把当前消息补 error block + 清队列 + 收所有 session 的 loading**（不静默卡住）。
    `procode-ide/packages/spec-client-store-procode/src/stores/chat.ts:852-888`
40. ★ **并发执行器：不抛第一个错误，等全部跑完再聚合抛出**（昂贵的 LLM 调用已经在途，
    立即抛会丢掉它们的结果与「到底哪些失败了」）；另支持**启动错峰**打散下游压力。
    `standalone/orchestration/concurrency.ts:1-30,44-56`
41. **多通道路由（pre-init / macro / conversation / fast）按工作区状态分派**，
    而非单一「一条链」。
    `standalone/channels/router.ts`、`docs/standalone-vs-codewave-gaps.md:1-12`
42. **引擎侧扇出并行（各开独立会话）**：因为模型侧 `task`(subagent) 是**串行**的，
    提示词写「并行」是自欺，只能引擎侧扇出；每轮独立 abort key。
    `standalone/opencode-agent.ts:215-236,370-386`
43. **工作区快照/确认/回滚三态**（temporary snapshot → confirm → restore；
    「是否有未确认变更」只看标记文件 `.data/unconfirmed-state.json`，不看结果文件是否存在）。
    `procode-ide/packages/spec-client-store-procode/src/stores/snapshot.ts:414-423` +
    `.../docs/sdd-snapshot-pr2-frontend-plan.md:1-30`
44. **ask/user-question 全生命周期**：替换旧 ask 时先 deny 掉旧 pending、resolve 去重、
    超时用推荐项/首选项自动作答（10 分钟可配、0=不自动答）、abort 联动、已回答 ask 定时清理。
    `sandbox-server/src/services/agent-ask-manager.ts:100-215,290-310`

---

## 4. 「细节做到位」样本

> 选的是**边界/异常/失败/并发/安全**上的细代码，每处一句话说清「为什么这样做」。

1. **token 比对先比长度再 `timingSafeEqual`，且整体 try/catch**
   ——长度不等直接 false、异常也 false，避免异常本身成为旁路。
   `sandbox-server/src/auth.ts:13-22`
2. **header 与首个事件写进同一次 `appendFileSync`**
   ——「这样任何时刻崩溃都不会产生『有事件但没 header』的分片」。
   `execution-log/src/jsonl-store.ts:124-131,160-167`
3. **恢复时以分片为真相、索引只当缓存**，并区分「尾部半行截断 / seq 不连续 / 首行非 header」
   三种损坏各自处理，全记进 `notes` + `repaired` 标志。
   `execution-log/src/jsonl-store.ts:215-240,395-475`
4. **消息收尾时强制 flush 节流尾包，并显式注释「不要 await 下一条，会死锁」**
   ——落盘串行化与队列推进的耦合点，最容易写错的一行。
   `services/message-transport.ts:588-591,618-624`
5. **节流 key 变化先 flush 前一条事件**（保证跨 key 的顺序），`trailing:true` 保证最后一帧不丢。
   `services/message-transport.ts:748-770`
6. **管理面恢复不得解除执行面隔离**：`if (worker.quarantineKind !== 'execution')` 才允许放回池子，
   注释写明「不能用一个健康的 status 响应掩盖 prompt 故障」。
   `embedded-opencode-instance.ts:1082-1090`
7. **core dump 用 PATH 前置 shell launcher 关闭**：`ulimit -c 0 || exit 126` 再 exec 真身，
   并显式说明「不改宿主进程、不改宿主全局策略」。
   `embedded-opencode-instance.ts:663-684`
8. **端口发现的基线固定为首次快照**：注释解释「基线一旦右移，就会让服务一闪而过」——
   这是把启发式规则失效模式想清楚之后才写得出的一行。
   `sandbox-server/src/utils/port-scan.ts:76-85`
9. **收尸判定三重保守 + 绝不按端口盲杀**（PPID=1、命令行特征、cwd 在自家根下），
   并且 Windows 分支不用 `ps`（会抛错被吞 → 静默不回收）而走 CIM。
   `standalone/specs/spec-reap.ts:84-120,178-200`
10. **同名路径并发写直接拒绝**（`writingAbsPaths`）+ 失败路径 `abortWriteFileTask` 同时
    destroy 流并 unlink 临时文件。
    `sandbox-server/src/modules/file-system.ts:255-269,241-247`
11. **客户端把 `Task not found` / `Write already in progress` 归入可重试**
    ——这两种在语义上恰好是「服务端 taskId 随旧连接死了」，重试（重新 start）才是正解。
    `packages/sdk/src/modules/file-system.ts:22-32`
12. **`X-Export-Excluded` / `X-Export-Size-Bytes` 响应头 + CORS `exposeHeaders`**
    ——「把排除清单回给调用方：绝不『默默丢』东西」；头不 expose 时跨域前端只能拿到 null
    （注释写明是实测踩到）。
    `sandbox-server/src/modules/project.ts:167-170` + `sandbox-server/src/index.ts:110-114`
13. **路径越界用 `path.relative` 判据并解释为何不用前缀比较**（`workdir-bak` 会骗过前缀），
    同时明写「不解析 symlink」这一已知边界。
    `sandbox-server/src/utils/path.ts:96-114`
14. **exec 退出码归一**：`code === null && signal ? 130 : (code ?? 0)`（被信号杀死 → 130）。
    `sandbox-server/src/modules/exec.ts:66-72`
15. **前端区分「还在拉会话列表」与「拉完了但没有会话」**：少了 `sessionsLoaded` 标志时，
    连到空服务会永远显示「读取轨迹…」（连转圈都是假的）。
    `sandbox-workbench/src/features/trajectory/useTrajectory.ts:26-44,95-103`
16. **`createSocketHandlerReliable` 在等 ack 期间同时挂 disconnect 与超时**，
    防止「请求发出后对端消失」把调用方永久挂住。
    `packages/sdk/src/utils/socket.ts:67-110`
17. **`normalizeWorkdir` 做 realpath**：macOS `/tmp → /private/tmp` 别名会让 opencode 把
    同一目录的 read/bash 判成「工作区外」而拒绝，表现为模型反复换写法空转。
    `apps/spec-server/src/standalone-server.ts:60-90`
18. **CJK 路径下自实现递归删除**：`fs.rmSync(recursive)` 在中文路径**静默不删**（不抛错、
    existsSync 仍 true），导致「每轮先清工作区」失效。
    `standalone/specs/fs-safe.ts:1-52`

---

## 5. 优先级建议（如果要往 daluo 搬）

| 优先级 | 借什么 | 为什么先借它 |
|---|---|---|
| P0 | 4 号（ack RPC 壳 + payload 摘要日志）、8/9/10 号（队列语义 + abort 分级 + forceStop 落盘） | 不需要引入「远端」这个新概念，纯本地就能吸收，且直接加固 daluo 已有的 steps/abort/落盘 |
| P0 | 28/29/30 号（JSONL 崩溃安全 + 先落盘 + 记录器不抛） | daluo 已有事件溯源/fold，这三条是把「旁路日志」变成「可信账本」的最小补丁 |
| P1 | 20/21 号（孤儿收尸 + tree-kill）、23/24 号（原子写 + 可重试分块上传） | 都是 daluo 现有 bash/write 工具的真实失效模式 |
| P1 | 36 号（能力自检）、33/34 号（内容指纹多版本 + 运行内冻结） | 对 skills/资产这条线是结构性升级，但需要先定「层」的概念 |
| P2 | 1/2/3/5/6/7 号（沙箱即服务整条线） | 这是**新架构**（远端沙箱 + 网关 + 资源实体），要单独立项；建议先借 5/6（就绪探针 + 状态恢复）这两个**不依赖远端**的 |
| P2 | 14/15/16/18 号（worker 池 + 隔离分级 + 自愈 + 连接池隔离） | 只有 daluo 真要多会话并发/常驻服务端时才需要；但 15 号的「探针健康 ≠ 执行健康」原则现在就能用在 daluo 的工具可用性判定上 |

---

### 附：本报告未覆盖 / 存疑

- `hicode-sandbox` 的 CodeWave 平台面（billing/NASL Storage/doc-parse/snapshot API）已从仓库删除
  （见 `docs/standalone-vs-codewave-gaps.md:1-5`），故「平台侧」机制只能从 standalone 与 IDE 客户端反推。
- `procode-ide` 的 `sandboxAPI.createSandbox/listSandboxes/checkSandboxReady` 是**注入接口**
  （`packages/spec-client-store-procode/src/types/sandbox.ts:31-47`），真实实现不在本仓库，
  因此「平台如何创建沙箱」这一层只看得到契约与客户端超时/重试策略。
- `spec-agent-web` 与 `popo-sdk` 已确认与本次调研无关，未展开。
