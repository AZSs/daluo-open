# Web 传输载体（loopback + 信任围栏 + launch token + 载体 seam）

> 状态：**accepted（2026-09-15）**。M1-1（`TODO.md`「对齐 dsh Web 端」里程碑 1）——**UI 的地基**：
> 浏览器/桌面要能安全连上、载体的形状要可替换。本文把 `spec/b3-server.md` 的 Out of Scope 第 1 条
> （认证 / SSE）落成实现，并补上它缺的那件：**根本没有 bin**（`createDaluoServer` 此前无任何调用方）。

## Problem Statement

`b3-server` 只是「可被外部程序调」的最小 HTTP 壳：3 个端点、**无认证**、无流式、`listen(port)` 不传 host。
要对齐 dsh Web 端，第一块地基是**传输载体**，它必须同时解决四件事：

1. **谁能连**：daluo 的 agent 能 bash、能 write file——把端口开给非 loopback 等于把 RCE 交给网络。
2. **怎么授权**：浏览器场景没有命令行 env，需要一条「本机启动方 → 浏览器」的授权链。
3. **跨站/rebinding 防护**：本地 HTTP 服务是 DNS rebinding 的经典目标。
4. **载体可替换**：桌面端将来用自定义协议/帧管道（`spec/web-desktop.md` 的 M4），上层不该重写。

## Solution

三件一起做：**只绑 loopback** → **信任围栏**（每个请求都过）→ **launch token 换签名 Cookie**；
路由实现改成**载体无关的 seam**（`Request → Response`），node:http 只是其中一个适配器。

### 1. 只绑 loopback（host 不可配置成对外）

> **2026-09-20 补充**：`DALUO_SERVE_HOST` 仍**只接受 loopback**，除非同时声明了
> `DALUO_SERVE_PUBLIC_ORIGIN`（**§8 对外模式**）。下面是缺省形态的原文，逐字保留。

`listen(port, host)`，`host` 由 `resolveServeHost(env)` 决定：缺省 `127.0.0.1`；`DALUO_SERVE_HOST`
**只接受 loopback 值**（`127.0.0.1` / `::1` / `localhost`），其它值 **fail loud**（不是静默回落）。

- 为什么：dsh 的 Web 端显式拒绝 `--host 0.0.0.0`，原文理由是 *it would expose remote code execution
  to the network*（`packages/bundle/web-app/src/startup.ts:74-75`，见 `spec/web-desktop.md` 边界决策节）。
- 顺带补 `spec/b3-server.md:25` 的缺口：那里只写了 `listen(port)`——不传 host 会绑全接口。

### 2. 信任围栏（纯函数，`trust.ts`）

每个请求先过 `evaluateTrust({ host, origin, secFetchSite })`，任一不成立即 **403 + 原因**：

| 判据 | 为什么是它 |
|---|---|
| `Host` 必须是 loopback 主机名（可带端口） | 纯 HTTP 下浏览器读请求**不附** Origin/Fetch-Metadata，**Host 是 rebinding 唯一伪造不了的 header**（dsh `client/connection/src/api-request-trust.ts:1-16` 的注释把原理写清了） |
| 带 `Origin` 时必须与 `Host` **严格同源**（scheme + 主机名 + 有效端口全等） | 拦「页面被跨站脚本拿着 cookie 发请求」。**严格**是 2026-09-15 独立自审改回的：旧实现只比端口，于是 `Origin: http://localhost` 或 `https://127.0.0.1:3000` 对 `Host: 127.0.0.1:3000` 被放行——与「同源」声明不符。浏览器场景两端必然一致（页面按哪个地址访问、Host 就是哪个），故严格比较不误伤 |
| `Sec-Fetch-Site: cross-site` 直接拒 | 浏览器会主动声明跨站来源；有它就用它 |
| 缺 `Host` 直接拒 | HTTP/1.1 必带 Host（Node 自己会 400）；但 **HTTP/1.0 允许不带**——旧适配器把它补成 `127.0.0.1`，使这条判据在真实路径**不可达**（自审实测：无 Host 的 `/health` 得到 200）。现在适配器**不补**，缺 Host 落到这里 → 403。载体约定：调用方必须给出 authority（HTTP 适配器传 Host header；自定义载体自行决定） |

**唯一的例外：存活探针在对外模式下不判 Host（2026-12-02，下游审查 issue #2，`postmortem/0017`）**。
围栏在派发之前、对所有请求无例外，而编排系统的探活 Host **不带域**——K8s kubelet 直连 Pod IP
（`Host: <podIP>:<port>`）、Docker healthcheck、反代内部名；`DALUO_SERVE_TRUST_HOST_SUFFIX` 铺不到 Pod IP
⇒ `/health` 403、Pod 永远 NotReady。`auth: 'public'` 只免认证、不免围栏，存活端点成了空话。
修法是**按路由声明**而不是在派发里写 if：`RouteDef.fence: 'liveness' | 'readiness'`（`routes.ts`，目前 `/health` 与 `/ready` 两条，
且**只许挂在 `auth: 'public'` 上**——建表时抛），派发先查表（纯函数，只读声明、不提前返回）再把声明转交给
`evaluateTrust(input, policy, { probe: true })`（同日就绪探针 `/ready` 复用这一个豁免，`fence: 'readiness'`，`spec/web-readiness.md`）。规则本身在 `trust.ts`（围栏判据的单一来源），三条边界：

- **只在对外模式成立**（`policy` 非空）。本机模式下 Host 是 rebinding 唯一伪造不了的 header，没有任何豁免——
  **本机形态逐字不变**（本机形态的 Docker healthcheck 用容器内 loopback 探即可）。
- **只豁免判据一**。缺 Host 直接拒、判据二（Origin）、判据三（`Sec-Fetch-Site`）照旧。
- **豁免的是「Host 判据」，不是 API 面**：同一个 Host 打 `/auth`、带正确 Bearer 打 `/sessions` 仍 403。
  直连 Pod IP 的业务调用请走声明的公开主机 / 后缀（K8s：Service DNS 名 + `DALUO_SERVE_TRUST_HOST_SUFFIX`）。
- 代价如实记：能连到端口的人可以借 `/health` 得知「这里有 daluo」。`{ok:true}` 不携带会话内容；对外模式下端口
  本就对网络开放，存活与否本就能从「连接是否被接受」推断——不构成新的暴露面。

**不做**的事：不解析 User-Agent、不做 CSP——围栏只回答「这个请求是不是来自本机同源页面」。路径只在
**路由自己声明的例外**上有意义（上面那一条），围栏本身仍不认路径。

**第二个例外是 API 面**（2026-12-02，`spec/web-transport-api-plane.md`）：对外模式下，`Origin` 落在
`DALUO_SERVE_TRUSTED_ORIGINS`（逗号分隔的**精确源**）里的请求放行并标记为 API 面——派发层对它**只认 Bearer、
cookie 一律不算**，每个响应带 CORS 头，预检免认证回 204。它不破坏「环境凭据不跨源」：同站子域之间
`SameSite=Strict` 的 cookie 其实会跟着发，所以放行的是「声明过的调用方 + 它自己的凭据」，不是 cookie。
`Sec-Fetch-Site: cross-site` 那条**原样保留**（受信源必须与公开源同站）；Host 判据不因 API 面放宽；
`/auth`（种 cookie 的入口）只在界面面（路由上声明 `plane: 'ui'`）。全部规则与判据见那份 spec。

### 3. launch token → 签名 Cookie（`HttpOnly; SameSite=Strict; Path=/`）

