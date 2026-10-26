# B3 server（最小 HTTP 壳——产品壳可被外部调）

> 状态：**accepted（实现验证 2026-09-09）**。roadmap 阶段 B B3——server/API 是 product-v1 换壳生长点
> （sirius 有 CLI/TUI/server 壳；daluo 做最小 HTTP 壳，agent 核心已完备，壳只做消费）。完成判据：**server 可被外部调**（真跑验收 2026-09-09：测试起真 http ephemeral 端口 fetch 全通过）。

## Problem Statement

核心 + CLI 已完备（阶段 A + B1）。要把 daluo 的 agent 能力变成「可被外部程序调用的 API」——其他工具/进程通过 HTTP 跑一次 agent 会话拿回复与日志。锚点语义（sirius server/API）：外部可调。

## Solution

**新包 `packages/server`（@daluo/server）消费 core**（product-v1「新界面=新包」生长点，非另起炉灶）。

**原生 `node:http`，不引 HTTP 框架**——tech-stack 无 server 依赖（少依赖纪律：核心/CLI/server 三层，server 只是薄壳路由，无框架必要）。

```
GET  /health          → { ok: true }                      （存活探针）
POST /chat            body { prompt, sessionId?, logFile? } → { reply, logFile }   （跑一次 AgentRunner）
GET  /sessions        → 复用会话列表（同 B1 daluo ls 语义）
```

- **/chat**：`AgentRunner.run`——session 落 `cwd/.daluo/sessions/s-<ts>.jsonl`（同 CLI 约定）；不带 logFile → 新会话；带 logFile → 续跑（restore 历史）。**`logFile` 只接受会话目录下的 `.jsonl` 文件名**（与 `/events` 的 `session` 同走 `resolveSessionFile` 三道门：basename / isWithinDir / realpath 后判包含；越界、含路径分隔符或非 `.jsonl` 一律 **400**，错误信息透出——不静默回落）。响应里的 `logFile` 字段返回**会话文件名**（basename），续跑把它原样传回即可。tools 缺省 daluoTools。真 LLM 从注入的 LlmClient 来（服务方装配，可注入 mock 测路由）。
- **会话目录 / llm / decision 注入**：`createDaluoServer(opts)` 收 `{ llm, cwd?, decision?, tools? }`——纯路由壳，不碰进程全局（可测）；llm/decision 生命周期由装配方（bin）管。
- 错误：body 非法 / prompt 非空缺失 → 400 JSON `{ error }`；内部错 → 500。**headers 已发出后出错：不补 500，destroy 连接**（此时再 `writeHead` 会抛 `ERR_HTTP_HEADERS_SENT` 变成 unhandled rejection；流式响应的中途错误只能拆连接让客户端看到异常结束）。分类沿用 cli 语义（config 在装配侧）。
- **装配（bin）**：读 env/.env → LlmClient → decision → createDaluoServer → listen(port)。端口 env `DALUO_PORT` 缺省 3000。

## Testing Decisions

- `packages/server/test/server.test.ts`（5 用例，全绿）：ephemeral 端口起真 http server + fetch——/health 200；/chat mock llm → 200 reply + logFile 落 `.daluo/sessions`（EventLog.restore 重放 created/user/assistant）；/chat 带 logFile 续跑（第二条 user 追加 + 首轮历史喂 LLM）；缺 prompt / body 非 JSON → 400；/sessions 列会话 + 404。
- 真跑 smoke（skipIf !key）：POST /chat 真 LLM 一次 → reply 非空（`server.smoke.test.ts`）。
- **seam**：createDaluoServer 收注入（llm/cwd/tools），不碰 process——路由纯逻辑可测；decision 每请求自建并 dispose。
- 自审：真消费核心（AgentRunner/EventLog/会话目录同 CLI），非空壳 mock 数据接口。

## 演进（2026-09-15）：认证与载体移进 `spec/web-transport.md`

b3-server 的 Out of Scope 原列「认证/限流/TLS/WebSocket/流式 SSE over HTTP」。本轮 M1-1 把其中
**认证 + 信任围栏 + 载体 seam** 落进新 spec `spec/web-transport.md`（并补上本文缺的那件：
**根本没有 bin**——`createDaluoServer` 此前无任何调用方，`daluo serve` 是本次新增的入口）：

- 路由实现搬到载体无关的 seam（`createDaluoFetch`：`Request → Response`），`createDaluoServer` 降为
  node:http 适配器；本文的 3 个端点语义不变（`/health` 现在免认证但仍过围栏、`/chat` 与 `/sessions` 要 cookie）。
