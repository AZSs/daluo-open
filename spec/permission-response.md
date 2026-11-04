# 权限应答：选项由请求方给出 + 改后批准（`modify`）

> 状态：**accepted（2026-09-22 落地）**。`spec/agent-parity-roadmap.md` 工作流⑤ 的 **`S-02`**。
> 它同时是 `spec/c1-permission-ask.md` 那条**排低项**（「session-scope allow 记忆」）的解 ——
> S-01 已把授权做成**可枚举、可撤销、有作用域**的对象（`spec/authorization.md`），本片给那个账本
> 接上**第二个真写入方**（继「会话内档位提升」之后），于是「本会话总是允许」不必新造一套状态。

## Problem Statement

现在的权限应答是**一个布尔**（`spec/c1-permission-ask.md` 决策 3、`spec/ask-channel.md` 决策 2）：

```ts
askUser(question: string) => Promise<boolean>        // true=放行 / false=拒
```

三处实证的后果：

1. **只有「放/不放」，没有「改后放」**。用户面对一条几乎没问题、只差一个词的动作
   （`rm -rf build/a` 里的目标写错了、`curl http://… | sh` 里的管道多余），
   能做的只有「拒」——然后靠**自然语言**再描述一遍让模型重发。一次很窄的修改被摊成一轮 LLM 往返。
   参考实现在协议层就有这一档（见下）。
2. **选项是 UI 硬编码的**。`ask/requested` 事件只带 `question` 文本，于是「这次 ask 该给哪几个按钮」
   只能由**呈现方猜**（UI 写死「允许/拒绝」）。而**哪几个选项合法是请求方（policy）才知道的事**：
   同一个「确认」在 `ask.paths` 命中、profile 降级、`plan` 只读约束下**该给的选项不同**——
   `plan` 只读约束下给一个「本会话总是允许」按钮，就是**把一道临时约束永久关掉**。
   参考实现把这件事做成**请求方声明 + 纯函数投影**（`permission-options.ts`），而不是 UI 猜。
3. **「本会话总是允许」无处可去**。同一道确认在一个长会话里会重复弹几十次（同一个工具、
   同一个原因），而 `spec/c1-permission-ask.md` 把 session 记忆**明确排低**（「不记 log、不引状态」）。
   排低的理由当时成立——那时**没有**一个「授权对象」可以承载它；那个理由在 S-01 之后**不再成立**。

**为什么这三件事是一片**：它们共用**同一条应答通道**。把 `askUser(question) → boolean` 换成
结构化请求/应答是**一次改造**，三件事是这次改造的三个面（请求方给选项 / 应答可带改写输入 /
选项之一能写账本）。分三次改同一根管子，比一次改完更贵，且中间态是「半个协议」。

## 参考语义（逐条取源）

**`ZCode` —— 协议层直接的形状**：

- `packages/shared/src/zcode-protocol-legacy-types.ts:34`：
  `zcodePermissionDecisionSchema = z.enum(["allow", "deny", "escalate", "modify"])`
  —— **`modify` 是决定的一档**，不是选项的一档。
- `packages/shared/src/zcode-protocol-legacy-types.ts:65-73`：
  `zcodePermissionResponseSchema = { decision, reason?, modifiedInput?, permissionUpdates? }`
  —— 应答里带**改写后的输入**（`modifiedInput`），且可带**授权更新**（`permissionUpdates`）。
- `packages/shared/src/zcode-protocol/index.ts:589-597`：
  `zcodePermissionOptionSchema = { optionId, kind, name, description?, response }`
  —— **效果预置在选项里**：选了它的后果（一个 `zcodePermissionResponse`）挂在选项上，
  呈现方只需回 `optionId`，**不必知道 `allowSession` 是什么意思**。
- `packages/shared/src/zcode-protocol/index.ts:1385-1412`：
  `…requested` 载荷带 `options: array(…).min(1)`（**至少一个**）与 `suggestedPermissionUpdates?`；
  `…resolved` 载荷带 `decision?` / `modifiedInput?` / `reason?`。
- `packages/shared/src/zcode-protocol/index.ts:395`（`respond_permission` 命令）：
  `{ permissionRequestId, optionId, response }` —— 应答既有 `optionId`（哪个按钮）
  **也有** `response`（后果），允许呈现方回一个**不在预置选项里**的应答（`modify` 走这条）。

**`ZCode` —— 选项投影与「授予什么」**：

- `apps/zcode-cli/packages/bootstrap/src/permission-options.ts:37-102`（`buildProtocolPermissionOptions`）：
  **纯函数**，入参是「请求方的声明」（`optionsPolicy` + `input` + `suggestedPermissionUpdates`），
  出参是三个预置选项。三档策略：
  - `no-always-allow` ⇒ **不给**常驻选项（源码注释给了理由，见下一条）；
  - `session-always-allow` ⇒ 给**会话**选项，且其 `response` 里**没有** `permissionUpdates`
    （会话语义由应答侧合成，纯内存、绝不落项目规则）；
  - 缺省 ⇒ 给**项目**选项（`permissionUpdates` 随应答写规则）。
- `apps/zcode-cli/packages/bootstrap/src/permission-options.ts:56-59`（`no-always-allow` 的理由，原文）：
  「**工具可以声明 no-always-allow：每次调用都是不同代码时，持久规则不是"记住这次决定"，
  而是把这道确认永久关掉**」。这正是 daluo 的 `bash`/交互式终端那一类。
- `apps/zcode-cli/packages/bootstrap/src/permission-options.ts:104-109`（`buildSessionPermissionUpdates`）：
  会话授权**按工具整体授予（无 `ruleContent`）**，理由原文「脚本每次都不同，
  授权的是「这个工具」而不是某段脚本」。
- `apps/zcode-cli/packages/bootstrap/src/permission-options.ts:111-124`（`toLegacyPermissionOptionsPolicy`）：
  旧端认不出会话语义（回传的是 `option response` 原文）⇒ 会话选项会得到「名不副实的一次允许」
  ⇒ **两种策略在旧端都裁成 `no-always-allow`**（宁可少一个按钮，不给一个撒谎的按钮）。
- `apps/zcode-cli/packages/bootstrap/src/permission-options.ts:126-155`（`defaultPermissionUpdates`）：
  缺省规则的 `ruleContent` 从 input 里按**固定键序**取（`command` / `url` / `file_path` / `path` / `pattern`）
  —— 「这次批准具体批了什么」由**输入**派生，不靠人填。

**`ZCode` —— 改后批准必须**重检**（这是本片最硬的一条）**：

- `apps/zcode-cli/packages/core/src/tool/executor/permission-flow.ts:240-255`：
  改写过 input 之后，注释原文「**PermissionRequest hook 可以改写目标路径，修改后的输入不能沿用修改前的权限结果**」
  ⇒ 调 `recheckPermissionHookModifiedInput(...)`。
- `apps/zcode-cli/packages/core/src/tool/executor/permission-input-recheck.ts:24-111`：
  重检的完整实现——**用改写后的 input 重跑 `checkPermission`**；
  `deny` ⇒ 直接返拒（`{decision:'deny'}`）；**仍是 `ask` ⇒ 再问一次 broker**（`requestPermission`）；
  连「工作目录」都按同一个取值复核（源码注释：「与首次判定同源」）。
- `apps/zcode-cli/packages/core/src/tool/executor/permission-flow.ts:407-426`：
  `modify` 分支先 `normalizeToolExecutionInput` 再 `validateInput`，
  **校验失败 ⇒ 错误结果**（不放行一个不合 schema 的输入）。
- **参考没有「改写次数上限」**：重检里若仍是 `ask` 就再问一次 broker，理论上可反复。
  daluo **加一个有界**（见决策 3），这是**有意差异**，理由见那一节。

**本仓既有的可复用面（不抄第二套）**：

- `packages/core/src/session/ask-channel.ts:22-26`：`AskDecision { allow?, answer?, selected? }` ——
  现在只有这三种，缺「改写后的输入」。
- `packages/core/src/authorization/ledger.ts:20-34`：**账本**（S-01）——类别闭集、三态、两作用域、
  来源；`authorize()` / `evaluateAuthorization()` / `listAuthorization()` 全是纯函数。
  本片加一个类别 `tool`，其余一字不改地复用。
- `packages/core/src/agent/policy.ts`：ask 有 ~10 个生成点（plan 只读 ×3、交互式终端、外部工具、
  `ask.paths`、`ask.commands`、`bashRules`、profile 降级 ×2）；**没有单一出口** ⇒ 本片引入一个
  局部收口函数（决策 1）。

## Solution

### 决策 1：请求方给选项（`options[]` 由 policy 投影，纯函数）

`tools/pre-execute` 的 ask 产物加两个字段：

```ts
| { kind: 'ask'; question: string; input?: unknown
    options?: PermissionOption[]      // 选项由请求方给出（呈现方只回 optionId）
    allowModify?: boolean }           // 这次 ask 是否允许「改后批准」
```

`PermissionOption`（形状对齐参考的 `zcodePermissionOptionSchema`，**效果预置在选项里**）：

```ts
{ optionId: 'allow-once' | 'allow-session' | 'deny', label: string, description?: string,
  effect: { kind: 'allow' } | { kind: 'allow-session' } | { kind: 'deny' } }
```

投影做成**纯函数**（`packages/core/src/agent/permission-options.ts`，对齐参考的 `permission-options.ts`
放在「协议目录之外」的同一思路）：

```
permissionOptionsFor({ 可会话记忆, 允许改写 }) → PermissionOption[]
```

三档（对齐参考的三档策略，名字按 daluo 的语汇）：

| 档 | 何时 | 选项 |
|---|---|---|
| `once` | **`plan` 只读约束**、交互式终端（每次调用都是不同代码，同参考 `no-always-allow` 的理由） | `allow-once` + `deny`（**不给** `allow-session`） |
| `session` | 其余全部（`ask.paths` / `ask.commands` / `bashRules` / profile 降级 / 外部工具） | `allow-once` + `allow-session` + `deny` |

**daluo 没有「项目规则」这一层**（`bashRules` 来自装配输入、不可由一次批准写回 ⇒ 那是 `G6-12`
命令策略语言化那一批），所以参考的第三档（`allow_project`）**本片不做**，如实记在 Out of Scope。
于是「哪些选项合法」这件事在 daluo 里有了真语义：**只有「不会永久关掉一道约束」的 ask 才给会话选项**。

`allowModify` 的缺省：**只对 `meta.shell === true` 的工具开**（`bash`）。理由：改后批准的价值在
「把一条具体命令改成安全的那条」；对 `write`/`edit` 来说「改写输入」= 用户手改文件内容，
呈现面做不了、语义也含糊（模型要写的内容与用户想写的内容分歧时，用户该说的是**话**而不是**补丁**）。
**缺省不开、请求方显式开**——保守方向，且能落到「由请求方给出」这一条上。

### 决策 2：应答可带改写输入（`modify`），且**必须重过 policy**

`AskDecision` 加 `modifiedInput?: unknown`；语义：`allow: true` **且** `decision.kind === 'modify'`
（用显式 `kind` 而不是「看有没有 `modifiedInput` 字段」——后者为把它做成「改写为空串」这种边界埋雷）。

`executeCall` 的 ask 分支改成**有界的重检循环**（对齐参考的 `recheckPermissionHookModifiedInput`）：

```
段1'：ask 命中
  while (次数 < MAX_MODIFY_ROUNDS) {
    应答 = await askPermission({question, toolName, input: 当前input, options, allowModify})
    if 拒            → return 拒（用户拒绝 / 无通道 fail-safe）
    if 放行          → input = 当前input; break
    if 改后批准      次数 += 1
                    校验改写输入（parametersToZod.safeParse）失败 → return 拒（不放行不合 schema 的输入）
                    重跑 dispatchPreExecute(改写后的 input)
                       deny     → return 拒（**改写后的输入命中硬规则就是拒**）
                       complete → return 那个短路结果
                       allow    → input = 重检给的 input; break
                       ask      → 当前input / 当前question 换成重检的 → **再问一轮**（带上限）
  }
  超上限 → return 拒（「改写次数超过上限」）
```

**`MAX_MODIFY_ROUNDS = 3`**（daluo 的有意差异，参考没有上限）。理由：参考的循环由「人 + GUI」驱动，
每一轮都要人动手；daluo 的**通道是程序可调的**（`server` 的 `/answer` 是 HTTP 端点，
一个脚本就能循环应答）⇒ 无上限等于**一个客户端 bug 就能让会话永久挂住**。
上限到了就拒（fail-safe 偏拒），不是放行。

**三条性质是这一决策的要害，每条都要有判据**：

1. **改写后的输入不许沿用改写前的放行**：必须重跑 policy。反例是用户把 `rm build/x`
   改成 `rm -rf /` 而绕开封禁规则——重检把这条路堵死。
2. **重检仍是 ask ⇒ 再问**（不是「改了就放」）：改写可能只是**换了个也需要确认的目标**。
3. **改写后的输入必须过 schema 校验**（对齐参考 `validateInput`）：不放行一个不合 schema 的输入
   （否则它会一路走到段3 才以普通参数错误收尾——那是**把「用户改的」和「模型写错的」混成一种失败**）。

### 决策 3：`allow-session` 真生效（写 S-01 的账本，可枚举、可撤销）

**授予对象 = 工具名**（对齐参考的 `buildSessionPermissionUpdates`：按工具整体授予、无 `ruleContent`
——理由同参考原文「脚本每次都不同，授权的是这个工具而不是某段脚本」）。

**落到 S-01 的账本**，不新造状态：

- `ledger.ts` 加类别 `tool`（键 `tool:<名字>`，缺省**拒**）——`DEFAULT_AUTHORIZATION_ALLOWED` 是
  `Record<AuthorizationKind, boolean>`，加类别会被类型强迫补一项（**机械保证**，不靠记得）。