- 进程启动生成**随机 launch token**（32 字节 hex），由 bin 打印在启动行（本机用户可见 → 粘进浏览器）。
- 两种换 cookie 的入口：`POST /auth { token }`（程序调）与 **`GET /auth?token=…`（浏览器启动链接：
  种 cookie 后 302 跳回 `/`，这样启动行打印一个链接就能直接用）**；token 不对 → **401** 且**不种 cookie**
  （常量时间比较，不泄漏前缀）。
- 签名 = `HMAC-SHA256(launchToken, `${sid}.${exp}`)`；**过期即失效**（TTL 缺省 12h，`opts.sessionTtlMs` 可调）。
- 之后**所有端点**（含将来的 SSE）都要求有效 Cookie；`/auth` 与 `/health` 除外（`/` 是**带 cookie 才可见**的落地页——`/auth` 的 302 落点，如实写明「这一版是 API 载体、前端在里程碑 3」）：
  - `/auth` 是拿 cookie 的唯一入口，当然不能要求 cookie；
  - `/health` 只是 `{ok:true}`（存活探针，供 bin/外部探活）。**它照旧过围栏**（缺 Host / Origin /
    `Sec-Fetch-Site` 三条一条不少），只在**对外模式**下不判 Host 允许集——§2 的例外之一（2026-12-02）。
    不泄漏任何会话内容；它只表达**存活**。**就绪**由 `GET /ready` 表达（2026-12-02，`spec/web-readiness.md`：
    查四件本地事实、不打模型、免认证低细节、同款探针豁免；「模型通不通」归要认证的 `POST /provider/test`）。
- **故意不加 `Secure`**：loopback 是 HTTP，加了浏览器不会回送（dsh `client/connection/src/browser-auth.ts:121` 同做法）。
- **请求体上限 1 MiB，按字节计**（`Buffer.byteLength`，不是 JS 字符数——40 万汉字只有 40 万字符却约 1.2MB），
  超限**立刻**回 **413**（不等 body drain 完；也不像旧实现那样 `req.destroy()` 掐连接——那让客户端只看到连接被拆）。
  适配器与 seam **同一口径**（都按字节；二次自审实测 seam 曾漏成字符）。
- 这是**本机授权**不是身份体系：不引入用户账号/多用户/角色。

**修订（2026-11-03，用户口径「我们本地启动，可不可以不带 token」）**：本机模式（只绑 loopback、
未声明 `DALUO_SERVE_TOKEN`、未声明对外公开源）**默认免 token**——`daluo web`（旧名 `serve`）的启动行直接给可打开的
URL，`/` 与全部端点不再要求先换 cookie。实现：`startServeServer({ localOpen: true })` 注入一个常量验证器
（`{ principal: LOCAL_PRINCIPAL, via: 'local' }`），`decideAuth` 对 `via: 'local'` **跳过通道档位匹配**
（角色仍照常判 403）；`DALUO_SERVE_TOKEN` / 对外公开源一旦声明，行为回到本节的 token 流程（本机想上闸有开关）。
安全口径不变的部分：仍只绑 loopback，源围栏对跨源请求照旧 403；**变的部分**：本机进程不再需要凭证，
它本来就能读工作区文件，威胁模型上不额外扩张——这是「本地开箱即用」换来的明确代价，不写成「没有影响」。

### 4. 载体 seam（`createDaluoFetch`）

```
createDaluoFetch(opts) → { fetch(request: Request): Promise<Response>; launchToken: string }   // 节选；全量字段以 `DaluoFetchHandle` 为准
createDaluoServer(opts) → node:http Server   // 只是上面的适配器：IncomingMessage → Request → fetch → 写回
```

- **句柄还报「工作根是什么、从哪来」**（2026-12-02，下游审查 issue #8，`postmortem/0017`）：`workspaceRoot()`
  与全部路由读的是同一个 `activeRoot`（`POST /workspace` 切换后跟着变）；`workspaceRootSource()` 是
  `'cwd' | 'settings' | 'process' | 'switched'` 四档之一（取值链见 `spec/settings.md` 决策 3 修订）。
  CLI 把它打进启动行；嵌入方（桌面壳）自己决定怎么报——句柄只负责如实说，不替宿主刷屏。

- 所有路由（health / auth / chat / sessions，将来的 events）写在 seam 之上，**不认识 node:http**。
- 为什么：桌面端换载体（`dsh-app://` / 帧管道）时复用全部上层——dsh 桌面端就是「换载体、复用同一份
  前端产物与路由」（`apps/desktop-host/src/index.ts:187` 解析同一份 `dist/index.html`）。
- seam 也让路由**可脱离 HTTP 单测**（直接构造 `Request` 断言 `Response`）。

### 5. SSE 事件流（`GET /events`，M1-1b）

UI 要能「会话边跑边看」，而会话真相是 JSONL append-only + 纯函数 fold ⇒ **断线重连 = 重放**，
不需要 WebSocket 多路复用。所以整条流就是一个「按 seq 游标读日志」的服务端游标：

```
GET /events?session=<会话文件名>&since=<seq>      （还有 Last-Event-ID: <seq>，浏览器自动带）
→ text/event-stream
   id: <seq>
   data: <事件 JSON 单行>
   （空行分隔）
```

- **`session` 必须是 `cwd/.daluo/sessions/` 下的 `.jsonl`**，**三道**判定，越界或非 `.jsonl` 一律 **400**
  （不静默回落——回落会让误配/探测看不出来）：
  ① `basename`（参数本来就不该含路径分隔符）；② `isWithinDir`（core 的同一份包含判定，防将来放宽成子路径）；
  ③ **`realpath` 解析后再判包含**。第 ③ 条是独立自审证伪出来的：`isWithinDir` 先做**字符串**包含判定就
  `return true`（realpath 分支走不到），于是会话目录里一个指向外部的 `x.jsonl` **软链**能读到目录外文件
  （实测复现，读到 `SECRET-EXTERNAL`）。`/events` 的 `session` 与 `/chat` 的 `logFile` 是仅有的两个由
  **用户输入**决定文件路径的参数，都必须走 `resolveSessionFile`（`/chat` 侧越界/非 `.jsonl` 同样 400）。
- **重放 + 跟随**：先按 `since`（缺省 0，即整个文件）重放，再**跟随追加**（轮询文件增长，缺省 250ms）。
  文件**还不存在**时也跟随等待（UI 常在会话创建前就订阅）——不报错、不退出，直到 `signal` 中止。
- **游标语义**：帧的 `id` 就是事件的 `seq`。浏览器断线后自动带 `Last-Event-ID` 回来 ⇒ 服务端从
  该 seq **之后**续发，**不重不漏**（seq 是日志的单调真值，不是服务端自造的序号）。
- **帧安全**：`data` 用 `JSON.stringify(event)` 单行（JSON 会把换行转义成 `\n`）⇒ 事件正文里的
  换行**不可能**截断 SSE 帧（这是注入面，必须有测试钉住）。
- **响应头**：`Cache-Control: no-cache`、`X-Accel-Buffering: no`；**`text/event-stream` 必须排除在
  任何压缩之外**（否则中间层会把事件缓冲住不出）。
- **心跳**：每 15s 发一行注释 `: ping`——本机场景主要为**探活**（对端没了就结束），不是为穿透代理。
- **背压（必须有，自审实测过反面）**：消费者不读时**不能**继续往队列里塞。两道：
  ① 流用 `highWaterMark: 1`，且 `followSession` 每发一帧前问 `canAccept()`（= `controller.desiredSize > 0`）——
  队列满就**停在当前行**、游标不前进、未处理的留在 `carry`（**不丢帧、不堆积**）；
  ② **单次读取 ≤256KiB**（每 tick 至多 16 块）——把内存与日志大小**解耦**。
  反面的实测量级（46MB 日志）：无背压 → 每连接 +95.7MB、三连接 +286MB；一次读完增量 → 6MB 日志就涨 6.4MB。
  现在同一场景 < 2MB（有回归用例钉住）。
