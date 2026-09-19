# principal 接缝（R5）+ 认证通道可插拔（R6 后半）+ 业务库边界（R19）

> 来源：外部产品需求清单 `D:\DesktopProjects\python\analyse-codegen-bug\docs\daluo-base-requirements.md`
> 的 **R5**、**R6**、**R19**。清单自己的落地顺序里这是 **S1**：
> 「基座：R5 + R6（principal + 认证通道），同时确定 R19 的边界口径」。
> 用户口径（2026-09-19）：「**要求去除硬编码，不采取兼容模式**」「产品暂无人使用，可进行破坏性变更，
> 但**需要文档记录**」。R1/R6 的路由级声明在 `spec/web-routing.md`，静态面在 `spec/web-static.md`。

## Problem Statement

**R5：基座里根本没有"你是谁"这个概念。** 实测（`packages/server/src/trust.ts:170`）：

```ts
export function verifySession(secret, cookie, nowMs): boolean   // ← 只回 true/false
```

`verifySession` **只回答"这枚 cookie 是不是我签的、过没过期"**，回的是布尔值。后果：

- cookie 里的 `sid` 是 `randomBytes(8)`（`server.ts:912`），**每次随机、不落服务端、不绑定任何用户**
  ——清单原话「所有 cookie 等价」。两个不同的人拿到两枚 cookie，服务端**分不出**他们是谁。
- 于是"归属"与"授权"都无法表达：产品要「这条记录只有作者能改」，基座**没有任何东西**能告诉它
  「当前请求是谁」。R1 原话里那句「每条路由能声明"公开 / 需鉴权 / **需某权限**"」，
  上一片只做到了前三档里的前两档——**"需某权限"根本没处可写**。

**R6 的后半：通道写死了。** 上一片把闸门从"全局"落到了"按路由"（`public | cookie | bearer | any`），
但**验证方式**仍是硬编码在派发里的一行：cookie 必须由 `verifySession(launchToken, …)` 认，
bearer 必须等于 `launchToken`。产品的 OIDC 会话（自己的 cookie 名、自己的 JWT、或者要拿 token 去
introspection 端点问一次）**无处可插**——它只能在基座外面再包一层。

## Solution

新增 `packages/server/src/auth.ts`（**纯函数判定 + 一个可替换的验证器接口**）：

```ts
interface Principal { id: string; email?: string; roles?: readonly string[]; extra?: Readonly<Record<string, unknown>> }

/** 验证器：给定请求，回「你是谁 + 走哪条通道」；认不出回 undefined。 */
type RequestVerifier = (request: Request) => Promise<Verified | undefined> | Verified | undefined
type Verified = { principal: Principal; via: 'cookie' | 'bearer' }
```

装配方传 `DaluoServerOptions.verifier`；不传 = `defaultVerifier`（本机 launch token，与现状等价）。

### 决策 1：验证器回的是「principal + 走哪条通道」，不是布尔

四档里 `cookie` 与 `bearer` 是**两条不同的通道**（清单 R6 原话「API 调用走 `Authorization: Bearer`；
**同时兼容** cookie 会话」）。产品接了 verifier 之后，基座没法从它的返回值里猜出"这次是靠 cookie 还是
靠 Bearer 认出来的"——**猜错的代价是档位形同虚设**（声明了 `cookie` 的路由被一枚 Bearer 令牌走通）。
所以把 `via` 一起回上来，档位判定保持是个纯函数。

### 决策 2：`roles` 是"需某权限"那一档，落在路由声明上

`RouteDef` 增 `roles?: readonly string[]`（要求**全部**具备）。判定：

- 没身份（未带凭证 / 凭证无效）⇒ **401**（不是 403——"你是谁"没答上来）；
- 有身份但角色不够 ⇒ **403**（"你是谁"答上来了，只是不许）。

**403 不破反泄漏**：它只在**已经通过验证**的请求上出现；未带凭证的探测者无论目标存在与否一律 401
（R1 那条顺序原样保留，判据钉着）。

### 决策 3：`public` 路由**不调用验证器**（成本 + 副作用）

`public` = 免认证，**也免"解析身份"**。理由两条：①产品的 verifier 可能是一次网络往返
（introspection），而 `public` 面上跑的是登录页、静态产物、存活探针——**热路径上每请求一次网络往返**
是不可接受的；②让不可信请求触发产品 verifier 的副作用（写审计、限流计数、甚至建会话）本身就是个坑。