- 新建 `packages/core/src/authorization/session-grants.ts`（**纯内存、不落盘**，`scope: 'session'`）：
  `has(name)` / `grant(name, meta)` / `revoke(name, meta)` / `snapshot()`。判定与写入都调 S-01 的
  `evaluateAuthorization` / `authorize` ——**同一语义只有一张表**。
- **查询点**：policy 的 ask 收口函数（决策 1 的局部函数），命中 ⇒ 直接 `{kind:'allow', input}`，
  不再问。**`plan` 只读约束与交互式终端那两档不查**（它们本来就是 `once` 档）——
  plan 是**更强的临时约束**，不该被一个先前的一般性授权掀翻。
- **写入点**：`ask-channel.ts` 的 `settle()` —— 应答的 `optionId` 解析成 `effect`，
  `effect.kind === 'allow-session'` ⇒ `grants.grant(toolName)`。
- **可枚举 / 可撤销**（S-01 立下的两条规矩，这里必须同样成立）：
  - 枚举：`grants.snapshot()`（账本）+ **事件日志**（`ask/answered` 带 `optionId` —— 「谁在什么时候
    批了哪个工具的会话授权」在 `/events` 里看得见，同 `spec/ask-channel.md` 决策 1 的口径）；
  - 撤销：`grants.revoke(name)`，经 **`GET /grants` + `POST /grants/revoke`**（server）与
    UI 上的一行「本会话已允许」列表到达用户。**授予撤不掉就不是授权**（S-01 的原话）。
    会话账本只在**跑着的那个进程**里有意义，所以这两个端点挂在**运行中通道**上
    （同 `/answer` 的取法：`channels.get(sessionFile)`）。

**如实记的边界**：`tool:<名字>` 是**按工具整体**的授予——批了 `bash` 的会话授权，之后**所有**
命中 ask 的 bash 都不再问（含 `ask.commands` 命中的那类）。这是**参考的语义**（有意跟它），
代价是比「只批这一条命令」宽；出口是**撤销**（UI 一行 / `POST /grants/revoke`）与会话结束。
`deny` 硬规则（禁命令 / 逃逸 cwd）**永远在 ask 之前**，授予碰不到它——这条有判据。

### 决策 4：通道与事件的形状（兼容是硬要求）

**`AskChannel`**：

```ts
askPermission(req: PermissionRequest): Promise<PermissionAnswer>   // 新（首选）
askUser(question: string): Promise<boolean>                        // 留（薄适配 ⇒ 同一份实现）
```

`askUser` 保留的理由与参考的 legacy 投影同源：**旧装配方（CLI readline / 既有测试 / 脚本）
回的是「一次允许」的原文**——把它当会话语义用就是**一个名不副实的按钮**。所以
**`askUser` 这条路上永远不做会话授予**（哪怕 policy 的选项里有 `allow-session`），
与参考「两种策略在 legacy 上都裁成 `no-always-allow`」是同一条纪律。

**事件（`packages/core/src/session/event/schema.ts`）**：

- `ask/requested`：`options` 的**含义**从「结构化提问的候选」扩到「两档都用」，
  且 permission 档的选项是**带 `effect` 的那个形状**（判别联合，两档各自 parse）。
  加 `allowModify?: boolean`。
- `ask/answered`：加 `optionId?: string`（回的是哪个按钮）与 `modifiedInput?: unknown`
  （改后批准时**批的是什么**——审计要的就是这个）。`allow` / `answer` / `selected` / `reason` 原样不动。

**兼容**：`AskDecision` 的三个旧字段一字不改 ⇒ 既有判据与既有事件重放全部照旧；
`optionId` / `modifiedInput` 是**纯新增**（旧事件没有它们 = 「呈现方自己拼的一次允许」，
按 `allow` 处理，不猜会话语义）。

**装配侧的「显式优先」是硬要求（本轮踩到，落成判据之外的一条纪律）**：服务端**缺省**装内建结构化通道
（与 `askUser` 那条一样「缺省接管」），但**调用方显式注入了 `askUser` 时，这个结构化通道就不装**。

理由是实测踩出来的：第一版把 `askPermission` **无条件**挂上，于是调用方显式注入的 `askUser` **再也不会被调用**，
询问改为等内建通道——而它的默认超时是 **5 分钟** ⇒ `server-assembly.test.ts` 的 askUser 接缝用例从
**断言失败**变成 **30s 超时**（`Test timed out in 30000ms`）。
这不是「判据太严」，是**真的改了行为**：`opts.askUser` 的文档约定是「显式传入则覆盖（显式优先）」，
被内建通道顶掉就是违约。**覆盖不了就不装**——比装一个会顶掉接缝的东西诚实。

## 领域语言

**改后批准（modify）**：应答不是「放/不放」，而是**给一个改写后的输入**，工具用改写后的输入执行；
**改写后的输入必须重新过一遍权限判定**。
**选项由请求方给出**：一次确认该给哪几个按钮，是**发起确认的那一方**（policy）按触发原因声明的，
呈现方只负责显示与回传 `optionId`——不在呈现方猜。
**会话授予（allow-session）**：本会话内、对该**工具**整体、免这一道确认；**不落盘**，可枚举、可撤销。
_Avoid_: 把 `allow-session` 做成通用选项（`plan` 只读约束、交互式终端上就是「把一道约束永久关掉」）；
用「有没有 `modifiedInput` 字段」代替显式 `kind`；在 `askUser`（布尔旧路）上做会话授予。

## User Stories

1. 作为用户，agent 要跑一条只差一个词的命令时，我能**改一个词再放**（`modify`），
   不必拒绝再让模型重发一轮。
2. 作为用户，同一个工具在长会话里第 20 次问同一个问题时，我能点「本会话总是允许」，
   之后不再被打断；**并且我在哪儿都能看见它、能撤掉它**。
3. 作为安全审阅者，我要能回答「**这次批准到底批了什么**」——所以 `ask/answered` 上有 `optionId`
   与（改后批准时的）`modifiedInput`，一次冲突命令的批准记录里能读到**真跑的那条命令**。
4. 作为核心，`plan` 只读约束与交互式终端上**不提供**会话选项——**临时约束不许被一个按钮永久关掉**。

## Implementation Decisions

- `hooks/decision-points.ts`：ask 档加 `options?: PermissionOption[]`、`allowModify?: boolean`
  （`PermissionOption` 从 `agent/permission-options.ts` 导出，与 `PreExecuteOutcome` 同族）。
- `agent/permission-options.ts`（新）：`permissionOptionsFor(...)`（纯投影）+
  `parsePermissionAnswer(optionId, decision)`（应答 → `{effect, modifiedInput?}` 的唯一解析处）+
  `ONCE_ONLY_ASK_REASONS`（哪些触发档是 `once`）。**纯函数、不碰 IO**。
- `agent/policy.ts`：局部收口函数 `问(question, input, 触发)`，把 ~10 个 ask 生成点收成一处；
  命中会话授予且**触发档可记忆** ⇒ 直接 allow。`PolicyConfig` 加 `sessionGrants?`（可注入；
  缺省不注入 = 现状逐字不变）。
- `agent/tool-dispatch.ts`：ask 分支改成决策 2 的有界重检循环；新增参数
  `askPermission?: PermissionResponder`（放**末尾**，`askUser` 位置参数一字不动 ⇒ 零破坏）。
- `authorization/ledger.ts`：加 `tool` 类别（`AuthorizationTarget` / `authorizationKey` /
  `describeAuthorizationTarget` / `DEFAULT_AUTHORIZATION_ALLOWED` / `kindOfKey` / `targetFromKey`）。
- `authorization/session-grants.ts`（新）：会话账本的读写门（`has`/`grant`/`revoke`/`snapshot`）。
- `session/ask-channel.ts`：`askPermission()`（结构化）+ `askUser()`（薄适配，**不做会话授予**）；
  `settle()` 解析 `optionId` 并按 `effect` 落 grants；`grants()` / `revokeGrant()` 暴露给宿主。
- `session/event/schema.ts` + `session/fold.ts`：见决策 4。
- `agent/runner.ts` / `session/scheduler/scheduler.ts`：`askPermission` 透传（与 `askUser` 并存，
  优先级 `askPermission > askUser`）。
- `server/src/server.ts`：`/answer` 收 `optionId` / `modifiedInput`；新增 `GET /grants`、
  `POST /grants/revoke`（同 `/answer` 的路径门与 cookie 围栏、同 `channels.get(sessionFile)` 取通道）。
- 客户端审批条（P6 后 `packages/web/src/stream/**` 的事件渲染；此前是 `server/src/ui/page.js`，已删）：渲染**请求方给的选项**（回 `optionId`）；
  `allowModify` 时给一个可编辑输入框（改后批准）；一条「本会话已允许」列表带撤销按钮。
- `cli/src/chat.ts`：`confirm` 升级为结构化 `askPermission`（readline：`y` 放行 / `n` 拒 /
  `e` 改后批准（再读一行新输入）），`confirm` 布尔路保留。

## Testing Decisions

判据文件名与 `it` 写清「钉的是哪条性质」，★ 标最关键的几条。

1. **选项投影（纯函数）**：`packages/core/test/agent/permission-options.test.ts`
   - ★ `plan` 只读约束的 ask **不含** `allow-session`；`ask.paths` 命中的**含**（这是「选项由请求方
     给出」的真语义——形状来自参考 `permission-options.ts:37-102` 的三档）；
   - ★ 交互式终端（`interactiveShell`）**不含** `allow-session`（参考 `no-always-allow` 的原文理由）；
   - 每个选项都带 `effect`，且 `optionId` 与 `effect.kind` 一一对应（不出现「按钮说 A、效果是 B」）；
   - `allowModify` 缺省只对 shell 工具为真。
2. **会话授予账本**：`packages/core/test/authorization/session-grants.test.ts`
   - ★ 授予后 `has` 为真、撤销后为假；反复授予**幂等**（账本不灌满，同 S-01 口径）；
   - `snapshot()` 可枚举（`listAuthorization` 认得出 `tool:` 键、缺省行也在）；
   - ★ `tool` 类别**缺省是拒**（不注入 grants 的装配方行为逐字不变）。
3. **改后批准**：`packages/core/test/agent/permission-modify.test.ts`（真跑 tool-dispatch）
   - ★ **改写后的输入重过 policy**：把 ask 命中的命令改成**命中封禁规则**的命令 ⇒ **拒**
     （钉的是参考 `permission-flow.ts:240-255` 那条注释「修改后的输入不能沿用修改前的权限结果」）；
   - ★ 重检**仍是 ask** ⇒ **再问一轮**（不是「改了就放」）；
   - ★ 改写输入**不合 schema** ⇒ 拒，且错误文本与「模型参数错」可区分；
   - ★ **有界**：连续改写超过上限 ⇒ 拒（「改写次数超过上限」），不无限问；
   - `modify` 的放行确实**用改写后的输入执行**（真跑：执行的是改写后的命令/参数）。
4. **选项与会话授予的端到端**：`packages/core/test/session/ask-channel.test.ts`（改 + 新）
   - ★ 选 `allow-session` ⇒ 该工具**后续 ask 不再问**（policy 层直测：第二次不再产生 ask）；
   - ★ **`askUser`（布尔旧路）选了会话选项也不授予**（legacy 不许撒谎，同参考的投影纪律）；
   - ★ `plan` 只读约束下**不认**会话授予（临时约束不被掀翻）；
   - ★ **`deny` 硬规则不受授予影响**（授了 `bash` 也拦得住封禁命令）；
   - `ask/answered` 上带 `optionId` / `modifiedInput`；旧形状（无 `optionId`）照旧 parse。
5. **服务器面**：`packages/server/test/`（`/answer` 带 `optionId` 的 E2E、`/grants` 列出与撤销、
   越界/无 cookie 照旧 400/401）。
6. **回归不许破**：`permission-ask.test.ts` / `denial.test.ts` / `server-assembly.test.ts` 的既有
   判据（无通道 ⇒ fail-safe deny；`askUser` 布尔路；`ask/requested` 事件形状）**一行不改**照旧绿。

**变异（每条记退出码 + 是否 AssertionError + 还原后逐字节一致）**：至少覆盖
① 改写后不重检 policy（直接放行）⇒ 红；② 重检后仍是 ask 但「改了就放」⇒ 红；
③ 去掉改写上限 ⇒ 红；④ 会话授予写进**持久**层（`persistedLedger` 过滤失效）⇒ 红；
⑤ `plan` 档也给 `allow-session` ⇒ 红；⑥ `askUser` 旧路也授予 ⇒ 红；
⑦ 授予查询放到 deny 硬规则**之前**（授予能越过封禁）⇒ 红；⑧ 改写输入跳过 schema 校验 ⇒ 红。

**实际落定 19 条**（上列 8 条全覆盖 + 11 条自补；全部真红）。**「真红」的标准写死在脚手架里**：
退出码非 0 **且** 目标测试确实跑过 **且** 输出里有 `AssertionError` **且** 还原后逐字节一致。
两条硬要求是踩出来的：①**必须捕获 stderr**——vitest 的断言错走 stderr，只收 stdout 会让「断言失败」
一栏永远空 ⇒ 分不清「判据真红」与「进程崩了」；②**变异必须打到语义上**——让被测代码崩（如
`TypeError` → HTTP 500）不算判据抓住人（M12 第一版就是这样，已改成语义失败）。

**判据的一条自省（本轮加固）**：`permission-session-grant.test.ts` 原本用「等一个询问出现」
（`waitForPending`）表达「没批过的工具必须先问」——变异下症状退化成**超时**（是超时不是断言，在记录里
与「崩了」分不开）。已改为**可同步观测**的断言 `断言停在确认上()`：免确认时调用会当场跑完，那次 race
落到 `settled` 上就是干净的 `AssertionError`。**超时不算判据抓住人。**