- 新增：只绑 loopback、信任围栏（Host/Origin/Sec-Fetch-Site）、launch token → 签名 cookie、
  请求体 1 MiB（按字节）上限。
- 仍留 Out of Scope：TLS、多用户/配额、WebSocket、桌面帧管道。（**SSE 已落地**——见 `spec/web-transport.md` §5；2026-10-08 更正。）

## Out of Scope

- 限流/TLS/WebSocket（认证与围栏已移入 `spec/web-transport.md`；**流式 SSE over HTTP 已落**，见该文 §5）。
- 多用户/并发配额（v1 单进程串行，Node 天然并发即可）。
- TUI（B2 暂缓）。完整框架化（Express/Fastify——无必要）。

## Further Notes

- 与 B1 同目录约定：`.daluo/sessions` 会话日志唯一真相——server 与 CLI 共享同一批会话，可互操作（server 跑的会话 `daluo ls` 可见、`chat --resume` 可续）。
- 新包不铺空壳：只有上述三个端点，每个真消费 core。

## 演进（2026-10-08）：作为主集成面（`G9-10`，收口）

> 立项时记「现状：有（浅）」，勘察实测与记账不符（见文末「陈旧记账」表）。故本轮**不新增能力**——
> serve / 认证 / 事件流端点组 / 错误语义都已落地，本文只把事实收拢成契约、补一条此前无判据的性质、
> 并把缺口如实登记。

`G9-10` 的完成判据里有「**集成面有明确契约和错误语义**」。立成事实：

**通道两条，任一有效即放行。** 端点表的档位分布 = **65 条 `auth: 'any'` + 2 条 `auth: 'public'`**
（public 只有 `GET /health` 与 `ANY /auth`）。**没有第三条 public** —— public 等于免认证，误设一条就是一条
裸奔端点，故由结构闸钉住。

- 浏览器走 cookie（`POST /auth { token }` → `HttpOnly; SameSite=Strict` 签名 cookie，见 `web-transport.md` §3）；
- **脚本 / CI / IDE / SDK 走 `Authorization: Bearer <launchToken>`**（`auth.ts` 的 `defaultVerifier`，
  常量时间比较）。R6 原话：「API 调用走 `Authorization: Bearer`；同时兼容 cookie 会话」。
- **两条通道同口径**：未知路径两条通道都回 404（不把「路径不存在」报成「没授权」）；无效凭据一律 401
  （反泄漏：不暴露路径存在性）。

**契约对集成方自解释。** 401 的响应体自带指路：`{"error":"未授权：先 POST /auth { token }（token 见启动行）
换 cookie，或用 Authorization: Bearer <token>","code":"unauthorized"}` ⇒ 不必先读文档就知道第二条通道存在。

**错误语义类型化。** 4xx/5xx 都带 `code`，取值在 `ERROR_CODES` 词表（`error-codes.ts`，从包入口导出给产品）；
没显式给就按状态码补缺省（`DEFAULT_ERROR_CODE`）。判据：`error-contract.test.ts`（真 HTTP 扫面 + 结构门 + 闸自证能红）。

**事件流端点组。** `GET /events` 是 SSE（见 `web-transport.md` §5）：先按 seq 重放再跟随追加，`id` = 事件 seq
⇒ 断线重连（`Last-Event-ID`）= 重放，不重不漏。

**集成方最小闭环**：

```
daluo serve                                                     # 启动行打印 url 与 launch token
curl -H "Authorization: Bearer <token>" http://127.0.0.1:3000/sessions
```

### 补的判据（此前缺的那一格）

`packages/server/test/integration-surface.test.ts`：「**Bearer 认**」此前只由 miss 分支（有效 Bearer +
未知路径 ⇒ 404）与声明式假路由（`auth.test.ts`）覆盖，**没有一条让 Bearer 走通一条真业务端点拿到真数据**
—— 而那正是「能被脚本 / CI / IDE / SDK 稳定消费」这句话的直接证据。新判据补上它（真起 server + 真 Bearer +
真业务端点），并锚上阴性对照与错误码。

### 陈旧记账（实测更正）

| 记账 | 实测 |
|---|---|
| 本文 `:44` / `:48`：「SSE 仍 Out of Scope（紧接的下一块）」 | **SSE 已落**（`web-transport.md` §5 + `server/src/events.ts` + `events.test.ts`） |
| `web-transport.md` 的 Out of Scope 仍列「SSE 事件流本身」（同文 §5 就是它） | 自相矛盾 ⇒ 已更正 |
| `D§18.1`：「路由表迁移未完成，表尾仍有 if 链」 | **已归零**：顶层派发里 `url.pathname ===` 计数 = 0（`routes.test.ts` 断言） |
| 「58 条端点都认 Bearer」（`server.ts` / `static.ts` / `server.test.ts` 三处注释） | 表项 **67** ⇒ 认 Bearer 的是 **65** 条（67 − 2 条 public）；三处数字已校正 |