代价如实记：**`public` 路由里读不到 `principal`**（它是 `undefined`）。产品若想在同源公开页上显示
"已登录为 X"，在自己 handler 里调自己的 verifier——那是它自己的东西，基座不替它猜。

### 决策 4：验证器**抛异常按"没认出来"处理**（401，不是 500）

沿用 `verifySession` 那条既有纪律的原话（`trust.ts:167`）：它跑在请求路径上，抛异常会把
「伪造凭证」变成 500——**500 会让攻击者看出"这个输入让服务端炸了"**，而 401 什么都不透露。
所以 verifier 的异常在派发处 `catch` 成 `undefined`。（产品自己的日志/告警在它自己的 verifier 里做。）

### 决策 5：默认验证器与现状**逐字等价**，且身份是"本机操作员"

`defaultVerifier({ launchToken, now })`：cookie 走 `verifySession`（签名 + 有效期），
bearer 走 `sameToken(Authorization: Bearer …)`。认出来的人 = **本机持有 launch token 的那个操作员**：
`{ id: 'local', roles: ['owner'] }`。

给 `roles: ['owner']` 是有用的：产品把自己的用户体系接上后，**本机操作员**（跑 `daluo serve` 的人）
与**产品用户**会同时存在；`owner` 让产品能写一条"只有本机操作员能改基座设置"的路由，
而不用把本机通道整个放行。

### 决策 6：cookie 优先于 bearer（两条都带时）

同一请求两条通道都有效时取 **cookie**（浏览器场景才是两条并存的常态，而 Bearer 是脚本/API 场景）。
定死顺序而不是"看哪个先算完"——异步 verifier 下后者是竞态。

## 破坏性变更（逐条）

1. **`RouteCtx` 增 `principal?: Principal`**：处理器第二参多一个字段。既有处理器不读它，零改动。
   （`request.principal` 那条清单建议没采纳：`Request` 是 Web 标准对象，往上挂属性会让
   「载体无关 seam」变成"每个载体都得记得挂"——第二参本来就是为这个存在的。）
2. **`RouteDef` 增 `roles?: readonly string[]`**：可选，既有 60 条表项不受影响。
3. **`public` + `roles` 是配置错误，建表时抛**：`public` 免认证 ⇒ 没有 principal ⇒ 角色要求永远无法满足，
   那条路由会恒 403。这种"写了但永远不成立"的声明要在**建表时**炸掉，不是等线上有人撞上（fail loud）。
4. **cookie 的 `sid` 仍是随机的**：本片**不**把 sid 落服务端、也不做会话表——那是 **R7（服务端会话与撤销）**。
   本片只把"身份从哪来"这个接缝打开；默认实现的身份恒为 `local`（因为本机 launch token 就是
   一台机器一个操作员）。**这是有意的边界**，不是漏做。

## Out of Scope（本片不做）

- **R7 服务端会话与撤销**（登出 / 禁用即时失效 / 登录设备列表）：需要会话存储接缝，单独一片。
  本片的 verifier 接缝正好是它将来要挂的地方。
- **R8 反代/跨域白名单**：`trust.ts` 的 host/origin 围栏另说。
- **R5 的"归属"（ownership）本身**：基座只把 `principal` 递到处理器手里；"这条记录归谁"是领域层的模型，
  不进基座（清单 §九 自己划的）。

## R19 的边界口径（本片一并定）

清单原话是「要么给 RDBMS 接缝，要么在基座 spec 里明确"业务库由产品自带驱动"是合法模式并写清边界」，
并自陈「**我倾向后者**——基座不该绑一个 RDBMS」。**采纳后者**，边界写进 `spec/rdbms-boundary.md`：

- 业务库（MySQL 19 张表 + 77 条迁移）**由产品自带驱动**（连接池、事务、CAS 抢占都是它的事），
  基座**不引入任何 RDBMS 依赖**、也不提供事务抽象；
- **会话态仍归事件日志**（JSONL 是唯一真相、`fold` 推状态）——业务库**不得**成为会话真相源；
- **业务库不得被 `fold` / 决策链读**：`fold` 是纯函数、只吃事件；决策链只吃事件与注入的接缝。
  业务数据要进决策，走**工具**（模型主动查）或**装配方注入的接缝**，不是让基座去连库；