- **取消必须真的停**：`response.body.cancel()`（seam 的唯一取消方式）与客户端断开（适配器把 node
  `'close'` 转成 `request.signal`）**合并到同一个内部 AbortController**——旧实现 `cancel()` 是空实现，
  自审实测：取消后轮询+心跳**永久留着**、进程挂住（8s 仍在跑）。
- **断连即清理**：客户端断开或 `body.cancel()` → 停止轮询、清心跳定时器、关流。**不泄漏 watcher/定时器**。
- **单调读**：只读**完整行**（读到半行先留在缓冲里等下一次）——写方 append 到一半时不能把半个 JSON
  当事件发出去。

**最低优先级**：WebSocket（SSE 够了）、服务端事件重放的分页窗口（`since` 就是游标；M1-4 再给「一次取 N 条」的
只读分页端点）、断线期间的事件缓存（重放即恢复，不需要缓存）。

### 6. 只读分页（`GET /page`，M1-4）

§5 的 SSE 解决「边跑边看」；**打开一个大会话**还需要「先拿最新一页、向上滚再拿更早的」——那是**传输窗口**问题，
不是流问题。dsh 侧 `page`（`session-controller/src/index.ts:388`）没有对应（`spec/web-desktop.md` M1-4）。

```
GET /page?session=<会话文件名>&limit=<n>[&from=<seq>]
→ { session, events: [...], firstSeq, lastSeq, total, prevFrom, nextFrom }
```

- **三种形态**：不带游标 → 返回**末尾 `limit` 条**（UI 打开会话的入口页，一次一跳）；
  `from=<seq>` → 前向半开窗口 `[from, from+limit)`；`before=<seq>` → **后向**半开窗口
  `[max(1, before−limit), before)`（排他终点——dsh 的 `beforeSeq` 同款语义；后向游标若改用
  「起点−limit 再钳 1」会与本页重叠：钳位破坏半开不变量，真跑测试抓到过）。
  `from` 与 `before` 同传 → 400（二义性 fail loud）。
- **链式游标（不重不漏的唯一保证）**：`nextFrom` = 本页实际末条 seq + 1（没有更多 → `null`）；
  `prevFrom` = **本页实际首条 seq**（即上一页的 `before` 值；首条就是 1 或空页 → `null`）。
  半开窗口 + seq 单调 ⇒ 任意翻页链（nextFrom 链或 prevFrom 链）拼接 = 整份日志，不重不漏。
- `total` = 日志末条 seq（空日志 0）——客户端要从窗口起点算（如 `max(1, total−limit+1)`）时用它。
- **参数门**：`limit` 缺省 100、上限 1000（有界）；`from`/`limit` 非正整数 → 400（不静默回落）。
  `session` 与 `/events` 同走 `resolveSessionFile` 三道门（越界 400）。
- **传输分页、内存全量读**：JSONL 没有行偏移索引，切窗前须整文件读入（与 `daluo ls` 的成本模型一致：
  本机单用户、分页请求集中在打开会话时）。行偏移索引（`.daluo/index`）留给将来，不预铺。
- 只读：不跟随、不订阅（跟随是 §5 的事）；与 `ls` 同款容忍末行 torn tail。
- **对照 dsh（2026-09-15 核对其本地 checkout `0d1f50007f` 的 `session-controller`）**：dsh 的 `page` 是
  **消息对齐**分页（`beforeSeq` 后向游标 + `maxMessages`，返回 records）、`throughSeq` 越过游标报 bad-request、
  同样依赖「密度前缀」假设（其注释原文：*Session and persistence validation guarantee a dense zero-based
  event prefix*——与 daluo 存储层的 seq 单调硬校验同源）。daluo 取舍：**事件半开窗口**而非消息对齐——
  daluo 的投影唯一来源是 `foldSession`（客户端 import 同一份纯函数），事件窗口更通用（工具卡片等直接消费事件）；
  `from` 越界返回**空页 + total**（客户端可算回窗口）而非报错——打开会话的入口页不该被竞态（会话正在被追加）打断。

### 7. 请求体上限：全局缺省 + **路由级覆盖**（R4）

> 来源：外部产品需求清单 `docs/daluo-base-requirements.md` 的 **R4**。用户口径（2026-09-19）：
> 「**要求去除硬编码，不采取兼容模式**」「可进行破坏性变更，但**需要文档记录**」。

清单原话：「我要什么：图片上传 5MB、归档 zip。**现在做不到**：全局硬编码
`MAX_BODY_BYTES = 1 MiB`（`server.ts:131`）。**建议形态**：路由级或全局可配。」

**实测（改前）**：常量在 `server.ts` 顶部，**四个消费者各查各的**——`/chat`（`server.ts:1070`）、
`/settings`（`:3213`）、`/plugin-ui`（`:3269`）、上传（`:1365`），外加 node:http 适配器在**读 body 之前**
再卡一刀（`:3791` → `:3823` 的 413）。四处 + 一处 = "同一个数写了五遍"。

**优先级（一条链，不做宽容匹配）**：

```
RouteDef.maxBodyBytes  >  DaluoServerOptions.maxBodyBytes  >  DEFAULT_MAX_BODY_BYTES（1 MiB，与改动前逐字相同）
```

- **配置错误在装配期炸**（与 `public + roles` 同款 fail loud）：不是**正整数**就抛——
  `0` / 负数 / 小数 / `NaN` / `Infinity` 都是"写了但不成立"的声明。路由级在**建表时**校验，全局在**装配时**校验。
- **默认值不变** ⇒ 不写配置的装配方行为**逐字不变**（这是本片唯一的"向后兼容"，且它是"本来就这样"，
  不是新增的兼容层）。

**为什么必须在适配器那一层也能配**：body 是在**派发（含路由匹配）之前**读进来的，所以适配器必须能
自己问出"这条 (方法, 路径) 的上限"——否则路由级配置形同虚设（请求在进到处理器之前就被 1 MiB 掐了）。
做法：`handle.maxBodyBytesFor(method, pathname)` 用**同一张路由表**（`endpointRoutes.match`）回答，
**不复制匹配逻辑**（复制必然漂移，且路由优先级规则会分叉）。

**为什么处理器里还要查一遍**：适配器那一刀只管 Node HTTP 这条载体，而 `createDaluoFetch` 是
**载体无关 seam**（判据与别的载体直接调它）。所以处理器侧那道要用**同一个解析出来的上限**
（`RouteCtx.maxBodyBytes`），而不是各自引用常量——否则两条路会给出两个答案（"同一条请求在
seam 上过得去、在 HTTP 上被掐"是最难查的一类不一致）。

**为什么不做"全局调大"**：`spec/attachments.md` 决策 1 的原话是「给上传开一个更大的口子等于在传输硬化上开洞」。
所以放大必须**逐条路由显式声明**：产品在自己的 `/records/:id/upload` 上写 `maxBodyBytes: 5 * 1024 * 1024`，
基座那 60+ 条路由**不受影响**。全局 `DaluoServerOptions.maxBodyBytes` 是给"整个部署都该更宽/更严"用的
（如内网归档服务），不是给单条上传用的。

**为什么不做"流式上传/分片"**：那要改的是"body 怎么进内存"（`readCappedBytes` 把整个 body 收进 Buffer），
是另一个量级的事（背压、临时文件、超时）。本片只把**上限**从硬编码变成声明——
把两件事混在一起做，等于两件都没做透。留给将来（真要传 GB 级归档时再开）。