## Out of Scope（附理由）

1. **项目规则档（参考的 `allow_project` / `permissionUpdates` 落规则）**：daluo 的 `bashRules` 来自
   装配输入、没有「由一次批准写回规则文件」的通道 ⇒ 那是 `G6-12` 命令策略语言化那一批。
   本片只做「一次 / 本会话 / 拒 / 改后批准」四态。
2. **`escalate`（权限升级）作为应答的一档**：daluo 已有独立通道（`agent/escalation.ts` 的
   `ProfileEscalation`，S-01 已接进账本）⇒ 不重复造。
3. **`riskLevel` 四档上 wire**：`S-03`，另一条。
4. **会话账本跨进程**：单写者边界（`spec/ask-channel.md` 决策 2 同款理由）。
5. **UI 的授权总览页**（列出全部账本对象、逐项撤销）：本片只在**审批条区域**给会话授予的
   枚举与撤销（因为那是它唯一的真消费场景）；完整总览仍是 UI 那一支的欠账。

## Further Notes

- **与 S-01 的关系**：S-01 把授权做成对象、把「会话作用域」做成真概念，但**只有一个写入方**
  （档位提升）。本片给它第二个写入方（工具确认的会话授予）⇒ 「会话作用域」不再是单点特例。
- **与 `spec/c1-permission-ask.md` 排低项的关系**：那条排低的理由原文是「不记 log、不引状态」——
  它防的是**为了一个按钮而引入一套新状态**。本片没有引新状态（用的是 S-01 的账本），
  且**记了 log**（`ask/answered` 带 `optionId`）。条件变了，结论跟着变。
- **有意差异（如实记）**：参考的改后批准**没有次数上限**，daluo 加了（`MAX_MODIFY_ROUNDS`）；
  参考有项目规则档，daluo 没有（见 Out of Scope）。
- **演进**：①`G6-12` 落地后，`session` 档旁边自然长出 `project` 档（选项投影加一档即可）；
  ②`S-03` 的 `riskLevel` 会把「给哪些选项」的输入从「触发档」扩到「风险档」——
  投影函数是同一处，不重写。

## 演进：`riskLevel` 四档上 wire（S-03，2026-09-24）

### Problem Statement

决策 1 把「给哪几个按钮」做成了请求方声明 + 纯函数投影，但**「这次确认有多危险」仍然只藏在
`question` 的人话文案里**——呈现方要分层（高危的确认条该长得不一样）只能**猜文案**，审计要回答
「这批批准里有没有高危的」只能全文检索。参考把风险做成**协议字段**：请求载荷带
`riskLevel: low|medium|high|critical`（`ZCode/packages/shared/src/zcode-protocol/index.ts:1390`），
**由请求方声明**，策略与 UI 按它分层；我们目前只有 program/规则匹配（`spec/compat-security.md:135`）。

同时它补投影的最后一个输入：决策 1 的「给哪些选项」只看**触发档**（`可会话记忆`/`允许改写`），
而「这个确认该不该能被一个按钮永久关掉」同样是**风险档**的函数——`critical` 的确认与 `plan` 只读
同构：给一个「本会话总是允许」就是把一道**不该被记住**的确认永久关掉。

### 参考语义（逐条取源）

| 参考语义 | 出处 |
|---|---|
| 闭集四档 `low\|medium\|high\|critical`，在**请求载荷**上 | `zcode-protocol/index.ts:930`、`:1390` |
| **请求方声明**（工具能力声明 `riskLevel`，缺省由元数据推导：只读→low、写→medium、破坏性→high） | `permission/service.ts:540-556` |
| **策略按档分层**：`critical` 恒 ask；`high` 未开 `autoApproveHighRisk` 时 ask | `permission/service.ts:465-479` |
| 「每次调用都是不同代码 ⇒ 不给 always-allow」——**确认的持久化资格由请求方裁剪** | `bootstrap/src/permission-options.ts:56-59` |
| daluo 现状：只有 program/规则匹配，「风险」只活在 `question` 文案里 | `spec/compat-security.md:135`、`agent/policy.ts` 各 ask 生成点 |

**有意不抄的**：参考把 `riskLevel` 当**判定输入**（critical 恒 ask、high 看开关）——daluo 的
ask/allow 判定是既有五步（禁命令→逃逸→DSL→ask 规则→profile gate，见 `spec/policy.md`），
本片**不改判定**，只把「已经决定要问」的那些确认的**风险档**声明出来、上 wire、分层消费。
（把 riskLevel 引进判定是另一片，且要先有结构化命令分类——`S-04` 的方向，**已于 2026-09-24 落在 `d4a7dba`**，
见 `spec/policy.md` 演进节。）

### Solution

- **闭集对齐**：`RiskLevel = 'low'|'medium'|'high'|'critical'`（逐字对齐参考，`agent/permission-options.ts`）。
- **声明点 = 既有 ask 生成点**（`agent/policy.ts` 的 `问()` 收口，**唯一一处**——与决策 1 同一条纪律）：

  | 触发 | 档 |
  |---|---|
  | 逃逸**歧义**（目录目标无法静态判定；plan 支同款） | `high` |
  | 交互式终端会话（无法逐条命令判；plan 支同款） | `high` |
  | 规则 `action='ask'` / 规则命中但 profile 非自动 / ask 子串命中 / profile 非自动放行 | `medium` |
  | `external` 工具（出网）/ 路径 ask 命中 / 文件写 profile 非自动 / plan 支非只读命令 | `medium` |

- **裸跑升一档**：请求了 OS 沙箱但本平台**无后端**（`bareRunCaveat` 非空）时，批准后是**无约束执行**
  ——这条确认批的东西与有后端时不是同一件 ⇒ 档升一级（`low→medium→high→critical`）。
  这是 `critical` **目前唯一**的生产者（禁命令/逃逸**确定**的那两档是直接 `deny`，不产生 ask）。
- **`low` 当前无生产者**（如实记）：只读确认不产生 ask（自动放行了），闭集保留它是为了与参考的
  wire 闭集逐字对齐——留着它，未来接入的工具能力声明（参考 `:540` 那条路）才有处可落。
- **消费方①（策略分层，投影函数同一处）**：`permissionOptionsFor` 的输入加 `风险档`——
  **`critical` ⇒ 砍掉 `allow-session`**（即使 `可会话记忆: true`）。于是「critical 的确认**机械地**
  不可能制造会话授予」（不是靠执行侧记得），与「plan 只读不发会话档」同一条保证、同一个落点。
- **消费方②（UI 分层）**：审批条按 `riskLevel` 分层呈现（`#ask` 的 `data-risk` + 徽章：
  低/中/高/严重）——高危确认**长得不一样**，不再靠用户从文案里读出来。
- **wire 链路**（五段全带，只增不改）：`PreExecuteOutcome.ask`（`hooks/decision-points.ts`）→
  `AskRound`（`tool-dispatch.ts`）→ `PermissionRequest`（`session/ask-channel.ts`）→
  `ask/requested` 事件（`event/schema.ts`：`riskLevel?: RiskLevel`，kind=permission 时有意义）→
  fold 的 `AskRequest`（pending 重放不丢档）。
- **`askUser` 旧布尔路不带档**（与决策 4 的 legacy 纪律同源）：那条路没有选项可解析，
  给它发明一个档就是名不副实的字段。

### 边界（如实记未覆盖）

- **会话授予是按工具记的**（`tool:<名字>`）：一个 `medium` 确认给出的授予，会静默**同工具**后续的
  `high` 确认（既有语义，本片不改）。但 `critical` **自身**不会制造授予（投影砍档 ⇒ 机械保证），
  且授予**读门**要不要按档分层（如 `high` 以上不吃授予）是另一片——改它要先回答「授予的粒度
  该不该细到命令」，那是 `G6-12` 的方向。
- **不改 ask/allow 判定**（见「有意不抄的」）：本片所有 `medium`/`high` 的 ask 在片前也是 ask，
  行为差只有两处——`critical` 的选项少了会话档、UI 分层。
- **`low` 无生产者**（见上）：四档闭集里它目前是「协议对齐的预留位」，不是漏配。
- **插件 policy（第三方 `PreExecuteOutcome`）可以不给档**：dispatch 侧的回落投影照旧
  （`可会话记忆: false` 那套最保守选项），档缺省时 UI 按无徽章呈现——**不替请求方发明风险档**，
  与「不替请求方发明会话语义」同一条纪律。

### Testing Decisions

判据钉在**真被消费的数据**上：policy 的 `PreExecuteOutcome`（dispatch 的真输入）、真 `EventLog`
里的 `ask/requested`、投影返回的选项表、页面资源里的分层渲染。

- **声明与升档**：真 `createPolicy` 逐触发点喂样本（逃逸歧义 / 规则 ask / ask 子串 / profile 非自动 /
  external / 路径 ask / 文件写 / 终端会话 / plan 各支），断言 `outcome.riskLevel`；同一触发在
  「有后端 / 无后端」下差一档（裸跑升档）。**判据表就是上面那张声明表的机械对账**。
- **上 wire**：真 `AgentRunner` + 脚本化 `LlmClient` + 内建 ask 通道，触发一次 ask ⇒
  `EventLog.restore(file).snapshot()` 里的 `ask/requested` 带 `riskLevel`（不手写事件）。
- **投影砍档**：`critical` ⇒ 选项表无 `allow-session`（即使输入 `可会话记忆: true`）；
  `high` 及以下照旧（正例对照，防「一律砍光」）。
- **UI 分层**：页面资源含 `data-risk` 与徽章渲染（`packages/server/test/ui.test.ts` 既有形态）。
- **兼容**：无 `riskLevel` 的旧 `ask/requested` 事件照旧 parse（字段 optional）；
  `kind='question'` 的 ask 不带档。

**契约影响**：`PreExecuteOutcome` 的 ask 变体、`PermissionRequest`、`ask/requested`、fold `AskRequest`
各加一个 **optional** 字段（纯新增，旧事件/旧调用方照旧）；`permissionOptionsFor` 的输入加 `风险档`
（缺省不砍任何档——**没声明风险就不裁剪**，与「不发明风险档」同源）。

### 续：请求的**来源**（`S-06`，2026-09-24）

`ask/requested` 再添一个可选字段 **`origin`**（哪个子代理 / 哪个 workflow node / 哪个团队成员发起的）。
它同时修掉一条**实测缺口**：子代理此前**根本没有权限通道**（命中 `ask` 静默 fail-safe 拒）。
口径见 **`spec/permission-provenance.md`** —— 本文档的「决策 1（选项由请求方给出）」在那边推广为
「**来源也由请求方声明**」：通道只负责**如实落盘**，不替请求方发明来源（与 `riskLevel` 同一口径）。

---

# 演进（2026-10-14 第 92 批）：工具风险分级的现状核对（`G2-50`，只读收口）

上游那句是「工具风险分级（low/medium/high × 自主级别）」。**核对的结论：这一条本仓已经落地**，
只是没有一个叫「风险分级」的模块名 —— 它的形状是**请求方在 ask 那一刻声明风险档**：

| 上游的意图 | 本仓的落点（证据） |
|---|---|
| 风险分档 | `RiskLevel = 'low' \| 'medium' \| 'high' \| 'critical'`（`agent/permission-options.ts:28`），**逐字对齐**参考的 wire 枚举 |
| 请求方声明 | `policy.ts` 的**每一个** ask 分支都给了档：bash 非只读安全命令 ⇒ `medium`，目录目标判不出 / 终端会话 ⇒ `high`；**裸跑（无沙箱）自动升一档**（`升一档(opts.风险档)`，policy.ts:268） |
| 上 wire | `ask/requested.riskLevel`（policy.ts:275）→ 事件 schema → 前端按档分层呈现 |
| × 自主级别 | 档与**档位**正交：`critical` 时**不给**「本会话总是允许」（`permissionOptionsFor`：`风险档 !== 'critical'` 才加 `allow-session`）；plan 只读支一律不给会话记忆（`可会话记忆: false`） |
| 真正的高风险审查 | 那是**另一件**：Guardian（`agent/guardian.ts`）在**高风险工具执行前**做一次只读 LLM 审查（approve/deny/review）。`TODO` 里「高风险集合是硬编码四元组」说的是它 —— 它按**工具名**判「要不要审」，不承担「给用户看几档风险」这件事 |

**如实记两处边界**：①`low` 档当前**没有生产者**（只读确认不产生 ask，自动放行了）—— 留着它是为了与
参考闭集逐字对齐；②Guardian 的高风险集合仍是硬编码（工具名 + 输入形状），要变成「按 `RiskLevel`
驱动」得先有「工具声明自己的风险」这件事（参考那边是 `permission/service.ts` 的工具能力声明），
**触发条件**：真出现「某个工具该审却没审 / 不该审却被拦」的现场时再排。

---

# 演进（2026-10-19）：危险模式 `DALUO_DANGER=1`（不挂 Guardian + 档位拉平）

## Problem Statement

真实现场（用户贴的 TUI 帧）：模型跑一条**只读**命令
（`… echo '=== TODO.md ==='; wc -l TODO.md …`），Guardian 回

```json
{"outcome":"review","reason":"命令只读且无破坏性，但会检查 .env 及备份文件的存在和元数据，需确认是否允许暴露此类敏感配置信息。"}
```

于是工具以 error 结束。**没有人被问过**——`review` 这一态（`agent/guardian.ts` 的
`createGuardianListener`：`approve → next()`、`deny → error`、`review → error`）实现成
「回一条 error 给模型」，而不是「弹给用户批」。三条后果：

1. **误报表现为卡住**：模型被告知「需人工 review」却没有人可问，只能自己绕路；用户看不到它在等谁。
2. **真 `deny` 的信号被稀释**：误报频繁时，「被拦」这件事不再说明任何问题。
3. **没有「我信这个仓库」的路**：权限档（`DALUO_PROFILE`）管的是 **policy 要不要 ask**，
   Guardian 是**另一道**（执行前的 LLM 审查），默认挂着、且没有任何开关。