**仍 Out of Scope（本轮不动，如实登记）**：TLS（对外模式由平台反代终止）、多用户 / 配额 / 角色
（本机授权 = 单一操作员，token 即身份）、**WebSocket**（SSE 足够：会话真相 = JSONL + 纯函数 fold，
断线重连 = 重放）、桌面帧管道 / 端口转发。

---

## 演进：桌面服务端内部机制与发布面十二条（`G9-24`/`36`/`37`/`38`/`40`/`41`/`43`/`49`/`50`/`51`/`53`/`54`，2026-10-14 第 124 批）

这一族是上游**桌面服务端**（Electron 主进程 + 沙箱服务）的内部件。本仓的 serve 是**本机 loopback +
launch token + 事件日志**的形态，所以逐条是**形态不同/不适用**或**不做 + 触发条件** —— 写清楚，
免得它们继续以「待办」的样子挂在账上。

| 条目 | 今天的证据 / 裁定 |
|---|---|
| `G9-36` ack RPC 统一壳 + payload 摘要化日志（截断深度/数组预览/Buffer 只留字节数/高频降级） | **形态不同**：本仓**没有 ack RPC 层**（上行是一次 HTTP 请求 + 一次事件 append），日志是**事件流**（append-only JSONL，本身就是结构化摘要）；「Buffer 只留字节数」那条在本仓对应 `tool/result` 的**落盘 + stub**（`result-budget`）。**触发条件**：真出现「日志里塞了巨大 payload」的实测 ⇒ 先看现有预算与 stub 够不够 |
| `G9-37` startup-ready 就绪探针 + 有界退避等待（3s 判活；30s×10 次、退避封顶 10s） | **半在（形态不同）**：`serve` 起来就 `listen` 完成并打印端口（调用方拿到即就绪）；**沙箱/后端**侧有**探针**（`sandboxAvailability` 真跑一次空 profile）。**没有**「等另一个服务就绪」的有界退避（本仓不依赖外部常驻服务）。**触发条件**：真出现「必须等某个外部进程起来」的实例 ⇒ 那时照它的口径做（3s 判活 / 有界退避 / 封顶） |
| `G9-38` 断线重连后的队列/当前消息恢复（一次拉回 queue+current） | **已在（形态不同）**：SSE 断线重连 = **重放**（`GET /events?since=<seq>`），会话真相是 JSONL + 纯函数 fold ⇒ 「拉回当前状态」不需要单独的「queue+current」RPC；**输入队列**另有面（`daluo queue`）。**触发条件**：真出现「重连后状态对不上」的实测 |
| `G9-40` 服务端节流与背压（150ms throttle + key 变化先 flush + 收尾强制 flush；队列事件） | **已在（形态不同）**：页面侧用 **SSE**（服务端按事件推，客户端**背压**由 `body.cancel()` 停止轮询那套处理 —— 自审实测过永久泄漏与 46MB→95MB 内存问题并修掉）。**触发条件**：真出现「渲染跟不上事件速率」的实测 ⇒ 那时加**合并节流**（不丢事件、只合并渲染） |
| `G9-41` 重连耗尽不静默（补 error block + 清队列 + 收所有 session 的 loading） | **形态不同**：网页侧 SSE 断了由浏览器**自动重连**（`EventSource` 语义），页面在重连期间显示状态；**没有**「重连耗尽」这个终态（除非服务端进程没了，那时页面拿不到任何响应）。**触发条件**：真出现「服务端重启后页面一直转圈」的实测 ⇒ 那时补一条**显式错误态 + 重试按钮**（照 `G8-28` 侧栏三态的做法） |
| `G9-43` 多租户（appId 与 sandboxId 组合 token；projectId 的 requested/actual 区分） | **不适用（单机单操作员）**：本仓的 serve 用 **launch token + cookie**，信任围栏限定 loopback（`spec/web-transport.md` §2/§3）；**没有多租户**。**触发条件**：真做托管（与 `G9-34` 同源）⇒ 那时一并做（token 组合、项目归属、配额） |
| `G9-49` 沙箱能力自检（工具链/浏览器/出网 registry 三类探测落文件，可进镜像健康检查） | **半在**：**工具链**那类有（`sandboxAvailability` 真跑空 profile + `daluo doctor` 的环境检查）；**浏览器/出网 registry** ✗（本仓没有浏览器面）。**触发条件**：真做「沙箱即服务/镜像」时 ⇒ 那时把能力自检落成**可读文件**（供健康检查） |
| `G9-50` 离线依赖资产（清单 + 版本归档 + 保留策略），不出网也能构建 | **半在**：`verify:install` + `build` 走本仓依赖；**没有**「资产清单 + 版本归档 + 保留策略」这一层（那是**发布/镜像**的关切）。**触发条件**：真做离线/镜像分发时 ⇒ 那时定「哪些资产要归档、留几版」 |
| `G9-51` 技能/资产按内容指纹做版本主键 + 双层 + 锁定 | **形态不同**：技能是**目录 + SKILL.md**（`spec/skill.md`），按**路径**发现、由用户/git 管理版本；**没有**内容指纹主键与锁定（那是**资产分发**的关切）。**触发条件**：真做资产分发（技能市场/离线包）时 ⇒ 那时按**内容指纹**做主键（本仓已有 `fileHash` 的先例） |
| `G9-53` 安装与自助更新（24h 启动检查、`/update`、镜像与幂等一键脚本） | **不做**：本仓的安装是 `npm i -g` / 源码直跑，**没有自助更新器**（更新器要处理「自己替换自己」「回滚」「校验签名」三件，而 `npm` 已经做了）。**触发条件**：真做分发（安装包/镜像）时 ⇒ 那时定「谁负责更新、失败怎么回滚」 |
| `G9-54` 发布包与源码树分离（dist 是 bundle，source 只在 GitHub） | **已在（形态不同）**：`scripts/build.ts` 产出的 `dist/` 是 bundle（只含 `run.js` + `page.{css,js}`，**不带** `spec/*.md`）；源码在仓里（GitHub）。**触发条件**：真做 npm 发布时 ⇒ 那时定 `files` 白名单（别把 `.scratch/`、测试、spec 打进去） |
| `G9-24` 本地离线语音输入（whisper.cpp + 体积 + 降级路径） | **不做**：要引原生依赖（whisper.cpp 模型体积上百 MB），而输入路径今天是**打字**；语音在**上游**是产品亮点（桌面端），本仓没有桌面端。**触发条件**：真做桌面端且用户要语音 ⇒ 那时先定「模型从哪下、离线怎么保证、失败怎么降级到打字」 |