破坏性变更（逐条）：`MAX_BODY_BYTES` 改名 `DEFAULT_MAX_BODY_BYTES` 且语义降级为"最后兜底"；
`RouteCtx` 增 `maxBodyBytes`（既有处理器不读它，零改动）；`RouteDef` 增 `maxBodyBytes?`（可选）；
`DaluoFetchHandle` 增 `maxBodyBytesFor`。

**判据与验证**（`packages/server/test/body-limit.test.ts`，7 条，全部实红过）：

- **纯函数 3 条**：优先级三级（`DEFAULT_MAX_BODY_BYTES` 就是 1 MiB，与改动前同值）；
  非法值五连（0 / 负数 / 1.5 / `NaN` / `Infinity`）在路由级与全局级都抛；
  路由级坏值在**建表时**抛（`createRouteTable`，不等第一个请求）。
- **真 HTTP / seam 4 条**：①全局调小到 2 KiB ⇒ `/chat` 在**适配器那层**就 413，没超的正常跑；
  ②**路由级覆盖**——注入 `POST /records/:id/upload` 声明 4 MiB ⇒ **2 MiB 的 body 真的到得了处理器**
  （断言收到的字节数 = 2 MiB，不是被截断的）+ `ctx.maxBodyBytes` 就是 4 MiB，而同一进程里没声明的
  `/chat` 仍在 1 MiB 被掐；③**同一份上限**——seam 直调（不过适配器）也按全局那个数拦，且
  `handle.maxBodyBytesFor('POST','/chat')` 报的就是这个数；④全局坏值**装配期**炸。
- **变异 9 处，全部真红**（`.scratch/r4/mutate-r4.mjs`；还原后逐字节一致、基线退出码 0；
  脚本还检"红得不对"——收集期崩不算真红）：优先级颠倒 / 非法值不炸 / 建表不校验 /
  适配器仍用兜底常量 / `maxBodyBytesFor` 不查表 / 处理器各写常量 / `RouteCtx` 不带上限 /
  适配器取 pathname 带 query / 全局坏值不在装配期炸。

**变异暴露的两处判据缺口（都是真缺口，不是无效变异——已补判据，不是记一句了事）**：

1. **⑧ 适配器取 `req.url` 原文（带 query）**：第一版判据的上传请求没带 query，于是"匹配不上、退回兜底值"
   这条真缺陷**测不出来**。补法：判据改成 `POST /records/42/upload?name=z.bin`（带 query 仍要命中级上限）。
2. **⑨ 全局坏值不在装配期炸**：第一版只测了纯函数 `resolveMaxBodyBytes(undefined, 坏值)`，
   没测**装配路径**上那一行。补法：加一条"起 seam 时给 `maxBodyBytes: 0` ⇒ 抛"。
  「dsh 是参考不是基座」（`CLAUDE.md:3`），不追求 wire 形态一致。
- **判据**：大会话（数千事件）任意 `limit` 下两条翻页链拼接 = 全量事件（不重不漏）；
  缺省形态 = 末尾 `limit` 条；分页取全量后 `foldSession` 的 messages 与 `EventLog.restore` 态**逐字一致**
  （「流式内容与 fold 一致」的精确化——页与 SSE 发的是同一份事件真值）。

### 8. 对外模式（远程托管：声明公开源 + 反代主机后缀）——2026-09-20

> 来源：用户 2026-09-20 要「云端托管 Web UI」。此前 §1 与文末 Out of Scope 明确写着
> 「对外暴露不在产品范围（host 被钉死在 loopback）」——本节是**第一次**把那条边界改成**可声明**的，
> 所以先把闸在哪、为什么这么开写清。
>
> **本节的三条判据不是推出来的，是量出来的**：先在目标平台上发了一个只回显请求头的探针应用，
> 读到的真实事实是——① 分享链接是 `https://<domainPrefix>.app.workbuddy.host`（**部署前就可声明**）；
> ② 容器看到的 `Host` 却**不是**它，而是平台内部端点
> `<端口>-<sandboxId>.e2b.<region>.sandbox.cloudstudio.club`（**反代不重写 Host**）；
> ③ 浏览器发的 `Origin` **原样透传**（`https://<domainPrefix>.app.workbuddy.host`）。
> ②和③合起来决定了唯一成立的判据形状：「Origin 用**精确源**比、Host 用**声明后缀**兜」——
> 只按①写会让**每个请求都 403**（Host 永远不等于公开域名），只按③写会让**直连容器端点**也放行。

**问题**（两处都实测过，不是推测）：云平台要求绑 `0.0.0.0` 并监听 `PORT`，而
`resolveServeHost` 对任何非 loopback 值**直接抛**（§1 的实现）；上线后浏览器发的是
`https://<公开域名>`，而 §2 的围栏两条判据按 loopback 写死（Host 必须 loopback、
Origin 比 `http:` + 端口 80）⇒ **所有请求 403**。两处都不是「改个常量」：
§1/§2 存在的唯一理由就是「agent 能执行命令与写文件，开给网络 = 把 RCE 交给网络」，
闸一松就是那个后果。

**决策：对外模式 = 一次显式声明，而不是把 loopback 判定放宽。**

两个旋钮对应**两件各自独立的事实**（都不由另一个推得出来，所以不能合成一个）：

| 变量 | 含义 | 判据作用 |
|---|---|---|
| `DALUO_SERVE_PUBLIC_ORIGIN` | **浏览器眼里**的源（`https://daluo.app.workbuddy.host`）；**逗号分隔可写多个**（2026-12-02，`spec/web-transport-public-deploy.md`） | ① 对外模式的**唯一开关**；② `Origin` 头必须**严格等于**其中之一（第一项是主源：启动行链接与报错文案用主源） |
| `DALUO_SERVE_TRUST_HOST_SUFFIX` | 反代转发时 `Host` 落在哪个后缀下（`.sandbox.cloudstudio.club`） | Host 允许集额外放行该后缀（**可选**：反代保留 Host 的部署不需要它） |
| `DALUO_SERVE_TRUSTED_ORIGINS` | **受信的浏览器源**（`https://qtp.example.com`，逗号分隔的精确源；`spec/web-transport-api-plane.md`） | `Origin` 在列表里 ⇒ API 面：只认 Bearer、cookie 不算、响应带 CORS 头（**可选**：不给 = 没有 API 面） |

- **不删 Host 判据**：删了 rebinding 立刻重新成立。换成一个**声明的允许集**
  （loopback + 声明的公开主机 + 声明的后缀），判据形状不变（白名单 → 白名单），§2 的三条理由一条没少。
- **未声明 `PUBLIC_ORIGIN` ⇒ 行为与今天逐字相同**：`DALUO_SERVE_HOST` 取非 loopback 仍然 fail loud
  （原文案保留，只补一句「对外绑定须同时声明公开源」）。
- **对外模式下 Origin 必须严格等于声明的公开源，且不给 loopback 例外**：
  跨源请求本来就不带 `SameSite=Strict` 的 cookie，放行它只多一个洞、不解决任何真问题。
  这条同时是对 `X-Forwarded-Proto` 的处置——**不读它**，只认自己声明的那个源；
  中间层把源改坏了就 **403（fail loud）**，而不是静默放行（「把门控当默认」那类失真的反面）。
- **三个值一律 fail loud**（不静默回落）：源带路径/查询/片段（多值里**逐项**校验并点名那个值）、非 http(s)、后缀形态非法
  （`.example.com` 之外的一切写法）、**只声明后缀不声明源**（半个对外模式）——四种都在启动时抛。
  **第五种（2026-12-02，issue #1）**：声明了公开源却**没给 token**（见下面 token 那条）。