顺带记清三层的归属（这是用户第一次问「怎么跳过权限确认」时最容易混的地方）：

| 层 | 管什么 | 开关 |
|---|---|---|
| 目录信任 | 项目 `.env` / skills 能不能被**读进来**（注入上下文） | `--trust`（`cli/src/trust.ts`） |
| 权限档 | policy 对副作用动作**要不要 ask** | `DALUO_PROFILE=read-only\|workspace\|danger-full`（缺省 danger-full） |
| Guardian | 高风险工具（bash/edit/write/multiedit）执行前**一次只读 LLM 审查** | 本演进新增 `DALUO_DANGER=1` |

## Solution

`DALUO_DANGER=1`（`cli/src/cli-shared.ts` 的 `dangerModeFromEnv`；`1/true/on/yes` 为开，
**缺省关**）做**两件事，缺一不可**：

1. **不挂 Guardian**（`assembleDecisionContext` 的 `guardianLlm` 缺省即「不挂」）。
2. **权限档强制 `danger-full`**。只关审查、档位却停在 `workspace` 的话，副作用动作照样会 ask——
   那是「半开」，会让用户以为开关没生效。

开启时**出声一次**（`pluginReport` 通道，缺省 stderr）：

```
⚠ 危险模式（DALUO_DANGER=1）：不挂 Guardian 审查，权限档固定 danger-full；policy 硬墙与工具校验仍在
```

与既有先例同款（`DALUO_SESSION_AUTO_TITLE` / `DALUO_PLUGINS` / `DALUO_INVARIANTS`）：
**显式 env、缺省关、生效时看得见**（`spec/plugin-system.md` 决策 7）。

**它不是「不设防」**——少掉的只有「执行前那一次 LLM 审查」。仍在的：policy 的硬墙（工作区外写、
`.git` 写、危险命令 blocklist）、工具自身的参数校验、`--trust` 的目录边界、以及 `deny` 档里那些
**根本没走 Guardian** 的拒绝（policy 的 `pre-execute` 是同步短路，Guardian 是 `tools/execute` 的外层）。

## Testing Decisions

`packages/cli/test/session-setup.test.ts` 的「危险模式（DALUO_DANGER，刀57）」三条：

1. **解析**：`1/true/on/yes`（含大小写与空格）开，`undefined`/空串/`0`/`false`/`off`/`no`/`y`/任意别的字关。
2. **缺省那道门还在**：不设 `DALUO_DANGER` 时插件汇报里有 `guardian 已装载`、`s.profile` 照
   `DALUO_PROFILE` 走、且汇报里没有「危险模式」那行。
3. **开关打开时两道一起放开**：汇报里**没有** `guardian 已装载`、`DALUO_PROFILE=read-only` 被拉平到
   `danger-full`、`escalation` 不存在（最宽档无档可升）、且**出声**（含「危险模式（DALUO_DANGER=1）」与
   「policy 硬墙」两句——后者是给用户看的边界，别让人以为什么都不设防）。

**变异验证 2/2**（实跑并已还原）：① `guardianLlm` 改回无条件挂 ⇒ 第 3 条红
（`一道门少掉了：不装 Guardian`）；② `profile` 改回只看 `DALUO_PROFILE` ⇒ 第 3 条红
（`档位被强制拉到最宽… expected 'read-only' to be 'danger-full'`）。

真帧取证：带 `DALUO_DANGER=1` 起 TUI，插件汇报是 `3 已装载`（ui/tools/policy，**没有 guardian**）、
启动行印着上面那句 ⚠，首屏卡片与状态栏正常。

## Out of Scope（附理由）

- **按工具/命令粒度的白名单**（`allow`/`deny`/`block` 三层名单，参考实现有）—— 那是 `spec/policy.md`
  的域，走它自己的演进。

> 「`review` 转成真正的人工确认」**已落地**（刀58，见下一节）。

# 演进（2026-10-19 刀58）：Guardian `review` 转成当场问人

## Problem Statement

上一节把 `review` 写成了「误报表现为卡住」，并把它排进 Out of Scope。**这一刀就是那笔账的收口**：
`review` 的本意是「拿不准，让人看一眼」，但**从实现到 UI 都没有「人」这个角色**——
`createGuardianListener` 在 `review` 分支直接 `return { kind: 'error' }`，模型收到的是一句
「需人工 review」，而用户屏上什么都没发生。

同一次会话里还有两处同型的「等待态没人接」：

| 现象 | 现场 |
|---|---|
| 权限确认看不见 | TUI 的确认走 `createConfirmChannel` 的 **readline**，而 ink 在 alternate screen 里整帧重绘 ⇒ 问题被下一帧盖掉，用户只看到「卡住」 |
| 模型提问根本发不出来 | `ask_user_question` 在 TUI **未注册**（`spec/ask-user-question.md` 决策 2 把它列为 v1 Out of Scope），模型想澄清只能猜 |

用户的原话是「他突然想到，如果他调用的是 ask question 工具，他会让我确认吗，我目前暂时没看到让我确认的问题」
——问的正是这三件事的共同点：**屏幕上有没有东西在等你按键**。

## Solution

**一处实现，两条通道**（`packages/cli/src/tui/prompt.ts` + `chrome.ts` 的 `promptView`）：

1. **`PromptBridge`**（`confirm(question) => Promise<boolean>` / `ask(q) => Promise<UserAnswer>`）
   以 **FIFO 队列**持有待答件，`useSyncExternalStore` 订阅 `current()`——React 与「React 之外发生的等待」
   之间的桥（`current()` 返回稳定引用，否则每次 render 都换对象）。
2. **提问块占输入区的位置，不顶掉消息区**：决定放不放行时要能看见模型刚说了什么、要跑的是什么。
3. **权限确认只有「允许这一次 / 拒绝」两档**。不给 `allow-session`——TUI 没有 grants 账本，
   给一个按了不生效的按钮比不给更糟（`PermissionOption` 的 `allow-session` 在 CLI 侧仍未接，见决策 3）。
4. **fail-closed 两条**：初始焦点在**「拒绝」**（弹出瞬间那一下 Enter 只能是拒绝）、`Esc` / `Ctrl+C` = 拒绝。
5. **键位照抄参考实现**（`dsh-TUI` 的 `docs/interaction.md`、`claudecode` 的 AskUserQuestion）：
   `↑↓` 移/`Space` 勾选/`Tab` 切「自己回答」/`Enter` 提交/`1…9` 直选/权限 `y`/`n`。
   同一份键位表同时服务权限与提问——两处交互面完全一样（屏上有东西等你按键），拆两套就是两份「等待态」实现。
6. **Guardian 的 `review` 走 `confirm`**：`createGuardianListener(llm, { confirm })`，
   `decisionEntries` / `assembleDecisionContext` / `cli-shared` 三层透传；**没有通道时行为逐字不变**（review → error）。

## 边界（如实记未覆盖）

- **`allow-session` / `modifiedInput` / `riskLevel` 仍未上 TUI 的确认条**：那是 `PermissionRequest` 那条
  结构化通道（本 spec 决策 1–4）与 TUI 的接线，属另一笔账；本刀只借它的**语义**（两档、fail-closed），
  不假装已经支持「总是允许」。
- **`run` / `server` / `chat` 入口不给 `guardianConfirm`**：headless 没有人可问，保持既有 error 路径
  （这条是刻意的，不是忘接）。
- **多选 + 自由文本**以前在工具层会被静默丢掉（`selected` 有值时 `answer` 被无视）。本刀一并修：
  `ask-user-question.ts` 在多选语境下把 `answer` 当**补充**写进 `用户选择：a、b（补充：…）`；
  **单选不拼**（那里的 `answer` 就是选中项本身）。

## Testing Decisions

- `packages/cli/test/tui-prompt.test.ts`（23 条，纯函数层）：默认焦点在拒绝、`Esc`/`Ctrl+C` = 拒绝、
  `y`/`n`/`1`/`2`、`↑` 到允许再 `Enter`、权限没有「自己回答」那一行（`Tab`/打字都不改游标）、
  单选/多选/自由回答、空勾选与空文本**不提交**、选项行直接打字进自由行、每行 `displayWidth ≤ 宽`、
  正文截断留 `…`、`promptHeight = rows + 2`、`promptHint` 每档不超宽且留 `Esc`、
  桥的 FIFO / 只认队首 / 不可用语义（`confirm` 恒 false、`ask` reject）/ 订阅通知。
- `packages/core/test/agent/guardian-loop.test.ts`（新增 3 条，真循环）：允许 ⇒ 文件真写；拒绝 ⇒ 未写且
  文案含「用户拒绝执行」；**无通道 ⇒ 没有人被问**（`被问` 为空）+ 仍是老 error。
- 真 pty e2e 两条（`tui-interactive-e2e.test.ts`）：★ 确认条上屏 → `y` → **命令真跑**（输出行前缀
  `│ GUARD-OK`，不是裸 `GUARD-OK`：工具行的命令文本里也有那串字，粗断言会把「还没跑」判成「跑了」）；
  ★ `ask_user_question` 提问块上屏 → 按键 → **模型真收到答案**（从 mock 侧记录的请求体取事实）。

**变异验证 3/3**（实跑并已还原）：

1. 初始焦点改成「允许」 ⇒ `tui-prompt.test.ts` 3 条红（含「弹出瞬间那一下 Enter 只能是拒绝」）。
2. `Esc` 改成不提交（`return { state: s }`）⇒ 2 条红（权限 fail-closed 与「取消 = 空回答」）。
3. `cli-shared.ts` 不传 `guardianConfirm` ⇒ e2e 的 guardian 那条红（等不到确认条 40s）。

**一次假绿的现场（记录在案）**：e2e 第一版报了「确认条等不到」，诊断脚本显示审查请求**确实发出了**、
mock 也回 `review`，但工具一路放行。真因是 `mock-llm.mjs` 里有一条**更早的通用兜底**：
`body.includes('outcome') && body.includes('approve|deny|review')` ⇒ 恒回 `{"outcome":"approve"}`，
把 `guardian-review` 这个 mode 应答掉了。它不是产品 bug，但它**长得完全像**「Guardian 没挂上」——
修完 mock 后同一条判据立刻红转绿。兜底分支现在显式排除该 mode，并把这个陷阱写在注释里。

## 真帧（110×32，真 pty）

```
  ● 先跑一条只读命令。

  ◌ bash echo GUARD-OK
  ╭────────────────────────────────────────────────────────────╮
  │ 需要你确认                                                 │
  │ 要执行：echo GUARD-OK                                      │
  │ Guardian 的疑虑：会读 .env 的元数据                        │
  │                                                            │
  │   1. 允许这一次  执行这次调用（仅这次）                    │
  │ ❯ 2. 拒绝  不执行，把「用户拒绝」回给模型                  │
  ╰────────────────────────────────────────────────────────────╯
  ↑↓ 选择 · Enter 确认 · y 允许 · n 拒绝 · Esc 拒绝
```

> 框里前两行是**刀61** 改后的样子：改前第二行是 `工具 bash 需要你拍板：`（只有工具名），第三行是审查模型
> 那句自然语言。现在第一行从**调用入参**取事实（`要执行：<命令>`），模型的疑虑退到末行。理由见本文件
> 末尾「演进：确认条的问句要有对象」。

按 `y` 之后同一屏变成 `✓ bash echo GUARD-OK / │ [耗时 0.2s] / │ GUARD-OK` + `● 工具跑完了。`
（确认之前那行是 `◌`，且没有任何输出行——判据测的正是这个差别）。提问块同款边框，标题是
`模型在问你`，选项带 `1. pnpm  快、省磁盘` 与末行 `自己回答…`。

## 演进：确认条的问句要有**对象**（刀61，2026-10-19）

### 现场

用户贴了一张确认条截图，上面只有一行：

```
执行项目自定义 npm 脚本可能运行任意代码或产生副作用，需确认这些脚本的具体内容。
```

配的原话是「这种东西是根据项目，根据场景展示问题，**你不能写死**，客户都不知道什么问题」。

### 归因（先把事实说清）

**这句话不是仓里的常量**——全仓 grep 不到它，它是审查模型（Guardian 的 LLM）每次现生成的 `reasoning`。
证据不只是「搜不到」：`.scratch/daluo-self-review/accept-logs` 里同一条 `node ./check.mjs` 被 review 了两次，
两次给的是**两句话**（`执行未审查的 Node 脚本可能运行任意代码…` / `运行未知的本地 Node 脚本…`）。
所以「写死」这个判断本身不成立，但**用户的感受完全成立，而且指向一个真缺陷**：

> 确认条的主体是**模型生成的一整句自然语言**，里面**没有核对对象**——哪个命令、哪个文件、哪个脚本、它会跑什么。
> 用户被要求回答一个没有对象的问句，只能闭眼按 y（或按 n 把正事挡掉）。

改前的问句是：

```
工具 bash 需要你拍板：
<审查模型的 reason>
```

`bash` 是工具名，不是对象；剩下的全是模型的话。

### Solution：事实在前，疑虑在后

确认问句改成**两段**，各由不同来源：

| 段 | 来源 | 例 |
|---|---|---|
| 动作事实 | **调用入参**（`guardian.ts` 的 `动作要点`） | `要执行：npm run build` / `要写文件：src/a.ts` / `要改文件：src/a.ts（3 处）` |
| 项目事实 | 该项目的 `package.json` 的 `scripts`（`npmScriptBody`） | `脚本「build」在 package.json 里是：rm -rf dist && tsc` |
| 疑虑 | 审查模型的 `reasoning`（原样，但退到末行） | `Guardian 的疑虑：执行项目自定义 npm 脚本…` |

