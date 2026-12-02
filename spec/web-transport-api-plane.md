# 跨源 API 面（Bearer-only）：对外模式下，受信浏览器源直连

> 状态：**accepted（2026-12-02）**。来源：下游平台（qtp）把 daluo 接进沙箱当执行器的接入评审——
> 主链路是**浏览器直连沙箱**，而对外模式的围栏要求 `Origin` 严格等于那一个公开源，主链路整条 403。
> 决策与收窄形状由用户在同日逐条确认；机检闸：`scripts/check-spec-scenarios.ts`。

## 要解决什么

平台的拓扑与分工（实测核对过，不是推测）：

| 调用 | 发起方 | 通道 |
|---|---|---|
| 探活 | 平台后端 | 服务间（无 `Origin`） |
| 生命周期、文件、git、日志、指标 | 平台后端 | 服务间 |
| 会话列表、拉消息、发 prompt、订阅事件流 | **浏览器** | **直连沙箱** |
| 终端 | 浏览器 | 直连沙箱 |

前端在 `qtp.<ingress>`，沙箱在 `qtp-sandbox-<id>.<ingress>`——**同一个注册域**。浏览器给这种请求标的是
`Sec-Fetch-Site: same-site`，不是 `cross-site`。修前实测（seam 层，Bearer 正确）：

| 请求 | 结果 |
|---|---|
| 浏览器直连 `GET /sessions` / `POST /chat` / 预检 `OPTIONS /chat` | 403 `Origin（https://qtp.demo.corp）不是声明的公开源` |
| 平台后端服务间 `GET /sessions` | 200 |
| 沙箱自己的源 `GET /sessions` | 200 |

所以挡住主链路的是**「Origin 必须等于那一个公开源」**这条判据，不是 cross-site 那条（它只在跨注册域时触发）。
让后端转发对话流是另一条路，但平台的后端只负责下发地址，转发意味着后端扛「用户数 × 几十分钟」的 SSE
长连接，违背它「后端不做对话转发」的分工。

## 决策

**按 `Origin` 把请求分成两个面，各用各的凭据。** 环境凭据（cookie）不跨源这条不变量原样保住：

| 面 | 判定 | 凭据 |
|---|---|---|
| 界面面 | `Origin` 等于声明的公开源，或请求不带 `Origin` | 现状：cookie 与 Bearer 都认 |
| API 面 | `Origin` 在 `DALUO_SERVE_TRUSTED_ORIGINS` 里 | **只认 Bearer，cookie 一律不算** |
| 其余 | 任何别的 `Origin` | 403（与改动前逐字相同） |

1. **旋钮** `DALUO_SERVE_TRUSTED_ORIGINS`：逗号分隔的**精确源**（`https://qtp.demo.corp`），不做后缀、不做通配。
   - 为什么精确：沙箱们全在同一个后缀下，允许后缀等于允许「A 沙箱页面打 B 沙箱」。精确源 = 单一前端域，横向为零。
   - 与 `DALUO_SERVE_TRUST_HOST_SUFFIX` 同规矩：只声明它而不声明公开源 ⇒ 半个对外模式，启动时抛；
     每一项在启动时校验（带路径/查询/片段、非 http(s)、含 `*`、等于公开源本身 ⇒ 抛并点名那个值）。
2. **围栏**（`trust.ts` `evaluateTrust`）：
   - Host 判据**不因 API 面放宽**（loopback + 公开主机 + 声明后缀；存活探针豁免照旧只给 `/health`）。
   - `Sec-Fetch-Site: cross-site` **仍然直接拒**，哪怕 `Origin` 在受信列表里——用户 2026-12-02 明确保留：
     真跨站页面必须挡。代价是受信源必须与公开源同站（见「边界情况」）。
   - `Origin` 在受信列表里 ⇒ 放行并标记为 API 面。
3. **凭据**：API 面的「忽略 cookie」落在**派发层**而不是验证器——验证器照常认 cookie/Bearer，派发层看到
   API 面就只接受 `via: 'bearer'` 的认领，其它一律当没认出来。这样 `decideAuth` 一行不改、四档语义不动，
   装配方自己注入的验证器也自动受这条约束（落在验证器里只能约束缺省那一个）。