- **不得 result-sourced**：业务库的当前值不是"事实来源"，事实来源是产生它的那次动作（事件）；
  需要"当前值"就从事件重放或由产品自己维护读模型。

## 判据与验证（本片落的，全部实红过）

`packages/server/test/auth.test.ts`，**13 条**：纯函数矩阵（档位 × 通道 × 角色）+ 默认验证器 +
真 HTTP 上的接缝 + 建表期配置校验。

**纯函数侧**：`public` 恒 `undefined`；`cookie` 档**不接受** Bearer 身份（反之亦然）——这条是本片
最容易写错、错了就"档位形同虚设"的一条；401/403 分界（没身份 401 / 缺角色 403 / 角色齐全把
principal 递下去 / 多个角色要全具备 / 无角色身份遇要求 403）；默认验证器两条通道各自认人、
**两条都带时 cookie 优先**、认不出的一律 `undefined`（无凭证 / 畸形 / 伪造签名 / 过期 / 错 token /
非 Bearer 前缀 / 别的密钥签的）。

**seam 侧**：`roles` 路由三类码各自到位（401/403/200）且处理器读得到 principal；产品登录页与
OIDC 回调**未登录 200**；**`public` 路由一次都不调用验证器**（带对照：非 public 一定调用，
否则那个 0 可能是"整条链没接上"造成的假绿）；**验证器抛异常 ⇒ 401 而不是 500**；档位 × 通道在真请求上
也成立；装了产品 verifier 之后**反泄漏照旧**（无凭证的未知路径 401，有凭证才 404）；
注入的路由能覆盖内建且 `handle.routes` 看得见顺序；`public` + `roles` **建表时就抛**。

**变异 14 处，全部真红**（`.scratch/web-auth/mutate-auth-gates.mjs`）：通道相配 / 401↔403 两向 /
roles 不检查 / cookie 判定失效 / Bearer 谁都给过 / cookie-bearer 次序颠倒 / 配置校验拿掉 /
注入路由被丢 / 注入排到内建后面 / 自审视图回空 / principal 不递下去 / public 也调验证器 /
抛异常往外抛。

**其中一次变异"红得不对"值得记**：⑫ 最初写成把整个对象展开替换成 `{}`，结果是**语法错**
（`{ params, url, method, {} }`）——测试收集阶段就崩，报的是 "Tests no tests"，红的理由不对。
改成合法表达式（`...(undefined ? {} : {})`）之后，才是那条断言真的红。

## 活体验收（真端口，两次起服务）

①**缺省**（不传 `verifier`，= 现状那条路）：`/health` 200；`/sessions` 无凭证 401 / 对 Bearer 200 /
错 Bearer 401 / 对 cookie 200；未知路径无凭证 401、对 Bearer 404。**逐项与改动前一致**。

②**产品接线**（真端口 + 假 OIDC verifier + 5 条注入路由，`routes=65` = 内建 60 + 注入 5）：

| 探测 | 结果 |
|---|---|
| `/login`、`POST /oidc/callback`（未登录） | 200 / 200 ← R6 的原话「不然登录永远开始不了」 |
| `/records/7` 无身份 / viewer / editor | 401 / **403** / 200 |
| `/records/7` editor 的正文 | `{"id":"7","who":{"id":"u-42","email":"e@x.cn","roles":["editor"]}}`（principal 真的递到了处理器） |
| `/only-cookie`（cookie 身份） / `/only-bearer`（cookie 身份） | 200 / **401**（档位不吃别的通道） |
| verifier 抛异常 | **401**（不是 500） |
| 未知路径 无凭证 / 有身份 | 401 / 404（反泄漏照旧） |
| 内建端点（`/sessions`，产品身份） | 200（基座端点接受产品身份，不必另开一套） |

## 本片顺带修掉的一处"spec 说了、代码没有"

`spec/web-routing.md` 的破坏性变更第 3 条写着「`DaluoServerOptions` 增 `routes` 注入位」——
**当时只写进了 spec，没实现**。于是 R1 的核心承诺（"加一个端点不必改核心文件"）一度是空头：
基座内部那 58 条分支确实声明式了，但装配方**一个端点也加不进去**，仍旧得自己写 fetch wrapper。
本片因为要验 `roles` 档（需要一个"产品自己的端点"）才发现。现已实现：注入的路由**排在内建之前**，
`handle.routes` 给出真实匹配顺序——覆盖是可见的，不是静默的。