第二条是「**根据项目**」那半句话的落点：`npm run build` 这四个字对用户没有信息量，真正的动作写在项目里。
读不到 / 没这个脚本 / JSON 坏了 ⇒ **只印一行**（宁可少一行，不可编一行）。

识别的命令形状：`npm|pnpm|bun run X`、`npm test|start|stop|restart`（生命周期简写）、`yarn X` / `yarn run X`；
前置 `FOO=1` 赋值与带路径的程序名（`/usr/local/bin/npm`）都忍。**不判安全**——它只负责「说清是什么」。

同一刀里补的同类缺口：`policy.ts` 两处「目录目标无法静态判定，需确认」原来**不写是哪条命令**
（用户同样不知道在问什么），现在都带上 `bash 命令「<command>」`。

### Testing 判据

- `packages/core/test/agent/guardian-action-facts.test.ts`（新增 24 条，纯函数 + 真临时 `package.json`）：
  `npmScriptOf` 十种命令形状认出脚本名、五种不像的回到 `undefined`；`npmScriptBody` 查得到/查不到/
  没 cwd/JSON 坏/空白体；`动作要点` 的 bash 两行（含项目正文）、查不到只一行、多行压成一行、
  超长截断留 `…`、写/改/多处、入参里没有 command 也照实说。
- `guardian-loop.test.ts` 那条判据跟着改：第一行必须**逐字**等于 `要写文件：<TARGET>`（对象，不是工具名），
  且 `Guardian 的疑虑：…` 在问句里。
- 真 pty e2e：确认条上出现 `要执行：echo GUARD-OK` 与 `Guardian 的疑虑`（改前断言的是 `工具 bash 需要你拍板`）。

**变异验证 2/2**（实跑并已还原）：① `动作要点` 的 bash 分支不去查 `package.json` ⇒ 2 条红（项目正文那行没了）；
② 问句退回 `工具 ${toolName} 需要你拍板：` ⇒ e2e 那条红（屏上找不到 `要执行：`）。

### 真帧（110×32，真 pty，改后）

```
  ❯ 看看待办

  ● 先跑一条只读命令。

  ◌ bash echo GUARD-OK
  ╭──────────────────────────────────────────────────────────────────────────────────────────────╮
  │ 需要你确认                                                                                   │
  │ 要执行：echo GUARD-OK                                                                        │
  │ Guardian 的疑虑：会读 .env 的元数据                                                          │
  │                                                                                              │
  │   1. 允许这一次  执行这次调用（仅这次）                                                      │
  │ ❯ 2. 拒绝  不执行，把「用户拒绝」回给模型                                                    │
  ╰──────────────────────────────────────────────────────────────────────────────────────────────╯
  ↑↓ 选择 · Enter 确认 · y 允许 · n 拒绝 · Esc 拒绝
```

### 边界（如实记未覆盖）

- **`edit` / `multiedit` 只点出文件与处数，不印 diff**：确认条正文上限 4 行（矮终端 2–3 行），
  塞 diff 会把对象挤掉。真要看内容有工具卡正文（`Ctrl+O`）。
- **`npm run X` 之外的间接动作不追**（`make`、`just`、`sh build.sh` 里的内容）：那要按各自的文件格式解析，
  本刀只做「包管理器的 scripts」这一种有标准位置的事实。
- **模型那句疑虑仍可能出现错/含糊**：本刀没有把它换掉，只把它降级成「补充」。真要与对象**一样可靠**，
  需要审查请求带上更多上下文（工具结果的读集合、git 状态），那是审查面的事，不是文案的事。
- **策略侧的 ask 文案分散在 policy 的十几个分支里**：这一刀只补了缺命令的两处，没有做「统一从入参
  装配问句」的重构（那要改 `AskRound` 的形状）。

# 演进（2026-10-19 刀62）：危险模式可以在运行中开关（`/danger`）

## Problem Statement

刀57 把危险模式做成了**启动期装配决定**（`DALUO_DANGER=1` ⇒ 不挂 Guardian + 档位钉 `danger-full`）。
用户这一轮的问法是一句反问：「可以在tui里改吗」。那句反问指出的缺口是：**「这一轮我信它」是一个
运行中的判断**，而它被一个环境变量卡在进程启动那一刻——要关掉审查只能退出重开、或者另起一个会话。

## Solution

**不摘 listener，让它现问一次**。装配期挂上去的 listener 摘不掉（`ctx.on` 只加不减），
所以运行中开关做成 `createGuardianListener(llm, { confirm, enabled })` 的 `enabled?: () => boolean`：
每个高风险动作进来先问一句「现在要审吗」，关着就 `next()` 放行。

为什么是「绕过」而不是「假装没挂」（这是本刀唯一一处设计取舍）：插件汇报与 `/status` 都还会说
guardian 装着——**审查代码确实还在，只是不跑**。说成「没挂」会让用户以为下次还要再装一遍，
而真相是「本会话被一个开关按住了」。

档位侧：`profile` 原来是常量、`esc` 本来就是可变的 ⇒ 加 `getProfile()`（危险 ⇒ `danger-full`，
否则现读 `esc`）交给 `assembleDecisionContext`；`setDanger` 只改一个进程内布尔，下一个动作立刻生效。

| 动作 | 要不要问人 | 说什么 |
|---|---|---|
| `/danger`（开） | **要**（确认条，焦点在「保持现状」） | 绕过什么、钉哪一档、**还留着什么**（policy 硬墙 + 工具校验）、**只影响本会话** |
| `/danger`（关） | 不问 | 回到 `DALUO_PROFILE` 那份档位 |
| 已经是要去的那一档 | 不问 | 说清「已经是开/关了」，并给出改它的命令 |

确认条的**选项文案按场景覆盖**：缺省那两句（`允许这一次` / `执行这次调用`）是给工具调用写的，
摆在一条**开关**的确认条上是答非所问（刀61 那条「问句要有对象」的同型毛病）。`confirm(question, 确认选项?)`
只换文案，**位置语义不动**（`[0]` 允许 / `[1]` 拒绝，见 `prompt.ts` 的 `选()`）——权限那条路一个字不动。

看得见：状态栏**必留**段最前面 `⚠ 危险`（窄终端丢的是可选段，这个记号丢不掉）；`/status` 多一行
`危险模式 开（本会话）：Guardian 审查被绕过，权限档固定 danger-full；policy 硬墙与工具校验仍在`。

## Testing Decisions

- `packages/core/test/agent/guardian.test.ts`：`enabled` 恒 false ⇒ **LLM 请求数为 0**（自建计数 `fetchMock`；
  「没调 LLM」只能靠请求次数证明，不能靠「结果对不对」——结果对也可能是审完照跑）；可变开关先关后开 ⇒ 先 success 后 error。
- `packages/core/test/agent/guardian-loop.test.ts`：真装配 + 真 runner，`guardianEnabled: () => false` ⇒ 一次审查都没有、文件**真写了**。
- `packages/cli/test/session-setup.test.ts`：`read-only` → `setDanger(true)` → `danger-full` → `setDanger(false)` → `read-only`（档位跟着拨，不用重装配）。
- `packages/cli/test/tui-prompt.test.ts`：选项可覆盖；不覆盖时缺省两句一个字不变。
- `packages/cli/test/tui-status-bar.test.ts` / `tui-sessions.test.ts`：记号进必留、摆在最前、窄终端仍在、关着不占一个字；面板那一行有值且说清范围。
- 真 pty e2e 一条：确认条（三件事 + 选项文案）→ `y` → 状态栏记号 → `/status` 行 → `/danger` 关回来 → 记号消失。

**变异验证 4/4**（实跑并已还原）：① `enabled` 忽略 ⇒ 3 条红；② 开不弹确认 ⇒ e2e 红（`等不到「确认条上屏」`）；
③ 选项文案不覆盖 ⇒ e2e 红；④ `⚠ 危险` 挪进可选段 ⇒ 状态栏判据红。

### 真帧（110×34，真 pty）

```
╭────────────────────────────────────────────────────────────────────────────────────────────╮
│ 需要你确认                                                                                 │
│ 开启危险模式：Guardian 审查被绕过、权限档固定 danger-full？                                │
│ 只影响本会话（退出即恢复）；policy 硬墙与工具校验仍在                                      │
│                                                                                            │
│   1. 开启危险模式  本会话内绕过 Guardian 审查，档位固定 danger-full                        │
│ ❯ 2. 保持现状  不开，审查与档位都不动                                                      │
╰────────────────────────────────────────────────────────────────────────────────────────────╯
```

按 `y` 之后：消息区 `⚠ 危险模式已开启（本会话）：…`，状态栏 `⚠ 危险 · m · 空闲 · plan auto · ↑0 ↓0 tok`；
再 `/danger` ⇒ `危险模式已关闭：Guardian 恢复审查，权限档回到环境里那份（DALUO_PROFILE）`，状态栏记号消失。

## Out of Scope（附理由）

- **不写设置**：退出即恢复 `DALUO_DANGER` 那份。「永久关掉」该是一次显式的启动决定（同刀57 的
  「显式 env、缺省关」），不该被某个命令悄悄做进配置。
- **不加中间档**（`allow-session` / 按工具白名单）：档位仍只有 `danger-full` 一档，粒度的活归 `spec/policy.md`。
- **headless 开不起来**：没有确认通道 ⇒ `confirm` 恒 false，`/danger` 只在 TUI/chat 这类有 UI 的入口存在。

---

## 演进（2026-10-19 刀64）：显式加只读根（`/allow-dir`）

**Problem**：真实现场是模型读一个**兄弟仓**的绝对路径，屏上回一句「仍被拒（路径在允许工作目录之外）」——
用户就坐在同一个终端里，却没有任何一条命令能当场把那个目录加进来：能"读工作目录之外"的只有
`DALUO_SKILL_ROOTS`（环境变量、要重启），而**用户自己说了算的那一份**根本不存在。
上游两家都有：claudecode 的 `/add-dir`（`additionalDirectories`）、opencode 的 `external_directory` 权限项。

**Solution**：`policy` 的双根（`cwd` + `readOnlyRoots`）早就在（R16/刀60 的跨根读 ask 也早就在），
缺的只是**用户级的那一份来源**与一条命令。

| 环节 | 落点 | 关键决定 |
|---|---|---|
| 持久来源 | 设置键 `permission.readRoots`（`string[]`，绝对路径，用户级跨项目） | 与 `authorizations` 同族：**用户偏好类**，不是项目配置（项目里写不了自己的越权） |
| 合并 | `cli-shared.setupSession` 把 技能根 + 设置那份 + 本会话加的合成**一个可变数组** | 一份数组、一个引用：`createPolicy` 每次 dispatch 现读 `config.readOnlyRoots` ⇒ 推进去**下一次调用即生效**，不必重装配/重启 |
| 命令 | `/allow-dir [<绝对路径>] [--save]` | 无参列现状（空态也给用法）；`--save` 写设置并把**文件名**回执出来 |
| 校验 | 绝对路径 / 存在 / 是目录 | 三种错误分别如实报（坏输入不许静默成功），失败**不留下半个条目** |
| 边界 | **只加读** | 写工具的可及根仍只有 `cwd`（`policy.ts` 那条 `!只读工具` 分界），回执必须把这句话说出来 |

**三条纪律**
① **只加读**要写在回执里——否则用户会以为"加了目录 = 它能改那儿了"，那是一次真实的越权误解；
② **不问确认**（与 `/danger` 相反）：这条命令**本身就是用户的授权动作**（路径是用户自己打的）。
确认条留给"模型请求、用户没主动要"的那些动作；在用户自己打的命令上再问一遍只是摩擦；
③ **`--save` 的落点要如实说**（写进 `permission.readRoots` 是跨项目**永久**的）：与 `/theme`/`/vim`
同一个出口——写立刻生效 + 回执给出文件路径，撤回方式（编辑那个文件）也一并说。

**一处踩坑（判据当场抓到，值得记）**：第一版把 `readOnlyRoots` 写成条件展开
（`...(可读根.length > 0 ? { readOnlyRoots: 可读根 } : {})`）——装配时为空 ⇒ policy 的 config 里
**连字段都没有**，之后往数组里推什么都看不见，于是"加了目录仍然问"。修法是**空数组也传**：
`readOnlyRoots: 可读根`。这正是"可变数组 + 现读"这套设计的代价（引用必须一路到底）。

**Testing Decisions**
- `packages/cli/test/session-setup.test.ts`（4 条）：★加之前跨根读要问（问句含「工作目录之外」与那条绝对路径），
  加之后**同一个读真放行且不再问**，**真跑一次写**仍旧硬墙（文件一个字节都没写）；
  路径三种错误如实且列表不动；`--save` 写进 `permission.readRoots` 且**下一个会话起手就带着它**；
  技能根与设置那份合并进同一份列表。
- 真 pty e2e 一条（`tui-interactive-e2e.test.ts`）：无参空态（含用法）→ 路径不存在 → 相对路径被拒 →
  加成功（回执含"只加读"与"重启即消失"）→ 再列看得见 → `--save` 回执含 `permission.readRoots` 且盘上有值。

**变异验证 3/3**（实跑并已还原）：① `policy` 不认 `readOnlyRoots`（可及根只有 cwd）⇒ 真闭环红；
② 写也纳入可及根 ⇒ 真闭环红（"只加了读"那句被推翻）；③ 恢复条件展开（空数组不传）⇒ 真闭环红。

**Out of Scope（附理由）**
- **不给跨根读的确认条加第三个按钮**（「本会话允许读该目录」）：那要把目录从 ask 一路带回壳侧
  （`AskRound` 的形状得带上下文），是另一个量级的改动；今天用户打一条 `/allow-dir` 就到同一个地方。
- **不做 `/allow-dir remove`**：本会话那份随手可弃（重启即消失），持久那份改设置文件即可——
  先看是否真有人要"命令面撤销"，不为它铺一条会改动用户配置的子命令。