4. **CORS**：API 面的**每一个**响应（200 / 401 / 403 / 404 / 500 都算）带
   `Access-Control-Allow-Origin: <该源>`、`Vary` 含 `Origin`、
   `Access-Control-Expose-Headers: x-daluo-bytes, x-daluo-excluded`；**不设** `Access-Control-Allow-Credentials`。
   预检（`OPTIONS` + `Access-Control-Request-Method`）免认证回 **204**，带 `Allow-Methods`、`Allow-Headers`
   （回显请求声明的头；没声明则 `authorization, content-type, last-event-id`）与 `Access-Control-Max-Age: 600`。
5. **路由声明** `RouteDef.plane: 'ui'`：只在界面面可达的路由。目前只有 `/auth`（它是种 cookie 的入口，API 面没有
   cookie 可换）。`auth: 'cookie'` 的路由（`/mods` 两条）不用特判——cookie 被忽略后自然 401，写在这里免得被当 bug 报回来。
6. **SSE**：`EventSource` 带不了 `Authorization`，前端必须用 `fetch` 读流；重连要**手写**，用 `?since=<seq>`
   续传（比设 `Last-Event-ID` 头简单，两者同义）。`x-accel-buffering: no` 已在 `/events` 上发，nginx 类反代不用额外关缓冲。
7. **启动行**：声明了受信源就多一行「跨源 API 面（只认 Bearer、不认 cookie）」并列出全部受信源——启动行不许说谎。
8. **本机形态逐字不变**：没有公开源就没有 API 面，所有 Origin 判据照旧。

## 用户故事

- 作为**把 daluo 嵌进自己平台的宿主**（前端与沙箱在同一注册域的不同子域、浏览器直连沙箱），我要**声明哪些浏览器源可以用 Bearer 直连 API**，以便**不把前端产物塞进每个沙箱、也不让后端转发对话流**。（优先级：P1）
- **为什么是这个优先级**：不做则主链路（列表会话 / 拉消息 / 发 prompt / 订阅事件流）在该拓扑下全部 403，daluo 接不进去。

**独立测试**：`packages/server/test/api-plane.test.ts`（seam 与真 HTTP 两层，拓扑按上表）——它独立证明
「受信源 + Bearer 直连通、cookie 不跨源、未声明的源照旧 403」；命令层（旋钮解析与启动行）在
`packages/cli/test/serve.test.ts`。

## 验收场景