- **token 改由 env 注入**（`DALUO_SERVE_TOKEN`）：§3 的「打印在本机启动行、只有本机用户看得到」
  在云端**不成立**（没有那个终端）。设了就必须够长（**≥ 32 字符**，否则 fail loud）——
  它是唯一的口令，弱口令等于没有闸。
  **不设也 fail loud**（2026-12-02，下游审查 issue #1，`postmortem/0017-repro-issue1-before.txt`）：
  此前只防住了「过短」，没防住「压根没设」——服务改用进程内随机生成的那枚，而它只打印在本机启动行。
  表现是容器正常启动、`/health` 200、业务调用一律 401，可用凭据只存在于 stdout 一行（重启即换），
  启动行还自称「token 来自 DALUO_SERVE_TOKEN」。现在 `resolveServeToken(raw, trust)` 在 trust 非空而
  token 为空时抛，与 `resolveServeHost` 的「非 loopback 必须先声明公开源」同级——**两个旋钮是一对，
  半套声明在启动时抛**。校验留在命令层（`runServeCommand`），seam 不拦：嵌入方起了对外模式的服务却自己从
  句柄取 `launchToken` 再按产品方式交给用户，是正当用法。
- **存活探针豁免 Host 允许集**（2026-12-02，issue #2）：见 §2 的唯一例外——kubelet 直连 Pod IP 的 `Host`
  不带域，后缀白名单铺不到；`{ok:true}` 无物可失。只豁免判据一、只在对外模式成立、只给 `/health` 一条路由。
- **启动行多一行「工作区根：<路径>（<来源>）」**（2026-12-02，issue #8，`postmortem/0017-repro-issue8-10-before.txt`）：
  不传 `--cwd` 时根可能是「设置里上次的项目」而不是进程 cwd（`spec/settings.md` 决策 3 修订），此前**没有任何输出
  说明这点**——容器里配置目录一持久化/共享，重启后会话目录、`.daluo/sessions`、技能根、只读白名单全跟着漂
  （下游探针实测：cwd 传的是 `/tmp/…/ws`，agent 实际跑在另一个项目里，启动行零字提及）。现在句柄如实报
  `workspaceRoot()` / `workspaceRootSource()`，`runServeCommand` 把它印在启动行末尾（**启动行不许说谎**）。
  **不做 fail loud**：静默继承是本机桌面/网页的既有功能（用户在界面里选了项目、重启还给他是惊喜不是惊吓），
  要钉死就传 `--cwd`。同一次审查还抓到 provider 设置页的项目根走的是另一条链（`opts.cwd ?? process.cwd()`，
  跳过「记住的工作区」，issue #10）——已与其余全部路由统一到 `activeRoot`，同一个旋钮不许两个入口两套待遇。
- **`PORT` 是云平台约定**：`parseServePort` 的取值链变成
  `位置参数 > DALUO_PORT > PORT > 3000`（此前只认 `DALUO_PORT`；不认 `PORT` 就在只注入 `PORT`
  的平台上起不来）。
- **载体配置与档位走同一条取值链**：端口/host/公开源/后缀/token 一律从
  `.env < process.env < 用户配置 < 显式` 那份 merged 读（此前 `DALUO_SERVE_HOST`/`DALUO_PORT`
  只认 `process.env` 那一份）。**但 `.env` 在托管平台上其实用不上**——实测：平台上传时排除点文件
  （`.env` 不在，`.env.example` 在）。所以那些值实际由**启动包装脚本**在 `import` 产物之前写进
  `process.env`。这是部署形态的事实，写在这里免得下次再从「为什么读不到」开始查。
- **技能根也在这条链上**（2026-11-12）：`DALUO_SKILL_ROOTS` 由 `runServeCommand` 从同一份 merged
  解析后转成 `ServerOptions.skillRoots`（服务包本身不读 env，见 `spec/skill.md` §5）。改前 serve
  一个技能都不传 ⇒ 同一个环境变量 `run`/`chat`/`tui` 生效、`serve` 静默无效（与 `DALUO_PLAN_MODE`
  漏传同形；判据看模型请求体里有没有 `skill` 工具，`packages/cli/test/serve.test.ts`）。
- **配置面 env 同样走这条链**（2026-11-12，同形状第三次）：`DaluoServerOptions.env`（缺省
  `process.env`），`daluo web` 交 merged。此前 `@daluo/server` 在装配期硬读 `process.env`
  （`DALUO_MCP_SERVERS` / `DALUO_PLUGINS_FILE` / `DALUO_LSP_SERVERS` / `DALUO_SEARCH_INDEX`、
  CUA）与每轮 `RunInput`（`DALUO_GOAL` / `DALUO_INVARIANTS` / 项目规范 / `DALUO_AUTO_RECALL`）
  ⇒ 只落在 `.env` 或用户配置里的值在 HTTP 面**静默无效**。现在读点统一写成 `opts.env ?? process.env`
  （`tool-assembly.ts` / `chat-routes.ts` 各一处常量，`server.ts` 组装 `providerRoutes` 时一处），
  判据两层：工具名与坏值报错的行为面 + 「server 包内不许再直读 `process.env`」的**整包守卫**
  （扫 `packages/server/src` 全部 `.ts`，规则是「零直读，除非登记在豁免表里并写明理由」，另查
  「僵尸豁免」——登记了却一处都没命中 ⇒ 代码已变，留着就是给下一次漏传开门）。
  **第五处（同日复核补）**：`provider-routes.ts` 的 `envOverride` 也在扫面外过——页面把它渲染成
  「环境变量覆盖：无/xxx」（`SettingsPage.tsx` 两处消费）。serve 下凭证来自 `.env`，
  `process.env.DALUO_LLM_API_KEY` 是空的 ⇒ 页面说「无覆盖」，用户据此去改 UI，下一轮读的还是
  `.env` 那份（改了不生效，而页面刚说可以改）。现在它也读 `deps.env`。
  **豁免只有两条**：`userConfigDir(process.env)`（用户级配置目录由**进程**决定，XDG/HOME，不是产品
  旋钮，也不该被项目 `.env` 里的 `HOME` 改写）与 `scrubbedEnv(parent = process.env)`（子进程脱敏的
  父环境本来就该是进程那份）。`provider-routes` 那条不在这两类里，所以它必须被闸抓出来。
  **收口口径**：进程 env 只允许出现在两类地方——「由进程决定、本来不是配置」的输入（配置目录），
  与「本来就要进程那份」的透传起点（脱敏父环境）；其余一律走宿主那条。
- **传给子进程的变量必须进进程 env，不是 `.env`**（部署约定，同一次复核）：`bash` / 后台命令 /
  MCP server 的子进程环境来自 `scrubbedParentEnv()`（父环境 = `process.env`，摘掉
  `*KEY*|*SECRET*|*TOKEN*|*PASSWORD*` 四类）。于是 ①`.env` 里的变量到不了子进程（这是脱敏的
  设计，不是缺陷）；②像 `FIX_ACCESS_TOKEN` 这种命中 `*TOKEN*` 但业务确实要的，得在**进程 env**
  里同时给 `DALUO_BASH_ENV_PASSTHROUGH=FIX_ACCESS_TOKEN`（或走授权面），否则被摘掉。
  在托管平台上这正好等于既有的部署事实：值由启动包装脚本在 `import` 之前写进 `process.env`。