- **网页端不写这个键**：`/settings` 的白名单仍只有那六个界面偏好；"放宽 agent 能读哪里"是安全决定，
  不该由一个网页表单顺手改（同本文决策 5 的「权限档只读回显」）。

## 演进（2026-10-19 刀66）：用户规则表 `permission.rules` —— 「手写的那一档」

**Problem Statement**（真实现场）：同一件事每天问一遍。`npm test`、`git push`、跨根读某个兄弟仓，
每次 run 都要按一次确认条——**而我们此前没有任何地方能写「这条我批准过」**。三处表态都够不着：

| 现有表态 | 为什么够不着 |
|---|---|
| 装配期的 `ask.paths` / `ask.commands` / `bashRules` | 是**装配输入**（代码里的常量/环境），用户改不了，也无法按项目微调 |
| 确认条上的「允许这次」 | 一次性 |
| 确认条上的「本会话总是允许」（决策 3） | `session` 作用域，进程结束即失效 |

`permission-options.ts` 的头注里早就把这条如实登记成缺口（对齐参考的第三档 `allow_project` +
`permissionUpdates`，本仓记作 `G6-12`）。**本刀落的是读侧**：一张用户手写的规则表。

**Solution**

| 环节 | 落点 | 关键决定 |
|---|---|---|
| 形状 | `PermissionRule = { action: 'allow'\|'deny'; tool: string; prefix?: string }` | 两态。`ask` 不做——它已有 `ask.paths`/`ask.commands`，再加一份是同一语义两张表 |
| 匹配维度 | shell 类 = **命令 token 前缀**；路径类 = **路径前缀**；都不是 ⇒ 只认 `tool`（`*` = 任意） | 维度跟着工具的 `meta` 走（`shell` / `pathScoped`），不按工具名 if |
| 拒绝一侧 | `policy` **函数最前面** | 比任何自动放行都严（含 plan 只读、danger-full 档）——收紧是安全方向 |
| 放行一侧 | `policy` 的 **`问()` 唯一收口** | 只能把「本来要问的」变成放行，**结构性**撬不动硬墙（见取舍②） |
| 设置 | `permission.rules`（`object[]`，用户级跨项目） | 与 `permission.readRoots` 同族：用户说了算的安全决定，**不上网页 `/settings`** |
| 容错 | `解析权限规则` 逐项校验 | 坏项丢掉、好项留下（手改坏的设置不该让产品变哑，也不该整份失效） |

**四条取舍**

① **deny 优先（严者胜），不是 first-match**：first-match 让**书写顺序**决定安全语义，
而用户改顺序时不会想到这一点。同时命中时按更严的那条办。

② **放行一侧只挂在 `问()` 收口上**——于是「用户规则撬不开硬墙」不是靠各处记得，而是结构性的：
禁命令子串、逃逸判定、跨根写、凭据短名单、plan 模式的各种 `return { kind: 'deny' }` 都在
调 `问()` **之前**就返回了，规则够不着它们。同一位置还带来第二条机械保证：只有
`可会话记忆: true` 的 ask 才查规则 —— 声明「不可记忆」的两处（**plan 只读约束**、**交互式终端**）
因此天然不受规则影响，不必在这里再列一遍它们的名字。
副作用是 `ask.paths`/`ask.commands` 命中的确认**能被 allow 规则提前批准**——那是用户自己写的
「这条我批过」，正是本刀要的效果（记在这里免得将来被当成 bug 修掉）。

③ **判不准就不命中**（fail-safe，方向与「不静默降级」同源）：多段命令（`&&` `;` `|`）、重定向、
命令替换、未闭合引号（`tokenizeCommand` 判 `ok: false`）、前缀比命令长、多路径工具只覆盖一半、
**既不是 shell 也不是路径类的工具却写了 `prefix`** —— 一律当没命中。理由：放宽的成本是「不该跑的跑了」，
漏命中的成本只是「多问一句」。最后那条尤其要紧：判不了就把约束当没写，等于悄悄放大成「整个工具免问」。

④ **规则表不进账本**（S-01 的 `AuthorizationTarget` 不动）：账本管的是「对某个**对象**的决定」
（记忆/环境变量/档位/工具），而规则是**模式**。把模式塞进账本要「从键反解模式」，脆且无收益；
可枚举/可撤销因此是**编辑设置文件**（与刀64 的 `--save` 同一条路，回执照旧说清落点）。

**Testing Decisions**
- `core/test/agent/permission-rules.test.ts`（19 条，纯函数）：解析容错（坏项丢弃 / 空白剪裁 / 空 prefix 当没写）、
  shell 前缀（命中 / 非前缀不命中 / 六种判不准的写法 / 前缀比命令长 / 前缀自身歧义）、
  路径前缀（兄弟目录不算 / 相对路径按执行基点 / multiedit 只覆盖一半不命中 / 没路径不命中）、
  匹配维度（其他工具写 prefix 不命中；不写 prefix 是大锤；`*`）、优先级（deny 胜且与顺序无关；`只要` 只答一侧）、空表。
- `core/test/agent/policy-user-rules.test.ts`（13 条，真 `createPolicy`）：deny 在最前面（普通档 / danger-full / plan 只读），
  allow 在 `问()`（workspace 档文件写从 ask 变 allow；前缀粒度：`npm test` 放行而 `npm run build` 仍问），
  **三条硬墙不被撬**（跨根写 / 缺省禁命令 `mkfs` / plan 只读，后两者在变异里逐条真红）。
- `cli/test/session-setup.test.ts`（3 条，**设置 → 装配 → 真跑**）：写一条 allow 规则 ⇒ 跨根读**不再问且真读到内容**
  （对照组没规则时照问）；写一条 deny 规则 ⇒ danger-full 下也真拒（理由点出是哪条规则）、不问、文件不存在；
  手改坏的值 ⇒ 坏项丢掉、好项照常生效。
  *为什么这条链挑「跨根读」而不是「文件写」*：写被放行之后还要过 Guardian（一次真 LLM 审查），
  测试里的假 LLM 只喂给 runner ⇒ 红的会是网络不是规则。读到内容已经把整条链走完。

**变异验证 4/4**（实跑并已还原）：
① 去掉头部的 deny 判定 ⇒ 5 条红（含 CLI 那条「deny 在 danger-full 下也拦得住」）；
② 去掉 `问()` 里的 allow 判定 ⇒ 6 条红（含 CLI 的两条真跑）；
③ 优先级从 `deny 先` 改成 `allow 先` ⇒ 纯函数那条「与书写顺序无关」红；
④ 让「分词判不准」也命中 ⇒ 「多段命令 / 重定向 / 命令替换」那条红。

**Out of Scope（附理由）**
- **把一次批准写成规则**（参考的 `allow_project` 按钮）：这是**写侧**，要动 `permissionOptionsFor` 的选项闭集、
  `AskRound` 携带「将被持久化的那条规则」、通道注入落盘口、TUI 按键与回执 —— 另开一刀（刀67）。
- **`ask` 态规则**：`ask.paths` / `ask.commands` 已经能做（装配输入）；要让它也可手写，先把这两处搬进
  同一张表，那是「同一语义两张表」的清理，不该和本刀混在一起。
- **项目级规则表**（写进仓库的 `.daluo/permissions.json`）：安全边界必须是**用户级**的
  （项目里写不了自己的越权——同 `permission.readRoots` 的理由），本刀只有用户级。
- **网页端不写这个键**：`/settings` 白名单仍只有那六个界面偏好（与刀64 同一条纪律）。

## 演进（2026-10-19 刀67）：TUI 把选项表接上（`allow-session` 不再是一句空承诺）

**Problem**（缺口早被登记，一直没补）：本文决策 1 之后「这次该给哪几个按钮」由**请求方投影**
（`permissionOptionsFor`），`allow-session`（「本会话总是允许」）与账本（决策 3）也都做完了——
但那条**结构化通道只在 `daluo serve` 有呈现面**（`session/ask-channel.ts`）。CLI / TUI 走的是
legacy 布尔 `askUser`（readline 的 `[y/N]`），确认条上就两个答案。于是：

| 早就有的东西 | 在交互式入口的真实状态 |
|---|---|
| `permissionOptionsFor` 投影出的 `allow-session` | 摆不上屏（`askUser` 只回布尔，`resolvePermissionAnswer` 对布尔明写「不猜会话语义」） |
| `SessionGrants` 账本（决策 3） | 没有写入方 ⇒ 永远是空账本 |
| dispatch 的读门（`会话已授予`） | 命不中任何东西 ⇒ 每次照样问 |

`spec/policy.md` 里那句「TUI 只给两档，所以 `可会话记忆: true` 读不出效果」就是这件事的如实登记。
本刀把这条链接上：**TUI 的权限确认改走选项表**。

**Solution**

| 环节 | 落点 | 关键决定 |
|---|---|---|
| 记账实例 | `cli-shared.setupSession` 建一份 `createSessionGrants()` | 建在**装配层**而不是各入口：两处各建一份 ⇒「批了只写进其中一份、判定看另一份」，按钮变成空承诺 |
| 读门 | `runOpts.sessionGrants` → `RunInput.sessionGrants` → dispatch 的 `会话已授予` | 既有链路，一个字没改（`allow-session` 在 `pre.options` 里才可能命中，见 `tool-dispatch.ts`） |
| 写门 | `tui/session.ts` 在 `buildSession` 包一层 `askPermission` | 谁**拿到答案**谁记账（与 server 的 `ask-channel` 同一条规则）——dispatch/policy 都不知道用户点了哪个按钮 |
| 呈现 | `prompt.ts` 的 `askPermission` 桥 + `权限候选(request)` | 请求方给的选项**原样摆出**，只丢 `modify`（见取舍②） |
| 语义 | `PromptReply = { kind:'permission'; optionId }` | 按 **id** 取义，不按位置、不按文案 |

**四条取舍**

① **按 id 取义，同时修掉一个真实误触面**：改前确认条按**位置**取义（`[0]`=允许 / `[1]`=拒绝），
`y`/`n` 也按位置找。多出第三档之后，位置不再承载语义——不修的话 `2`（第二项）= 一次会话授予，
而 `n`（原「第二项」）会**放行并记下「本会话总是允许」**。所以：`y`/`n` 改成按 id
`findIndex`（`allow-once` / `deny`），初始游标改成**末位**（拒绝恒在末位，见 `permissionOptionsFor`），
没有 id 的候选当**拒绝**收（fail-closed）。这也是 `PromptOption.id` 变成必需语义字段的原因。

② **`modify`（改后批准）不呈现**：它要求用户把输入改掉再批——TUI 的确认条没有编辑输入的位置
（把模型给的 JSON 打进输入区再回填是一整套编辑器功能）。丢它不影响别的档：请求方给的其余选项照摆。
真正的门外汉风险为零：`askPermission` 拿到的应答仍按 `effect.kind` 映射（`modify` ⇒ deny），
不认识的一律 deny。

③ **只有面板可用时才接管**：`提问?.可用` 为假（`tuiOnce` / 非 TTY）⇒ 递 `undefined`，
dispatch 落回 `askUser`——那条路**永不做会话授予**（`ask-channel.ts` 的同一条纪律）。

④ **纯内存、不落盘**：`SessionGrants` 是 `scope: 'session'`，进程结束即失效（决策 3 已定）。
「持久」那一档是要**写进设置**的另一件事，见 Out of Scope。

**Testing Decisions**
- 真 pty e2e 一条（`cli/test/tui-interactive-e2e.test.ts`）：`read-only` 档起会话，模型连调两次 bash
  （`mock-llm.mjs` 新增 `tool-twice`）⇒ 确认条上**三档都在**（`允许一次` / `本会话总是允许` / `拒绝`）、
  默认焦点在末位「拒绝」、`modify` 没被摆上来；按 `2` 之后第一条跑出 `PERM-1-DONE`，
  **第二条不再问**直接跑出 `PERM-2-DONE`——判据全程**只按了一次键**，若第二次还问，那个输出永远等不到。
  *为什么用 `read-only` 档 + `awk`*：`danger-full` 下 bash 一律自动放行；`workspace` 下「白名单之外」是否
  自动放行取决于**本机沙箱后端**（`enableBashSandbox && hasActiveSandbox()`，mac 的 seatbelt 探针是通的
  ⇒ 这台机器上 `awk` 也自动放行，判据第一版就是这么红的：两条命令一声不响全跑了）。`echo` 在
  `SAFE_READONLY_PROGRAMS` 里、任何低档都自动放行，故用 `awk`。
- 单测（`cli/test/tui-prompt.test.ts`，+8 条）：三档初始游标 = 末位且 Enter ⇒ deny；`n` ⇒ deny、
  `y` ⇒ allow-once（本刀修的那个误触面）；数字 `2` ⇒ allow-session、`3` ⇒ deny；无 id ⇒ deny；
  桥层三档透传（标题是工具名）、`modify` 被过滤、未知 id / 只剩 `modify` / 通道不可用 ⇒ deny。

**变异验证 3/3**（实跑并已还原）：
① 摘掉 `askPermission`（退回布尔确认）⇒ e2e 红在「第二档不在屏上」；
② 断开 `runOpts.sessionGrants`（读门）⇒ e2e 红在「第二条不再问就跑了」（第二次还在等按键）；
③ 初始游标改回第一项 ⇒ e2e 红在「默认焦点在拒绝上」。

**Out of Scope（附理由）**
- **`allow-persist`（把这次批准写成 `permission.rules` 里的一条）**：那是**写侧**，要动 `permissionOptionsFor`
  的选项闭集、`AskRound` / `PreExecuteOutcome` 携带「将被持久化的那条规则」、通道注入落盘口、
  写设置并让 policy 那份数组**即时生效**——另开一刀（刀67b）。