- AC-1：假设对外模式声明了公开源 `https://qtp-sandbox-1.demo.corp` 与受信源 `https://qtp.demo.corp`，当浏览器从受信源带正确的 Bearer 请求 `GET /sessions`（`Origin: https://qtp.demo.corp`、`Sec-Fetch-Site: same-site`、Host 是公开主机），则 200，且围栏把它判为 API 面。
- AC-2：假设请求走的是 API 面，当它带一枚有效的 daluo cookie 而没有 Bearer，则 401；当它同时带有效 cookie 与正确 Bearer 去打 `auth: 'cookie'` 的路由（`GET /mods`），则 401——cookie 在 API 面一律不算数。
- AC-3：假设请求带的是受信 `Origin`（不论围栏是否放行），当它命中任意响应（200、401、403、404 都算，含「Host 不在允许集」的 403），则响应带 `Access-Control-Allow-Origin: <该源>`、`Vary` 含 `Origin`、`Access-Control-Expose-Headers: x-daluo-bytes, x-daluo-excluded`，且不带 `Access-Control-Allow-Credentials`。
- AC-4：假设请求走的是 API 面，当浏览器发预检（`OPTIONS`，带 `Access-Control-Request-Method: POST` 与 `Access-Control-Request-Headers: authorization,content-type`，不带任何凭据），则 204，带 `Access-Control-Allow-Origin: <该源>`、`Access-Control-Allow-Methods`、`Access-Control-Allow-Headers: authorization, content-type`、`Access-Control-Max-Age: 600`。
- AC-5：假设受信源是 `https://qtp.demo.corp`，当请求的 `Origin` 是别的源（兄弟沙箱 `https://qtp-sandbox-2.demo.corp`、外部站点），则 403 且文案与改动前逐字相同；当 `Sec-Fetch-Site: cross-site`（哪怕 `Origin` 在受信列表里），则 403 且文案是 `Sec-Fetch-Site: cross-site`。
- AC-6：假设请求走的是 API 面，当它请求 `POST /auth` 或 `GET /auth`（换 cookie 的入口），则 403；当它请求 `GET /health`，则 200 并带 CORS 头。
- AC-7：假设没有声明受信源（或声明为空），当浏览器从任意非公开源带 Bearer 请求，则 403 且与改动前逐字相同；假设本机模式（没声明公开源），当请求带任何 `Origin`，则围栏判据与改动前逐字相同（API 面不存在）。
- AC-8：假设只声明了受信源而没有声明公开源，当解析对外模式声明时，则抛错并点名 `DALUO_SERVE_TRUSTED_ORIGINS`；假设受信源列表里有非法项（带路径/查询、非 http(s)、含 `*`、等于公开源本身），当解析时，则抛错并点名那个值。
- AC-9：假设请求的 `Origin` 等于声明的公开源（界面面），当它带有效 cookie 请求 `GET /mods`，则 200——界面面的 cookie 与 Bearer 语义不变。
- AC-10：假设 `Origin` 在受信列表里且 Bearer 正确，当 Host 不在允许集里（既非 loopback、也非公开主机或声明后缀），则 403；当它是 `Host: <podIP>:<port>` 的 `GET /health`，则 200（存活探针豁免照旧只给 `/health`）。
- AC-11：假设请求不带 `Origin`（服务间调用），当它带 Bearer 或带有效 cookie，则照常放行——「API 面只认 Bearer」只作用于带受信 `Origin` 的请求。
- AC-12：假设对外模式声明了受信源，当 `daluo web` 打印启动行，则多一行「跨源 API 面（只认 Bearer、不认 cookie）」并列出全部受信源；假设没声明受信源，则不多这一行。
- AC-13：假设请求走的是 API 面并带 Bearer，当它 `GET /events?session=<会话>.jsonl&since=0`，则 200、`Content-Type: text/event-stream`、带 CORS 头——前端用 `fetch` 读流并靠 `?since` 续传。

## 边界情况

- **受信源必须与公开源同站**：跨注册域的前端会带 `Sec-Fetch-Site: cross-site`，被保留的那条判据拒掉。
  这是有意的保守（用户 2026-12-02 定）；要跨注册域直连，得先回到「cross-site 是否对声明的源让路」这个决策。
- **同站子域会带 cookie**：`SameSite=Strict` 的 cookie 在同站请求里照样发（`credentials: 'include'`），
  所以「忽略 cookie」不是形式主义——用户只要开过一次某个沙箱自己的界面，兄弟子域上的页面就能带着它发请求。
  修前挡住这件事的是 Origin 判据；修后挡住它的是「API 面只认 Bearer」。
- **界面面的静态产物在 API 面可读**：静态挂载缺省 `auth: 'any'`，带 Bearer 的 API 面请求能读到 UI 的
  HTML/JS（不带任何密钥）。不以文档形式打开就只是文本，不额外收紧。
- **`/mods` 在 API 面是 401**：那是 daluo 自己插件面板的 cookie 档路由，平台不对接；不是缺陷。
- **残余风险（与平台现状等价）**：能在受信源上跑脚本的人（XSS、恶意扩展）拥有该用户所有沙箱的 RCE——
  token 在浏览器里。影响面比 opencode 现状略小：API 面的 Host 仍精确到每个沙箱，一枚 Bearer 打不到另一台的 Host。

## 非目标（明确排除）

- **短时会话 token / 由平台后端签发的凭据**：能把「token 进浏览器」的风险收窄，但需要身份模型与签发端点，
  不属于这一刀；出现第二个非同站前端或对外租户时再立项。
- **通配/后缀形态的受信源**：见「要精确」的理由；将来真有多前端域，列多条。
- **跨注册域直连**：见「边界情况」第一条。