- **配置面归属边界：有些东西压根不该在 serve 有落点**（2026-11-12，**与上面两条成对读**）：上面
  两条是同一个方向——**能生效的都要生效**（`DALUO_SKILL_ROOTS`、配置面 env 那一族）。这一条是反方向
  的：**不属于「通用服务参数」的东西，不给它落点**。只写前一条、不写这一条，后者一定会被当成前一条
  的遗漏去补——`DALUO_SKILL_ROOTS` 那次补得对（它确实是部署参数），`subagentRoles` 若照同样的手法
  补，serve 就开始变成产品启动器。所以「到此为止」必须能枚举出「此」是什么：serve 的配置面是
  **闭合的三段**：

  | 来源 | 项 |
  |---|---|
  | env（merged） | `DALUO_PROFILE` / `DALUO_PLAN_MODE` / `DALUO_SKILL_ROOTS` / `DALUO_PORT` / `DALUO_SERVE_HOST` / `DALUO_SERVE_PUBLIC_ORIGIN` / `DALUO_SERVE_TOKEN` / `DALUO_SERVE_TRUST_HOST_SUFFIX` / `DALUO_SERVE_TRUSTED_ORIGINS`（CLI 侧就地解析，再经 `opts` 交给服务端） |
  | 服务端经 `opts.env` 读 | `DALUO_MCP_SERVERS` / `DALUO_PLUGINS(_FILE)` / `DALUO_LSP_SERVERS` / `DALUO_SEARCH_INDEX` / `DALUO_AUTO_RECALL` / `DALUO_GOAL` / `DALUO_INVARIANTS` / 压缩预算那几项（只列族，全表以 `scripts/config-registry.ts` 为准） |
  | 只能代码传（**不做落点**） | `skills`（整条接管）/ `verifier` / `subagentRoles` |

  **判据是「部署形态的参数」还是「产品的定义」**：第三行三个都是后者——`subagentRoles` 的 5 个
  gatherer 各自带 persona / tools / model，配套还有三百多行写死的 gatherer 指令（迁移来源那个产品里
  是 `agent_builder.py` 的 `_build_gatherer_agents()` 与 `PIPELINE_SOURCE_GATHERER_INSTRUCTION`），
  那是**代码里的产品定义**，不是用户旋钮。给它们加 env 落点，配置面就**按产品数线性膨胀**，而 serve
  的定位是「一个部署形态、一份通用参数」。产品宿主想要这些参数，正确路径是自己
  `startServeServer` / `createDaluoServer({ subagentRoles, ... })`，而不是让 serve 长出第 N 个旋钮。
  **闸已经现成，不用新增代码**：`scripts/check-config.ts` 的 `unregistered-knob` 规则是「源码读了
  `DALUO_*` 就必须登记在 `scripts/config-registry.ts`，否则 check 红」。所以谁给第三行加 env 读点，
  第一步就会被挡去登记——这一条的作用是让他在**登记那一刻**知道该拒绝它，不是造一个新的红点。
- **接入面同样闭合：三类宿主、两条路**（2026-11-12，紧接上一条）：上一段管「参数能不能落进来」，
  这一段管「谁在什么位置进来」——

  | 宿主形态 | 走哪条 | 能拿到什么 |
  |---|---|---|
  | JS/TS 同进程（产品宿主、桌面端） | `startServeServer` / `createDaluoServer` / `createDaluoFetch` | 全部 `DaluoServerOptions`，含 `skills` / `verifier` / `subagentRoles` 三个只能代码传的接缝 |
  | 跨语言 / 跨进程（Python、Go…） | `POST /chat` + `GET /live?session=`（实时）/ `GET /events?session=&since=`（跟读） | 只有**部署参数**那一半；另加 `llmHeaders`（按请求给网关的归因头，见 `spec/llm-transport.md` 演进4）。两条 SSE 都是 `auth: 'any'`，带 `Authorization: Bearer` 就能用，不必模拟 cookie |
  | 帧协议（分帧双向字节流） | `@daluo/protocol` | **今天没有第三条路**：实现完整、契约冻结，但生产零接入点、不进发布物（`spec/framed-transport.md` 的「今天的接入状态」） |

  跨语言这条路**已经够用**——HTTP + `text/event-stream` 是任何运行时都有的两件东西，不需要客户端库。
  凡「跨语言宿主缺 X」的问题，先确认 X 是不是本就在上表第三行（产品定义）里：是，那答案就是
  「换 JS 宿主或让它留在产品那边」，不是给 HTTP 面加参数。
- **工具的 OS 沙箱不动**：`enableBashSandbox` 缺省 true（`plugin/builtins.ts:89`），
  且**与档位无关**地注入（`policy.ts:303`）。Linux 后端是 bwrap（白名单挂载 + `--unshare-net`，
  完备度 `full`）；**探针不通过就没有后端**（`sandbox.ts` 头部），此时 `sandboxLaunch` 回落裸跑、
  由 policy 把「这是裸跑」写进决策文案。**云端容器里后端是否可用是待实测项，不写成已成立。**

**残余风险（如实记，都不是"以后再说"能带过的）**：

- **这版只有一个操作员**：token 就是身份（`LOCAL_PRINCIPAL`），没有账号体系、没有配额/限流、
  没有按用户的用量上限。**token 外流 = RCE 外流**——`/auth` 换来的 cookie 有效期 12h（`DEFAULT_SESSION_TTL_MS`）。
- **单 `LlmClient`**（`server.ts:173`）：凭证只能是部署方那一把，访客自带 key（BYOK）不是这一版的范围。
- **模型凭证落在部署目录的启动脚本里**（`.env` 上传不了，见上）：那个脚本在 `cwd` 内，
  而 `read` 工具的作用域正是 `cwd`（`policy.ts:17`）⇒ **能进页面的人可以让模型把 key 读出来**。
  当前威胁模型下这不构成额外暴露（能进页面的人＝操作员本人），但它是一条**必须写下来的边界**：
  一旦将来开多人访问，第一件要做的事就是把凭证移出 `cwd`。
- **TLS 不在本层**：由平台的反代终止；本进程仍是明文 HTTP（cookie 依旧**故意不加 `Secure`**，§3）。
- **会话与工作区落在容器内**：容器重建即丢（不是崩溃恢复问题——JSONL 仍是唯一真相，只是那份日志没了）。
- **沙箱 node 版本可能低于本仓 `engines`**（实测平台是 `v22.13.1`，本仓要求 `≥22.18`）：
  分发物是 bundle 后的 `.js`，不依赖原生 TS 执行，故可用；但**这条依赖"产物不碰 22.14+ 的新 API"**，
  不是一条被闸门钉住的保证。

**对外形态的已知边界**（2026-12-02 下游审查 #3–#7、#9，`postmortem/0017`）。这几条**不是 bug**，是「单操作员、
同源、单进程」这个形态的墙——如实记在这里，免得下一个人把它当悬案从零查起。**除下表逐行标注「同日已处理」的以外没有修**：每一条都要先在本节
立决策（改判据形状 / 加端点 / 改根的维度），不属于「补一个 fail loud」那一类。
同日补充：第 3 行已由 API 面处理、第 4 行已改为多值、第 7 行已补 `/ready`、第 9 行已加禁切根闸（各自立了决策）；**第 5、6 行仍未修**（`/chat` 无并发闸、`maxDurationMs` 的命名已改但仍是回合边界判据）。