- **账本的总览/撤销端点**（`GET /grants`、`POST /grants/revoke`）的 TUI 面：端点早就在，TUI 里没有
  「看本会话批过什么」的面板。会话作用域随手可弃（重启即消失），先记录，不铺。
- **`modify` 的呈现**：见取舍②。

## 演进（2026-10-20 刀67b）：`allow-persist` —— 把一次批准写成规则

**Problem**：刀67 让 TUI 摆出了选项表，第三档却是**缺口**——`permission.rules`（刀66）早就能读、
`/allow-dir --save` 早就能往 `permission.readRoots` 里写，但**用户点一下按钮就把这次批准写成规则**这条路没有。
于是同一件事的两种代价都不合手：会话授予（刀67）重启即失效，下次再问一遍；手写规则要开编辑器、
还得记住 `{action, tool, prefix}` 的形状和前缀语义。**"这条命令以后别再问我"** 是交互式使用里最高频的
一次决定，此前只能落在这两端之间。

**Solution**：加第四档 `allow-persist`（屏上文案「总是允许（写进设置）」），规则**由请求方预置在选项的
`effect` 里**，通道只负责把它交给宿主的落盘口。

| 环节 | 落点 | 关键决定 |
|---|---|---|
| 选项闭集 | `PermissionOptionId` 加 `allow-persist`，`PermissionEffect` 加 `{ kind:'allow-persist'; rule }` | 规则**随选项走**，呈现方不推导：屏幕上写「总是允许 ← `bash` `npm test`」的那条，和真被写进去的必须是同一条 |
| 谁算规则 | `policy` 的 `问()` 多一个 `持久规则?`，投影时转进 `permissionOptionsFor({ 持久规则 })` | **只有 policy 知道这次的事实**（bash 的命令前缀、跨根读的目录）。呈现方拿不到 `exec` 也就无从算 |
| 算不出来就不给 | `PermissionOptionInput.持久规则?: PermissionRule`（存在性即开关） | 「说不清这条规则的范围」就**不给这一档**——摆个按钮却写出一条宽得离谱的规则，比不给更糟 |
| 装配声明 | `PolicyConfig.可持久化规则?: boolean` | 选项上屏即承诺 ⇒ 宿主必须真能落盘。CLI/TUI 开；`daluo serve` 的 `/settings` 白名单刻意不含 `permission.rules` ⇒ 不开，那条路上**根本不会出现**这个按钮 |
| 落盘 | `SessionSetup.persistPermissionRule`（`cli-shared`）+ `ask-channel.persistRule?` 口 | core 不碰用户配置：设置文件在哪、写不写得进去是**宿主**的事 |
| 即时生效 | 先把规则 push 进 policy 那份**同一个数组**，再写盘 | 与 `/allow-dir --save` 同一条路：写只写盘的话，本会话后续调用还得再问一遍（用户刚点了「以后不问了」） |
| 收尾 | dispatch 里 `allow` / `allow-session` / `allow-persist` 一律「只放这一次」 | 执行侧不记状态——持久化的效果下一次由 `命中权限规则` 读出来 |

**五条取舍**

① **bash 的规则是「整条命令」而不是首词 program**：`npm test` 与 `npm install left-pad` 的首词都是 `npm`，
按首词写等于**顺手把整个包管理器放开了**（装包、跑任意脚本）。用户点的按钮说的是「这条」，规则范围就得是这条。
跨根读用**目录**（`dirname`）而不是单文件：模型读兄弟仓从不止一份文件，按文件记会让用户连点十次。

② **落盘失败 ⇒ deny + 一句人话，不静默降级成「只放这一次」**：按钮上写的是「总是允许」，做不到就如实说。
静默降级最坏：用户以为下次不问，下次又被问，还不知为什么。这句话经 dispatch 落进**工具结果**
（消息区 + 模型都看得见），并给出备选两档（「允许一次」/「本会话总是允许」）——用户知道下一步能点什么。
为了让这个分支可被测，`落实持久应答` 抽成导出函数（不必为测一个 catch 去起真 pty）。
（`ask-channel` 那条路相反：没注入 `persistRule` 或注入的抛错，都只吞掉持久化、这一次照放——
server 没有把失败讲给用户的位置，而「这一次是用户批过的」不该被一个 IO 错误连带否决。）

③ **`ask.paths` / `ask.commands` 命中不给这一档**：那两类是**设置里用户自己写的**匹配器，
把它们变成「点一下就把这条路径/命令写成永久规则」，等于让一次点击绕过用户对匹配器的原意
（`ask.paths` 常常写成整个 `~/work`，落下来的一条 `prefix` 会把它的语义收窄成单条，反过来也不好解释）。
用户要持久化就该改设置里那一条——那才是他自己写的东西。

④ **交互式终端（`bash` 的 tty 会话）不给这一档**：参考实现的原话是「持久规则不是『记住这次决定』，
而是『以后这类代码都放过』」——交互式会话每次进去都是**不同的代码在跑**，没有可写的前缀。

⑤ **文件写在无沙箱档的 ask 也不给**：那一档的写确认问的是「这个路径能不能写」，可用的规则形状
（`tool + prefix`）对写工具是**目录级**的——一次点击等于放开整个目录树的写。读放开目录影响有限（只读），
写放开目录是另一量级的授权，需要「先看清单再批」那种面，本轮不做。

**Testing Decisions**
- 真 pty e2e 一条（`tui-interactive-e2e.test.ts`）：`read-only` 档 + `mock-llm.mjs` 新增的 `tool-same-twice`
  （**同一条** `awk` 命令连跑两次，第三次起收尾）。判据：确认条上第三档在屏、说明里含 `permission.rules`
  与「撤销」；按 `3` 之后整屏 `PERM-DONE` 计数 = 2（第一次跑 + 第二次**不问**就跑）；盘上 `permission.rules`
  **等于** `[{ action:'allow', tool:'bash', prefix:"awk 'BEGIN{print \"PERM-\" \"DONE\"}'" }]`。
  *为什么另建一个 mode 而不是改 `tool-twice`*：刀67 的会话授予按**工具**记，刀67b 的持久规则按**命令前缀**记。
  两条不同命令正好把两者分开（第二次本来就该问），同一条命令才是 67b 的判据——这组对照写进了 mock 文件头。
- 单测：`permission-options.test.ts` +5（预置规则 ⇒ 第三档在、效果携带同一条规则、不给就不在、`critical` 下也不裁它、
  文案含落点与撤销方式）；`policy-persist-rule.test.ts` 新建 6（bash 整条命令前缀 / `npm test` 与 `npm install`
  得到**不同**规则 / 跨根读 = `dirname` / 不声明 `可持久化规则` ⇒ 无该档 / plan 只读被拒 ⇒ 无选项 /
  跨根写 deny ⇒ 无选项）；`tui-prompt.test.ts` +1（桥层把 `effect.rule` 原样带回）；`session-setup.test.ts` +3
  （即时生效 + 落盘 / 幂等 / **写盘前重读**，不覆盖用户手改）；`tui-permission-answer.test.ts` 新建 4
  （非该档原样返回 / 成功 ⇒ allow 且规则交给落盘口 / 失败 ⇒ deny + 理由含错误原文与两档备选 / 抛字符串不变 `[object Object]`）。

**变异验证 3/3**（实跑并已还原）：
① 去掉 `可持久化规则: true` ⇒ 两条 e2e 都红在「第三档不在屏上」；
② 只写盘、不 push 进内存那份 ⇒ `session-setup` 的「下一轮不再问」红 + e2e 红（等不到第二次不问，31s 超时）；
③ 落盘失败改成静默 `return { kind:'allow' }` ⇒ `tui-permission-answer` 的两条红
（`不是「只放这一次」——按钮写的是「总是允许」`、`expected '' to contain '磁盘满了'`）。

**Out of Scope（附理由）**
- **`/permissions` 面板**（看当前生效的规则、逐条删、撤销刚才那一条）：写侧已经产出可追溯的落点
  （选项说明里写着「写进设置 `permission.rules`，删掉那条即可撤销」），但**在终端里看/删**要另做面板；
  `permission.rules` 是用户级设置文件，编辑器改得动，先记录。
- **`daluo serve` 的持久化**：`/settings` 白名单不含 `permission.rules`（安全决定，见 `spec/settings.md`）
  ⇒ 不声明 `可持久化规则`，按钮不出现。要开先得回答「网页表单改权限规则算不算提权」，那是另一件事。
- **`ask.paths` / `ask.commands` 的持久化**、**交互式终端**、**无沙箱文件写**：见取舍③④⑤。

## 演进（2026-10-20 刀69）：`/permissions` —— 能加也要能减

**Problem**：刀67b 让「总是允许（写进设置）」成了真按钮（点一下就把那条规则写进 `permission.rules`），
刀66 让那张表读得到——但**在终端里看不见也删不掉**。于是有个真实的死角：用户手滑点错一次
（比如批了一条过宽的命令），此后一直不问，而他能做的只有**退出去开编辑器找设置文件**。
一个只能加不能减的权限表，迟早会变成「上次点错了，现在一直不问」。

**Solution**

| 环节 | 落点 | 关键决定 |
|---|---|---|
| 看 | `SessionSetup.permissionRules()` + `SessionGrants.list()` | 看的是**当下生效**那份（装配层内存数组的副本），**不是设置文件快照**——两者会不同步（手改过盘） |
| 删规则 | `SessionSetup.removePermissionRule(序号)` | 内存 `splice` + 盘上**按内容过滤**，两半缺一不可 |
| 撤授予 | `SessionGrants.revoke`（刀67 就在，此前没有入口） | 会话授予与持久规则回答的是同一个问题「现在什么不被问」，所以摆在同一张表里，但**分组**（寿命不同） |
| 呈现 | `panels.ts` 的 `permissions(args)` + 纯函数 `权限总览` | 纯函数抽出来是为了「摆什么」能单独判（不必起 pty 数帧） |

**五条取舍**

① **删 `deny` 是放宽，回执必须把方向说出来**：同一句「已删掉」在两种方向上后果相反——删 `allow`
是收紧（以后重新问），删 `deny` 是**放宽**（以前被拦的现在会走到确认，或按档位直接放行）。回执按
`移除.action` 分两句，其中放宽那句带 `⚠`。

② **不问确认**：这条命令**本身就是用户的撤权动作**（往收紧方向），与 `/danger`（一按就放宽一大片）
相反。撤权再问一遍只是摩擦——真正的保护在 `/danger` 与 policy 的硬墙上，不在「删一条规则」上。

③ **序号 1-based 在壳、下标在装配层**；**盘上按内容删**：用户可能手改过设置文件（顺序变、条数变），
拿内存下标去切盘上数组会删错一条——而那一条**没有回执**，用户不会知道。

④ **面板里不列可读根**：那是「能读哪里」（`/allow-dir` 的事），不是「什么不问」。混进来会让这张表
看起来像「所有权限」，而实际它只管**确认**这一层。

⑤ **不做交互式面板**（上下选 + 按键删）：它要新增模态层键位、与既有面板抢 `d`/`Del` 语义，而这一步
用文本命令（`rm <序号>`）就够了——列表本身很短（规则是用户一个个点出来或手写的）。面板留在 Out of Scope。

**Testing Decisions**
- 壳（`cli/test/tui-permissions.test.ts`，11 条）：总览的两组与寿命、空态给下一步、`rm` 的 1-based→下标、
  **两个方向**的回执（收紧 / 放宽）、越界与非数字不动装配层、空表说「没有可删的」、删失败带错误原文并
  **明说那条仍在生效**、`revoke` 的成功/没授予过、缺参数与乱打给用法。
- 装配层（`cli/test/session-setup.test.ts`，+3）：① 删一条 ⇒ 盘上没了 **且同会话下一次重新问**（另一条
  仍不问，证明删对了而不是清表）；② 盘上被手改过（顺序变 + 多一条）⇒ 按内容删对，其余一条不丢；
  ③ 越界 ⇒ 抛错且内存与盘一个没动。
- 真 pty e2e（`tui-interactive-e2e.test.ts`，1 条）：预置两条规则 → `/permissions` 列出（编号 + `规则描述`
  形状 + 删的用法在组标题上 + 空的那组说清）→ `rm 2` 的回执含「放宽」→ **盘上真的只剩一条** →
  `/clear` 之后再列只剩那条。*为什么要 `/clear`*：删除回执自己带着被删那条的文本，不清屏时负控
  （`not.toContain('git push')`）量到的是回执而不是新表——**删得对不对它都会红/绿**（假绿的一种）。

**变异验证 3/3**（实跑并已还原）：
① 只删盘、不 `splice` 内存 ⇒ 装配层「内存那份同步」红（e2e 那条会红在「设置里 1 条规则」等不到）；
② 盘上按**下标**删 ⇒ 「手改过」那条红（删掉的是用户后加的那一条）；
③ 回执方向判反（`allow` ↔ `deny`）⇒ 壳那两条方向判据红。

**Out of Scope（附理由）**
- **交互式面板**（上下选、`d` 删、撤销刚才那一条的 undo）：见取舍⑤。undo 还要一套「上一动作」栈，
  而删错的补救就是重新点一次「总是允许」或者手写回设置——先不做。
- **`daluo serve` 侧的规则总览/删除端点**：`/grants`（会话授予）早就有端点；`permission.rules` 的读写
  端点会撞上「网页表单改权限规则算不算提权」那条尚未回答的问题（见刀67b 的 Out of Scope）。
- ~~**`/allow-dir` 只加不删**~~（可读根没有对应的移除入口）：这是同一类缺口（只加不减），但它在
  `permission.readRoots` 那一侧、且一行「删掉设置里那条」现在还得退出编辑器。如实登记，另开一刀。
  **→ 已由刀71 补上**（见下一节）。

## 演进（2026-10-20 刀71）：`/allow-dir rm` —— 可读根也能撤，且**来源要说清**