## 演进：就绪探针与状态恢复（`P1-77`，2026-10-21，只读裁定）

条目两问：「连上 ≠ 能用」与「重连后队列会丢」。核对结果：**恢复那一半早已落，就绪探针不做**。

| 条目问的 | 现状（证据） |
|---|---|
| 重连后**队列**会丢 | **不丢**：`GET /queue` 从**日志 fold 态**现取 `pendingInputs`（跑着读活日志、没跑就 `EventLog.restore`）—— 状态的唯一写入口就是事件日志，所以「重连能不能拉回」不依赖任何内存影子 |
| 重连后**当前一轮**会丢 | **不丢**：`/events` 与 `/watch` 都按 `Last-Event-ID`（或 `?since=`）**按 seq 续取**；够不着就**老实报 `gap`**（判据：`watch.test.ts` 的「旧游标 ⇒ 报 gap」），页面据此整块重取，不假装只差几条 |
| 「连上」不等于「能用」（startup-ready） | `/health` 是**存活**探针：无条件 `{ ok: true }`（本文档第 17 行就是这么定义的） |

**`ready` 字段不做**：它的真实消费者是容器编排的 readiness probe，而本仓**没有部署工件**（无 Dockerfile / compose /
k8s 清单），`/health` 的读侧只有外部页面与运维的存活检查（`spec/auth-principal.md` 只把它当「免鉴权的白名单端点」）。
在这里加 `ready`/`missing` 就是一个**没有读侧的死字段** —— 与 `P1-39` 那一课的教训正好相反（落字段的同时要有消费者）。
**重估条件**（可机械检索）：仓里出现 `Dockerfile` / `deploy/` / k8s 清单，或出现「进程活着但依赖没配好、探测方据此接了流量」
的实例 ⇒ 那时加 `ready`，并在**同一次改动**里把它接到部署工件的 probe 上。


## 演进：页面的「一次拉回」补齐（`P1-77` 收口，2026-10-23）

上一节把三问核对成「不丢 + 探针不做」，但那核的是**服务端有没有读得出的真相**。
今天按「条目要的东西码里都有」重核**页面这一侧**，发现两处把队列当成「只有自己会改」的写法
（同一根因，都在 `packages/server/src/ui/page.js`）：