| # | 边界 | 证据（本仓符号） | 对下游意味着什么 |
|---|---|---|---|
| 3 | **不支持跨源**（2026-09-20 立对外模式时的边界）→ **同日由 API 面处理**（`spec/web-transport-api-plane.md`）：受信浏览器源（`DALUO_SERVE_TRUSTED_ORIGINS`，精确声明）只认 Bearer 直连；`cross-site` 仍拒、cookie 不跨源 | `trust.ts` 的 `evaluateTrust`（判据二/三 + `plane: 'api'`） | 同站子域的前端可以直连了；**跨注册域**的前端仍进不来（`Sec-Fetch-Site: cross-site`，用户 2026-12-02 明确保留）——那种部署走后端转发，或先回到「cross-site 是否对声明的源让路」这个决策 |
| 4 | **公开源是单值**（2026-09-20 立对外模式时的边界）→ **同日改为逗号分隔多值**（`spec/web-transport-public-deploy.md`）：Origin 集合与 Host 集合各自显式声明（不照搬 dsh 的「Origin ≡ Host」——反代会改写 Host）；不做通配/后缀 | `trust.ts` 的 `PublicTrustPolicy.origins` / `hosts` | N 个域名写进同一份配置；主源仍是启动行链接的那个 |
| 5 | **会话级并发无闸**：只限子代理并发，`POST /chat` 入口没有并发上限、没有信号量 | `packages/core/src/agent/async-agent.ts` 的 `DEFAULT_MAX_CONCURRENT_SUBAGENTS` | 多任务控制面直接打 `/chat`，要自己在宿主侧限流 |
| 6 | **`maxDurationMs` 是回合边界判据，不是闹钟**：只在发下一轮请求之前检查，实测超限约 +14.5%，工具密集任务要留 20–30% 余量；故意不中途打断（避免改了一半的文件不一致） | `packages/core/src/agent/budget.ts`（`budgetExceeded` 的调用时机） | 按字面设成硬超时会出现「软停还没到就被外杀」 |
| 7 | **`/health` 只表达存活**（2026-09-20 立对外模式时的边界）→ **同日补了就绪探针** `GET /ready`（`spec/web-readiness.md`）：查工作区/会话目录/配置目录/凭据四件本地事实，不打模型 | `auth-routes.ts`（`/health`）、`readiness.ts`（`/ready`） | 编排侧：liveness 打 `/health`、readiness 打 `/ready`；「模型通不通」用 `POST /provider/test`（要认证、真打一次） |
| 9 | **活动根是进程级的**（形态边界本身未变）→ **同日加了闸**（`spec/web-transport-public-deploy.md` 二）：对外模式下 `POST /workspace` / `POST /workspace/select` 默认 403，`DALUO_SERVE_ALLOW_WORKSPACE_SWITCH=1` 显式开闸；本机形态照常 | `workspace-routes.ts` 的 `切根许可`（`server.ts` 的 `switchRoot` 仍是进程级） | 一个进程里同时跑 A、B 两个工单，任一方切工作区后，另一方的后续轮次就换到新根（白名单/检索索引/结构图按新根重建），同一会话前后半段跨了两个根。「宿主保证永不调」现在由闸兜底：对外模式下任何调用方（含拿到 Bearer 的）都切不了，除非部署方显式开闸；按会话的根仍需另立项 |

## Testing Decisions

- **分页**（`packages/server/test/page.test.ts`，真 http + 真 cookie，spec §6）：大会话两条翻页链
  （nextFrom 链 / prevFrom 链）拼接 = 全量事件不重不漏；缺省形态 = 末尾 `limit` 条；
  翻页取全量后 `foldSession` 与 `EventLog.restore` 的 messages 逐字一致；
  `from`/`limit` 非法、`session` 越界 → 400；空会话/`from` 越界 → 空页 + `total` 可算。
- **纯逻辑单测**（`packages/server/test/trust.test.ts`）：`resolveServeHost` 的合法/非法值（非法 fail loud）；
  `evaluateTrust` 的四条判据各配**阴性样本**（伪造 Host / 跨站 Origin / `cross-site` / 缺 Host）；
  cookie 签名-验签往返 + 篡改/过期/换 token 三条**必须失败**；常量时间比较（长度不同也返回 false 而非抛）。
- **集成**（`packages/server/test/server.test.ts`，真 http ephemeral 端口）：
  未带 cookie → 401；`/auth` 错 token → 401、对 token → Set-Cookie 且随后可调 `/chat`；
  伪造 Host / 跨站 Origin → 403；`/health` 无 cookie 可达但伪造 Host 仍 403（**本机模式**；对外模式的豁免见下面 2026-12-02 那条）；
  **原有 6 用例改为走真实授权流程**（不引入「测试关掉认证」的后门开关）。
- **seam 单测**：直接 `createDaluoFetch(...).fetch(new Request(...))` 跑 health/404/围栏，不经 node:http。
- **变异记录**（规则必红，含退出码）：分别去掉 Host 校验 / cookie 验签 / 适配器的字节口径等 → 对应用例转红
  （`exit=1`，各条的命令与例数：Host 校验 2 例、cookie 验签 6 例（`trust.test.ts`+`server.test.ts`）、
  适配器补 Host 1 例、体积按字符 1 例；还原后 `exit=0`）。
- **SSE 的判据**（M1-1b）：重放能拿到 `since` 之后的全部帧；追加一条事件 → 跟随在 ~1s 内发出新帧且 `id` = 该事件 seq；
  `?session=../../etc/passwd` → **400**（不泄漏「文件是否存在」）；无 cookie → 401；客户端 abort → 服务端停止轮询；
  帧内换行不会截断（用含换行的 message 事件钉住）；**软链指向目录外 → 400**；
  **`body.cancel()` 后定时器回到基线**（用 `process.getActiveResourcesInfo()`）；**消费者不读时内存有界**
  （6MB 日志 < 2MB 增长）。
- **SSE 变异记录**（十条全红，每处**断言命中恰好 1 次** + 还原后核 md5 + 前后各跑一次基线）：
  路径门 `basename`、**`since` 边界**（`<=` 改 `<`）、**单次读上限被尊重**、软链 realpath、seam 取消化空、
  **排空不依赖新字节**、**逐块 `toString('utf8')`**、**接受门每帧都问**、**背压走唤醒而非轮询**、
  **合法 JSON 非对象不炸流**、**轮换（dev:ino）检测**、**原地截断（size < offset）检测**、**格式头不被当坏行**。
  工具：**断言式**变异（命中必须恰好 1 次 + 还原核 md5 + 前后基线）——此前用 shell 内联串做过三次
  「变异没生效 → 全绿 → 假记录」，现固化为脚本（`/tmp/mut-sse.py` 的形状）。
- **三处必须记的测试教训**：① 我原来的 SSE 用例只断言 `.toContain('id: N')`（有帧即可），
  因此**没抓住**「只发 1 帧」「边界字符损坏」这两条真回归——流式产物要查**帧数与逐字内容**；
  ② 我用例写错过一次（按「被问几次」限流，而外层循环也会问），**被变异工具的收尾基线行抓到**
  （`收尾基线 exit = 1`）——所以那行不是装饰；
  ③ **「测过」不等于「钉住」**：`since` 的差一（`<=` ↔ `<`）与「单次读上限被尊重」这两处，
  在 2026-09-15 第五轮自审的变异里**都没红**——前者是因为断言只查了「更早的 1 不发」而没查
  「恰好等于 since 的那帧不发」，后者是因为**根本没有用例碰过 `readChunk` 的 `max`**。
  两条缺口已补（边界断言 + `readChunk` 导出后的单测），补完 10/10 全红。
  **教训**：变异记录的价值不在「都红了」，而在**先红后绿**——没红的那几条才是有信息量的那几条。
- **独立自审（2026-09-15）**：subagent 证伪了本 spec 的主张②，三条真缺陷已修并各留一条**回归用例**
  （打在真实 HTTP 路径上，不是 seam 直调）：①HTTP/1.0 无 Host → 现在 403（原 200）；②Origin 严格同源
  （原只比端口）；③体积按字节 + 超限 413（原按字符 + 掐连接）。自审同时确认成立：cookie 不可伪造/会过期
  （含 `1e999`/`Infinity`/`NaN` 边界）、launch token 不落盘不回显、只绑 loopback、seam 成立。