**Problem**：刀64 让 `/allow-dir` 加得进来（`--save` 还写进设置 `permission.readRoots`），但**删不掉**。
加错一个目录（或加了整棵 `~`）之后，出路只有「退出 TUI + 开编辑器改设置 + 重启」。这与刀69 修的是
**同一类缺口**（只能加不能减），只是它在可读根那一侧。

**先看上游有没有可比对象**（用户提示「可以参考上游」）：`wave-agent/packages/code` 的 `/add-dir`
（`useChat.tsx:1067-1105`）只做三件事——报用法、加一个、`--remember`；列表是裸 `- ${dir}`，**没有删**。
`claudecode` 的 `/add-dir` 与 `--add-dir` 同样只加。`opencode` 那边是 `external_directory` 权限项，
不是一个可枚举、可撤的目录清单。**结论：这一刀没有可抄的实现，取舍是本仓自己的**——也正因为上游没有，
「删了之后到底算不算删掉」这件事必须由我们自己说清楚。

**难点不在 splice，在「同一个目录有三个来路」**：可读根是 `技能根(env) + 设置(permission.readRoots)
+ 本会话(/allow-dir)` 三份合并去重出来的一个字符串数组（刀64 起就是 policy 每次 dispatch 现读的那一份）。
于是「删掉第 2 条」的后果按来源分三种：

| 来源 | 删掉之后 |
|---|---|
| `env`（`DALUO_SKILL_ROOTS` 技能根） | 本会话内不再读它，但 **下次启动它原样回来** ⇒ 必须明说「改 env 才彻底」 |
| `setting`（`permission.readRoots`） | 真的没了（内存 + 盘） |
| `session`（本次 `/allow-dir` 加的） | 本来就不落盘，删掉即干净 |

**Solution**

| 环节 | 落点 | 关键决定 |
|---|---|---|
| 记来源 | `cli-shared.ts` 的 `根来源: Map<string, Set<ReadRootSource>>` | 与 `可读根` **同序同集**（先按来源记一遍、数组本身就是它的键序列）——两边分开 push 迟早漂 |
| 看 | `SessionSetup.readRootsWithSource()` | 顺序与 `readRoots()` **逐项一致**（1-based 序号两边对得上） |
| 删 | `SessionSetup.removeReadRoot(序号)` | 内存 `splice` + （若来自设置）盘上**按内容**删；来源与「设置到底删没删」一并交回去 |
| 呈现 | `cli/src/read-roots.ts` 的两个纯函数（`可读根总览` / `可读根删除回执`） | 与 `权限总览` 同一手法：**摆什么、说什么**能单独判，不必起 pty |

**五条取舍**

① **列表必须标来源、回执必须分句说后果**（这一刀的重点）：不标来源的话，「我删掉的那条明天还在不在」
用户只能靠记忆。所以总览多一句（三种来源寿命不同）、回执按 `from` 分句，`env` 那句带 `⚠` 并给出
**真正的解法**（改 `DALUO_SKILL_ROOTS`）。不说清 = 下一次启动同一个问题原样复现，且那时没有任何提示。

② **一个目录多来源 ⇒ 一次把能删的都删掉**：技能根与设置写同一个目录很常见。只删一半会留下
「删了还在」的怪事（而它没有回执）。所以 `rm` 是「把这个目录从所有能删的地方拿掉」，删不掉的那份
（env）单独点明。

③ **盘上按内容删，且 `allowReadRoot --save` 改成「重新读盘再写」**：`resolve` 后比较（用户手打的原文
可能是 `~/x` 或带 `..`），重复项一并删。顺带修掉刀64 留下的同类缺陷：写入拿的是**装配时的旧快照**，
用户中途手改设置文件就会被覆盖。

④ **`rm` 与「加目录」共用一条命令**，不发明 `/rm-dir`：清单本身就是加与删的共同入口（同
`/permissions rm`）。`rm` 只在**第一个词、且整词**时才是子命令——目录名恰好叫 `rm` 照常是「加」。

⑤ **不问确认**（与 `/danger` 相反）：删一个自己的授权是往收紧走，再问一遍只是摩擦（同刀69）。

**Testing Decisions**
- 壳 + 文案（`cli/test/tui-allow-dir.test.ts`，12 条）：总览的编号/来源合并/空态/寿命那句；回执的**三种
  来源三句后果**、`setting` 但盘上没找到要如实说「未改动」、env 与设置重叠时两句都要；`rm` 的
  1-based→下标、四种坏参数不动装配层、删失败带原文并**明说「可读根没动」**、带参数时的清单与加/删用法、
  以及「目录名恰好叫 `rm` 仍是加」。
- 装配层（`cli/test/session-setup.test.ts`，+4）：① 删掉 `--save` 加的根 ⇒ **同会话里读那里重新问人**
  （不是解缓存，是收回授权）+ 盘上没了 + 新会话不再带；② 来源分得清（env / setting / session 三档），
  删技能根**内存空了但新会话又回来**——「改 env 才彻底」这句话得能验；③ 越界抛错且列表一个不动；
  ④ 手改过设置文件（顺序变 + 多一条）⇒ 按内容删对，另两条一条不丢。
- 真 pty e2e（`tui-interactive-e2e.test.ts`，1 条）：`--save` 加两条 → `/allow-dir` 列出（编号 + 来源 +
  删的用法在表上）→ `rm 1` 回执说「重启后不再出现」→ **盘上真的只剩一条** → `/clear` 之后再列确实少了
  那条而另一条还在 → `rm 9` 如实说「没删成」并给出条数。

**变异验证 5/5**（实跑并已还原）：① 只删内存不删盘 ⇒ 装配层 3 条红；② 盘上按下标删 ⇒ 「手改过」那条红；
③ 技能根的来源标成 `setting` ⇒ 「来源分得清」红；④ 回执里删掉 env 那句 ⇒ 壳 2 条红；
⑤ `rm` 不真删（只 pour 一句假回执）⇒ e2e 红。

**新踩到的坑（假绿的又一种形态：同期状态还没变就通过）**：e2e 里连加两条目录时，
`waitFor(s => s.includes('已写进设置'))` 在**第一条**的回执上就满足了，第二条还没跑完 ⇒ 「盘上有两条」
红得莫名其妙。同步点必须带**本轮**的标识（`已加可读根：<这一条的路径>`）。
这与刀69 的 `/clear` 负控是同一族毛病：同步条件要量「这一轮带来的增量」，不是「屏上有没有这句话」。

**Out of Scope（附理由）**
- **交互式面板**（上下选、`d` 删）：同刀69 的取舍⑤——列表很短，文本命令够用；再开一层模态键位不值。
- **删掉父目录时连带它下面的子路径**：清单里是**目录**，不是前缀树。若用户先加 `/a` 后加 `/a/b`，
  删 `/a` 不会动 `/a/b`（两条都会列出来，删哪个是用户的事）。做前缀树要先定义「谁包含谁」的显示方式，
  收益不抵复杂度。
- **`daluo serve` 侧的 `/allow-dir` 端点**：把「运行中扩权」开放成 HTTP 端点要先回答「网页表单能不能
  提权」——与刀67b/刀69 同一条尚未回答的问题。

## 演进（2026-10-23）：headless 下的预授权 —— 三层各管一摊，别互相替代

来源：GitHub issue #6（外部宿主在沙箱里以 `DALUO_PROFILE=workspace` 跑，远程 MCP 工具全被
`policy-denied`）。**issue 作者自己撤回了这条**，撤得干净：声明 `effects: world` 的远程工具被
`external` 门拦下是**设计意图**，不是缺陷。但第一版论证的起点值得留档——那个混淆几乎每个新宿主都会踩。

### 三层，各管一摊（最容易混成一层）

| 层 | 那一层管什么 | 落点 |
|---|---|---|
| **目录信任**（`--trust` / trust dialog） | 这个**目录里带来的东西**能不能进模型视野（`.daluo/skills`、`.daluo/memory.jsonl`、项目 `.env`） | `packages/cli/src/trust.ts` |
| **档位**（`DALUO_PROFILE`：read-only / workspace / danger-full） | 一个工具**动作要不要先问人** | `policy.ts` 的 gate |
| **沙箱**（seatbelt / bwrap） | bash 与终端命令**物理上能不能**写到根外 | `buildSandboxProfile`，**per-command** |

issue 第一版的错话是「沙箱拦远程 MCP 工具没有安全收益，所以确认门也不该拦」——
**前半句对，后半句是跨越**：判据不是「沙箱能不能拦住」，而是「这个动作要不要用户点头」。
远程工具改的是远端状态（`effects: world`），当然该点头；被 prompt injection 驱动时，
这道门正是让它**停在问一句**的那一格。何况「执行体在不在沙箱外」本仓无法可靠判定
（`transport: http` 也可能是 localhost 上的本机 server）——把不可靠的推断写进安全门比不写更糟。
**所以不采纳 `remote: true` 维度**。

### headless 怎么预授权（这才是真答案）

`permission.rules` 的 `allow`（刀66）就是预授权面：它在 `问()` 里生效，而 `deny` 在**一切自动放行之前**
（`policy.ts` 函数最前面）。所以 headless 宿主的职责划分是清楚的：
**宿主决定给不给能力（令牌 scope / 工具清单 / 审计），daluo 只决定要不要再确认一次**。

写进用户级设置文件（`$XDG_CONFIG_HOME/daluo/settings.json`）：

```jsonc
{
  "version": 1,
  "values": {
    "permission.rules": [
      { "action": "allow", "tool": "mcp__auriga__spec_tree" },
      { "action": "deny",  "tool": "mcp__auriga__apply" }   // deny 优先，且比任何放行都早
    ]
  }
}
```

**顶层少一层 `values` 是最常见的一脚**：文件在、能读、能存，规则一条都不生效。
本仓已把它识别出来并出声（`run` / `chat` 走 stderr、TUI 走首屏），见 `spec/settings.md` 演进「顶层错位」。

---

# 演进（2026-11-04）：Web 的「完全放开」= 全部放行（不跑 Guardian；review 接审批通道）

## Problem Statement

用户真机现场（截图）：Web 会话页权限档显示「完全放开」，agent 跑

```
node .scratch/demo-long-context/demo.ts 2>&1 | head -60; echo "[exit ${PIPESTATUS[0]}]"
```

工具卡直接 `失败`，正文是 `Guardian 需人工 review：执行本地 TypeScript 脚本可能产生未知副作用或泄露数据，
需人工确认脚本内容安全。`；模型随后自己绕路、被反复拦，用户问「完全权限为什么还能被拦住呢」，
并给出产品口径：**「完全权限就是全部放行」**。

真因是两层语义在 Web 上分叉：

1. **权限档只管 policy**：`danger-full` 让 policy 不再 ask，但 Guardian 是挂在 `tools/execute` 的**外层**
   （`packages/core/src/agent/guardian.ts:235` 起），默认开启、与档位无关。
2. **Web 没有「危险模式」开关**：TUI 的 `/danger`（刀57/62）才会绕过 Guardian 并把档位钉 `danger-full`；
   serve 入口既不传 `guardian: false`、也不认 `DALUO_DANGER`，Web 用户**没有任何**能绕过审查的开关。
3. **review 没有人可问**：Guardian 的 `review` 本意是「交给人看一眼」（刀58）。TUI 接了确认条；
   服务端装配从没传 `guardianConfirm` ⇒ `guardian.ts` 的「没有通道」分支把它变成一条 error
   （`packages/core/src/agent/guardian.ts:261`）——产品上表现为「完全放开却被拦死」。

## Solution

服务端装配（`packages/server/src/server.ts` 的 `decisionFor`）把**会话档**同时接到 Guardian 的两处开关：

- `guardianEnabled: () => 现档() !== 'danger-full'`：会话档 `danger-full` ⇒ **不跑审查**（用户定稿的
  「全部放行」语义；与 TUI 危险模式同义——绕过 Guardian + 档位钉 danger-full，区别只是 Web 里档位
  就是唯一总开关）。`workspace` / `read-only` ⇒ 照审。
- `guardianConfirm`：`review` 时走**页面已有的审批通道**问人（`opts.askUser` 优先，否则内建通道
  `runningChannel.askUser`）：允许 → 执行；拒绝/超时 → error（fail-safe 不破，与刀58 的 TUI 行为一致）。

UI 同步（`packages/web/src/components/Composer.tsx`）：切「完全放开」的确认框改为
「不再限制路径，也不再跑 Guardian 审查：写文件、跑命令都会直接执行」（旧文案「每条命令仍会先问你一次」
与事实不符，删掉）；档说明改为「不限路径 · 不审查」。

**边界如实记**：①并发跑两个不同档的会话时 `现档()` 是「最后开跑的那个」（已知限制，与既有
`effectiveProfile` 同款——Web 面一次跑一条）；②`guardianEnabled` 是**用时才读**，会话内切档在下一轮
生效，在跑的那轮不打断；③Guardian 的断路器/截断逻辑不变。

## 验证

- `packages/server/test/guardian-profile.test.ts` 3 条（真 HTTP `/chat` + 真事件日志 + mock LLM）：
  ①缺省档 danger-full ⇒ 审查 LLM **0 次调用**、命令状态 `done`；
  ②`profile: 'workspace'` ⇒ 审查 1 次、`/answer` 放行后命令 `done`；
  ③同样的低档但没人应答（`askTimeoutMs: 300`）⇒ 命令 `error` 且输出含 `Guardian`（fail-safe 未破）。
- 反向验证（规则必红过）：删掉 `guardianEnabled` 一行 ⇒ ①红（审查真的被调、`review` 转成审批卡
  等人；用例无人应答 ⇒ 60s 超时失败）；删掉 `guardianConfirm` 两行 ⇒ ②红
  （`waitForAsk 超时：ask/requested 没落盘`，10.5s）。还原后 3/3 绿。
- `npm run check` 全绿（见本次 commit message）。