1. **队列面板只认「投递」**：`render()` 里只有 `message/user` 带 `inboxId` 时 `loadQueue()`，
   而队列的改/删/切档在事件日志里各是一条 `inbox/queued|edited|removed|requeued`（`session/inbox.ts` 一个动作一条）
   ⇒ **别的标签页/另一台设备**撤掉的那条，面板会一直挂着（自己点的那几下有 `queueOp` 里直连重取，所以只有看别人时才露）。
2. **`/events` 重连后一次都没回去问**：`EventSource` 断线会自动重连并带 `Last-Event-ID` **补事件**，
   但「此刻的队列 / 运行态」本来就有独立入口（`/queue` 读日志 fold 态、`/running` 读进程内运行态），
   页面没有 `onopen` 回调 ⇒ 断线期间只有 `inbox/*` 变化时要等下一次事件才对齐；跑着的回合也不会接回 `/live`。

落法三条（都在 `page.js`，不新增端点）：

- 纯函数 `队列可能变了(ev)`（`/* queue-sync:start|end */` 区段）：投递（带 `inboxId` 的 `message/user`）
  + 四个 `inbox/*` 名字**逐个列**、不做前缀匹配（词表是闭合的，放宽会连坐新类型）。`render()` 入口处
  **一处** `if (队列可能变了(ev)) loadQueue()`，原来 `message/user` 分支里那份内联重取并进这一处。
- `es.onopen` 是**唯一**的「连上就拉回」入口：**首连与重连同一条路**（不去区分首次——区分要一个守卫，而
  「首次由 subscribe 自己拉、重连由 onopen 拉」正是两份表达式各自漂的那种写法）。`subscribe()` 里原来那两行
  （`loadQueue()` + 内联的 `/running` 探测）已经并进这里；换会话守卫 `if (current !== name) return` 是第一句。
- 运行态探测收成 `探运行态(name)` 一份实现：探到在跑才 `setRunning(true)` + `openLive(name)`（`openLive` 自己先 `closeLive()`，重连重订幂等）；
  `running:false` **不**用来回落（探针可能比「即将开跑」更早发，回落只由 `/live` 的 done 帧或 `/chat` 返回负责）。
  审批条那处 `/running` 是**另一个消费者**（判「这条审批已失效」），没有合并。

判据 7 条在 `packages/server/test/ui-queue-resync.test.ts`（切 `queue-sync` 区段用 `new Function` 求值，
喂真形状的事件；接线部分按源码体切片 + 顺序谓词 + 「`loadQueue()` 只有三个调用点」的计数）。**词表同源**
那条对着 `SessionEvent` 联合（schema 是单一真相）比对函数里列的 `inbox/*` 名字 —— 将来联合加一条 inbox 事件，
要么当场决定它刷不刷队列、要么红。变异 5/5 真红（对**真源码**改的五处；另有两条测试内自带的对照样本）：

| 变异 | 结果 |
|---|---|
| `render()` 里去掉 `if (队列可能变了(ev)) loadQueue()` | 接线那条红（纯函数那条仍绿 —— 说明它测的就是这一处接线） |
| `es.onopen` 里去掉 `loadQueue()` | 「连上就拉回」与「三处拉取点」两条红 |
| `es.onopen` 里去掉换会话守卫 | 「连上就拉回」那条红 |
| `队列可能变了` 放宽成 `type.indexOf('inbox/') === 0` | 纯函数那条红（`inbox/nope` 被误判） |
| `队列可能变了` 少列一个名字（删掉 `inbox/requeued`） | 纯函数 + **词表同源**两条红 |

诚实边界：① `page.js` 没有 DOM 级测试台，**接线**判据只能是「源码体切片 + 顺序谓词」，
它挡不住「代码在而永不执行」这类错（真正的行为验证要真浏览器，本仓没有）；纯函数那条是真求值。
② 页面仍不做「标签页重新可见（BFCache/`visibilitychange`）时对齐」——手头没有现场证据说明需要。
③ **源码预算先省后入账**：本改动净 +19 行（`page.js` 7642 → 7661）。省过两轮（初稿 +32：压注释、把「首连守卫」换成
「首连与重连同一条路」），剩下的都是行为代码；`/ui.js` 是服务端原样吐出的**单个浏览器资源**，判据求值的必须是这份字节，
拆第二个资源要同时改 build 与两条装配路径。理由与治本路径（多文件/打包时搬出纯函数区段）已按惯例记在
`scripts/source-budget.json` 的 `notes` 里。