- **SSE 的第二/五轮自审（同一 reviewer 序列）**：第二轮判 fail 且**确认 ④⑤ 已修好**（给了独立反例：
  30k 事件 32ms 全连续无重复；2/3/4 字节字符精确跨 256KiB 边界逐字一致、无 U+FFFD），fail 在我这次重写
  **新引入的三个缺陷**上——以下三条均已修 + 各留真实路径的回归样本：
  1. **High：`/events` 重放被限速到 ~8 帧/秒**。根因是我把「队列满」与「没新字节」都按 `pollMs` 睡整觉，
     而队列腾空**没有唤醒源**（1000 事件 125 秒；`canAccept` 恒 true 时 2ms）。
     修法：**三种「停」的原因分开**——队列满 → 等载体的唤醒（ReadableStream `pull()`）；
     有进展 → 只 `sleep(0)` 让出事件循环；真没新字节 → 才按 `pollMs` 轮询。
  2. **Medium：一行合法 JSON `null` 静默杀死整条流**（`JSON.parse` 后直接取 `.seq` 抛 `TypeError`，
     经端点被 `.catch(()=>undefined)` 吞成**干净的 EOF**，之后的事件全丢且客户端无从察觉）。
     修法：显式判「非对象 / `null`」→ 按坏行跳过；**且跳过不再静默**（发一条 SSE 注释帧）。
     顺带抓到：首行**格式头**（`{"$daluoFormat":N}`）也属于「合法 JSON 无 seq」，初版把它当坏行发注释，
     于是每条流都以一条噪音开头——现在格式头显式静默跳过。
  3. **Low：跟随中被截断/轮换会永久停摆或静默跳帧**。修法：读之前比 `dev:ino` 与文件大小，
     发现被截断/轮换就**重置游标从 0 重放**并发一条注释帧说明（客户端按 seq 去重，重复收比静默丢好）。
  **自审同时证伪掉的反例（站不住）**：慢消费者/完全不读时丢帧（1000 帧全连续无重复）、内存无界
  （20.5MB 日志 → 增长 286KB）、断连泄漏（abort 后定时器回基线）、路径门（6 种编码形态全 400）、
  帧注入、心跳与数据帧交错、`since` 指向末尾之后、并发读同一文件。
- 真跑验收（bin）：`daluo web` 起真服务（旧名 `serve` 等价），启动行打印的 URL 带 token → 浏览器可换 cookie（人工一次）。
- **背压等待必须可被 abort 解开**（2026-09-15 第五轮自审的第二个真缺陷）：队列满时生产者停在 `demand`
  的等待里，而那个等待原先只由 `pull()` 唤醒——**断连时没人解开它**，于是心跳定时器、连接、fiber 一起泄漏。
  修法：等待本身挂 `abort` 监听（不依赖 `cancel()` 与 `demand()` 的调用顺序）。
  **判据放在子进程里**（`test/sse-parked-abort.test.ts` + `test/fixtures/parked-abort-probe.mjs`）：
  在 vitest worker 内数定时器区分不出这条路径（复验者用新旧代码对照证过），而独立进程里
  「泄漏 ⇒ 事件循环不空 ⇒ 进程自己退不出去」是干净的判据（变异还原成旧形状 ⇒ 8 秒不退出、`AFTER_CANCEL_TIMERS 1`）。
- **已知边界（如实记）**：同 inode 把文件**整份覆盖**成比旧 `offset` **更大**的内容 ⇒ 检测不到
  （既不换 inode 也不变短），会从旧偏移的字节中间续读、静默丢前半段。写入侧从不这样做
  （`packages/core/src/session/storage/jsonl.ts` 用 `a+` 追加，且 `dev/ino/size` 不符即 fail-loud），
  且「append 变长」与「覆盖变长」在字节面上不可区分（不做内容哈希）。故归为边界，不修。
- **响应头必须立刻 flush**（`res.flushHeaders()`，2026-09-15 由集成用例的 15s 耗时反查出来）：
  Node 默认要等**第一次 write** 才发 head，而 SSE 在「会话还没有任何事件」时会等到第一帧
  （最长一个心跳 15s）——客户端（浏览器 `EventSource` / `fetch`）在那之前连 200 都看不到，`onopen` 白等 15 秒。
  这是**产品级延迟**，不只是测试慢：订阅一个空会话的页面会「像卡住了」。
  修完后 `server.test.ts` 18.6s → 2.7s（那 15s 就是等 head）。
- **对外形态审查修复**（2026-12-02，`postmortem/0017`；判据七处，先红后绿）：
  `trust.test.ts`（`liveness` 豁免的三条边界：只在对外模式 / 只豁免判据一 / 本机模式不认）；
  `routes.test.ts`（`fence` **恰好一条**且只许挂在 `public` 上——多一条就是多一条「任意 Host 可达」）；
  `trust-public.test.ts`（kubelet 形态的 seam 探针 + **裸 socket 真 HTTP**（`Host: <podIP>:<port>` ⇒
  `HTTP/1.1 200`）、同 Host 打 `/auth` / `/sessions` 仍 403、本机模式不变；围栏的阴性样本从此打 `/auth`，
  不再拿豁免了 Host 判据的 `/health` 当靶子）；`provider-models.test.ts`（`projectDotenv` 与活动根同源，
  两个方向都钉）；`workspace-root-source.test.ts`（四种来源各一条）；`serve.test.ts`（缺 token fail loud、
  启动行「工作区根」、两处源码级接线）；`serve-public-e2e.test.ts`（**真起进程**：缺 token 起不来且 stderr
  点名两个旋钮、给了 token 起得来、不传 `--cwd` 时启动行说出根落在记着的那个工作区）。
  **先红后绿**：修前 18 红 / 90 绿（`postmortem/logs/0017-red.txt`），修后 108 绿（`0017-green.txt`）。
  **变异记录 9 处全红**（`0017-mutations.txt`，各 `exit=1`；还原后 md5 一致、`exit=0`）：去掉「只在对外模式
  成立」/ 派发不转交豁免 / 去掉建表校验 / 命令层不把 trust 交给 `resolveServeToken` / 项目根改回
  `process.cwd()` / 豁免扩到所有路由 / 启动行不接工作根 / 切根不记 `switched` / 来源一律报 `process`。
  **一次空红的教训**：建表校验那条第一轮的「红」不算数——测试辅助函数会重摆字段、把 `fence` 丢掉，根本没走到
  校验（`expect(...).toThrow` 对一个没抛的函数当然红，但红的原因是「字段没送到」）；是变异 M3 抓出来之后
  才改成直接构造 `RouteDef`。「先红后绿」里的红必须是**因为缺了那行实现**而红。
- **跨源 API 面**（2026-12-02，`spec/web-transport-api-plane.md`）：判据与变异记录在那份 spec 与
  `.scratch/api-plane-evidence/`，本节只记一条教训——**纯函数会印、命令不传 = 假绿**：变异「启动行不接受信源」
  第一轮没红（只钉了 `serveStartupLines`，没钉 `runServeCommand` 的接线），补了源码级接线判据后才红。
  与上面 `收尾兜底` 那次是同一个形状（函数测得很细，产品没调它）。

## Out of Scope

- **TLS**：loopback 明文 + Cookie 是本机场景的恰当强度。**对外模式（§8）下 TLS 由平台反代终止**，
  本进程仍是明文 HTTP——不在本层做。
- **多用户 / 配额 / 角色**：这是本机授权，不是账号体系。**对外模式（§8）沿用同一结论**：
  token = 身份，只有一个操作员；账号体系/配额/限流仍未做。
- **WebSocket**：SSE 足够（会话真相是 JSONL + 纯函数 fold，断线重连=重放）。**若将来引入压缩，
  必须把 `text/event-stream` 排除**，否则事件流被缓冲住不出。
- **SSE 事件流本身**：**已落**（§5）——`/events` 先按 seq 重放再跟随追加；当初「本文先把载体与围栏立住」那句作废（2026-10-08 更正，`G9-10` 收口）。
- 桌面帧管道（M4）、端口转发/反向代理支持。
