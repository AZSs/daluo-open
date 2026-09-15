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

**不做**的事：不解析 User-Agent、不做 CSP、不区分路径——围栏只回答「这个请求是不是来自本机同源页面」。

### 3. launch token → 签名 Cookie（`HttpOnly; SameSite=Strict; Path=/`）

- 进程启动生成**随机 launch token**（32 字节 hex），由 bin 打印在启动行（本机用户可见 → 粘进浏览器）。
- 两种换 cookie 的入口：`POST /auth { token }`（程序调）与 **`GET /auth?token=…`（浏览器启动链接：
  种 cookie 后 302 跳回 `/`，这样启动行打印一个链接就能直接用）**；token 不对 → **401** 且**不种 cookie**
  （常量时间比较，不泄漏前缀）。
- 签名 = `HMAC-SHA256(launchToken, `${sid}.${exp}`)`；**过期即失效**（TTL 缺省 12h，`opts.sessionTtlMs` 可调）。
- 之后**所有端点**（含将来的 SSE）都要求有效 Cookie；`/auth` 与 `/health` 除外（`/` 是**带 cookie 才可见**的落地页——`/auth` 的 302 落点，如实写明「这一版是 API 载体、前端在里程碑 3」）：
  - `/auth` 是拿 cookie 的唯一入口，当然不能要求 cookie；
  - `/health` 只是 `{ok:true}`（存活探针，供 bin/外部探活）。**它仍过围栏**——不泄漏任何会话内容。
- **故意不加 `Secure`**：loopback 是 HTTP，加了浏览器不会回送（dsh `client/connection/src/browser-auth.ts:121` 同做法）。
- **请求体上限 1 MiB，按字节计**（`Buffer.byteLength`，不是 JS 字符数——40 万汉字只有 40 万字符却约 1.2MB），
  超限**立刻**回 **413**（不等 body drain 完；也不像旧实现那样 `req.destroy()` 掐连接——那让客户端只看到连接被拆）。
  适配器与 seam **同一口径**（都按字节；二次自审实测 seam 曾漏成字符）。
- 这是**本机授权**不是身份体系：不引入用户账号/多用户/角色。

### 4. 载体 seam（`createDaluoFetch`）

```
createDaluoFetch(opts) → { fetch(request: Request): Promise<Response>; launchToken: string }
createDaluoServer(opts) → node:http Server   // 只是上面的适配器：IncomingMessage → Request → fetch → 写回
```

- 所有路由（health / auth / chat / sessions，将来的 events）写在 seam 之上，**不认识 node:http**。
- 为什么：桌面端换载体（`dsh-app://` / 帧管道）时复用全部上层——dsh 桌面端就是「换载体、复用同一份
  前端产物与路由」（`apps/desktop-host/src/index.ts:187` 解析同一份 `dist/index.html`）。
- seam 也让路由**可脱离 HTTP 单测**（直接构造 `Request` 断言 `Response`）。

## Testing Decisions

- **纯逻辑单测**（`packages/server/test/trust.test.ts`）：`resolveServeHost` 的合法/非法值（非法 fail loud）；
  `evaluateTrust` 的四条判据各配**阴性样本**（伪造 Host / 跨站 Origin / `cross-site` / 缺 Host）；
  cookie 签名-验签往返 + 篡改/过期/换 token 三条**必须失败**；常量时间比较（长度不同也返回 false 而非抛）。
- **集成**（`packages/server/test/server.test.ts`，真 http ephemeral 端口）：
  未带 cookie → 401；`/auth` 错 token → 401、对 token → Set-Cookie 且随后可调 `/chat`；
  伪造 Host / 跨站 Origin → 403；`/health` 无 cookie 可达但伪造 Host 仍 403；
  **原有 6 用例改为走真实授权流程**（不引入「测试关掉认证」的后门开关）。
- **seam 单测**：直接 `createDaluoFetch(...).fetch(new Request(...))` 跑 health/404/围栏，不经 node:http。
- **变异记录**（规则必红，含退出码）：分别去掉 Host 校验 / cookie 验签 / 适配器的字节口径等 → 对应用例转红
  （`exit=1`，各条的命令与例数：Host 校验 2 例、cookie 验签 6 例（`trust.test.ts`+`server.test.ts`）、
  适配器补 Host 1 例、体积按字符 1 例；还原后 `exit=0`）。
- **独立自审（2026-09-15）**：subagent 证伪了本 spec 的主张②，三条真缺陷已修并各留一条**回归用例**
  （打在真实 HTTP 路径上，不是 seam 直调）：①HTTP/1.0 无 Host → 现在 403（原 200）；②Origin 严格同源
  （原只比端口）；③体积按字节 + 超限 413（原按字符 + 掐连接）。自审同时确认成立：cookie 不可伪造/会过期
  （含 `1e999`/`Infinity`/`NaN` 边界）、launch token 不落盘不回显、只绑 loopback、seam 成立。
- 真跑验收（bin）：`daluo serve` 起真服务，启动行打印的 URL 带 token → 浏览器可换 cookie（人工一次）。

## Out of Scope

- **TLS**：loopback 明文 + Cookie 是本机场景的恰当强度；对外暴露不在产品范围（host 被钉死在 loopback）。
- **多用户 / 配额 / 角色**：这是本机授权，不是账号体系。
- **WebSocket**：SSE 足够（会话真相是 JSONL + 纯函数 fold，断线重连=重放）。**若将来引入压缩，
  必须把 `text/event-stream` 排除**，否则事件流被缓冲住不出。
- **SSE 事件流本身**：紧接本节的下一块（`/events` 先按 seq 重放再跟随追加）——本文先把载体与围栏立住。
- 桌面帧管道（M4）、端口转发/反向代理支持。
