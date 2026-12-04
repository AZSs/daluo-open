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

> 这一节已迁出（2026-11）：正文见 `permission-response-history.md`（同名小节）。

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

> 这一节已迁出（2026-11）：正文见 `permission-response-history.md`（同名小节）。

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

> 这一节已迁出（2026-11）：正文见 `permission-response-history.md`（同名小节）。

## 演进（2026-10-19 刀66）：用户规则表 `permission.rules` —— 「手写的那一档」

> 这一节已迁出（2026-11）：正文见 `permission-response-history.md`（同名小节）。

## 演进（2026-10-19 刀67）：TUI 把选项表接上（`allow-session` 不再是一句空承诺）

> 这一节已迁出（2026-11）：正文见 `permission-response-history.md`（同名小节）。

## 演进（2026-10-20 刀67b）：`allow-persist` —— 把一次批准写成规则

> 这一节已迁出（2026-11）：正文见 `permission-response-history.md`（同名小节）。

## 演进（2026-10-20 刀69）：`/permissions` —— 能加也要能减

> 这一节已迁出（2026-11）：正文见 `permission-response-history.md`（同名小节）。

## 演进（2026-10-20 刀71）：`/allow-dir rm` —— 可读根也能撤，且**来源要说清**

> 这一节已迁出（2026-11）：正文见 `permission-response-history.md`（同名小节）。

## 演进（2026-10-23）：headless 下的预授权 —— 三层各管一摊，别互相替代

> 这一节已迁出（2026-11）：正文见 `permission-response-history.md`（同名小节）。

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

## 演进：过宽的 `allow` 规则降 ask（`P1-i`，2026-11-19）

**缺陷对象**：规则表的放行一侧是「命中一条 `allow` ⇒ 直接放行，一次都不问」。而规则语法里
`prefix` 是 **token 前缀**、且**可以省略**：于是 `{action:'allow', tool:'bash'}`（无 prefix）
等于「bash 永久免问」，`prefix:'npm'` 等于「整个 npm 免问」——用户写规则时想的往往是
**「我批过的那条命令」**，写出来的却是**整个能力面**。此前设置文档只在注释里说「写设置的人得自己清楚」，
没有判据兜底。若存把 `* / python / node / bash / npm run / sudo` 这批识别成过宽、自动放行前降级成 ask；
本仓照判据做，但**不学它的分类器**（本仓不需要多一次 LLM 调用判这个）。

**做法**（`permission-rules.ts` 的 `过宽放行原因` + `policy.ts` 的 `问()` 放行分支）：
- **判过宽**（只判 `allow`；`deny` 越宽越安全，不判）：
  ① shell / 交互式终端 / 写工具（`write`/`edit`/`multiedit`）**不写 `prefix`** ⇒ 整个工具免问；
  ② shell 的 `prefix` **只有程序名一个 token** 且该程序在 `过宽放行程序`（解释器 / shell / 包管理器 /
     提权包装 / 构建工具）⇒ 放的是这个程序的一切用法；
  ③ `<包管理器> run/exec/dlx`（npm/pnpm/yarn/bun/cargo/uv/poetry…）⇒ 任意脚本；
  ④ 解释器**带选项**（`bash -c`、`python -e` 类，首词是解释器且第二 token 以 `-` 开头）⇒ 任意代码执行。
- **降级为 ask**（不是静默放行）：问题里原样写「你的放行规则 X **过宽**：<原因>——本笔仍要确认；
  把它写窄（如 prefix 写「npm test」而不是「npm」/不写 prefix）才能免问」。用户先能看懂「为什么规则没生效」。
- **不判过宽**：`npm test` / `node server.js` 这类点明了子命令的；只读工具不写 prefix（放行读没有放大风险）。

**边界（如实记）**：名单取保守——**漏判**的代价是「一条误写被当安全边界」（危险方向），
**误判**的代价只是多问一句，所以清单宁可宽（含 cargo/go/java 等）。规则语法本身不变；
「写进设置」按钮产出的持久规则带整条命令前缀（`刀67b`），不受本条影响。

**测试**：`permission-rules.test.ts` 的「过宽 allow 规则识别」四例（无 prefix/程序名单/绝对路径/
解释器选项/写工具/deny 不判）；`policy.test.ts` 的「过宽 allow 规则降 ask」三例（无 prefix ⇒ ask 且
文案含过宽与改窄指引；`prefix:'npm'` ⇒ ask；`prefix:'npm test'` ⇒ 真放行；deny 仍拒）。

## 演进：权限裁决统计——询问率排序（`P1-l`，2026-11-19）

**缺陷对象**：本仓权限事件（`ask/requested` / `ask/answered`）早就落盘，但**没有任何地方汇总**
——用户想收窄/放宽规则只能凭印象（「bash 是不是老要问？」答不上来）。若存把每次裁决写
`perm-trace.jsonl` 并按**询问率**给建议。本仓事件日志已是真相，**不建第二份账**，只做纯派生。

**做法**（`session/permission-stats.ts` + `daluo auth stats`）：
- 从事件流纯派生每工具四个数，口径写死：
  - `calls` = assistant 消息里的 `tool-call` 块数（**发起**数——被 policy 硬拒的也算「模型想调」）；
  - `asks` = `ask/requested` 且 `kind==='permission'` 且带 `toolName`（提问类不算权限询问；
    没有 `toolName` 的旧事件无法归属，**不猜**）；
  - `denies` = 同一 ask id 的 `ask/answered` 里 `allow===false` / 回的是 deny 按钮 /
    `reason` 为 `timeout`·`abandoned`（**fail-safe 收尾按拒绝算**——那也是「没被批准」）；
  - `askRate = asks / calls`（calls=0 时为 0；不把 ask 算进分母）。
- 排序：**询问率降序 → 询问数降序 → 工具名**；对 `denies>0` 与「asks≥3 且 askRate≥30%」各给一条
  可行动建议（看规则是否过严 / 把常用调用写进 `permission.rules` 的 allow 且前缀写窄）。
- CLI：`daluo auth stats [--limit N] [--project <路径>] [--json]`——扫 `.daluo/sessions/` 最近 N 份
  （缺省 50）日志聚合；**只读派生、不写任何状态**；目录不存在/单份损坏如实跳过。

**边界（如实记）**：统计窗口 = 最近 N 份日志（不是全会话历史，宿主可调 `--limit`）；policy 的
**硬拒绝**（禁命令/逃逸）不产生 ask，故不在 `denies` 里——那是另一条轴（拒绝计数由 `denial.ts`
的统计口径管），本命令只回答「**人工确认**被问了多少、拒了多少」。旧日志缺 `toolName` 的询问不归属。

**测试**：`session/permission-stats.test.ts` 4 例（5 ask/1 deny 口径与排序、deny 按钮/timeout/abandoned
都算拒绝、无 toolName 与 kind=question 不进统计、空流）；`cli/test/auth-stats.test.ts` 3 例
（文本档含询问率与建议、`--json` 结构、坏参数 exit 42 / 无日志如实说没有）。

## 演进：危险模式不许由项目 `.env` 开启（issue #54，2026-11-19）

**问题（信任边界）**：`DALUO_DANGER=1` 不是普通配置，而是**提权开关**（不挂 Guardian 执行前审查 +
权限档钉死 `danger-full`）。而环境合并顺序 `项目 .env < process.env < 凭证链 < 调用方` 允许**仓库自带的
`.env`** 设置它；非 TTY 下 `ensureTrust` 又直接放行信任检查（CI / 管道不弹窗）。合起来：CI 里克隆一个
不可信仓库并 `daluo run` ⇒ 信任检查自动过 + 仓库 `.env` 静默关掉审查、拉满档位，整条链没有一步需要人确认。

**做法**（`cli/src/project-env.ts`）：
- 新增 `项目ENV禁设 = ['DALUO_DANGER']`；`读项目env` 在返回前剔除这些键，并把被忽略的键**出声**汇报
  （`⚠ 项目 .env 里的 DALUO_DANGER 已被忽略：危险模式只能由进程环境/用户设置开启…`）。
- 三个读项目 `.env` 的入口全部改走它：`setupSession`（run/chat/tui）、`daluo serve`、
  `user-config` 的 LLM 凭证链仍用原值 `loadDotEnv`（它只取 5 个 LLM 键，不受影响）。
- `DALUO_PROFILE` 等项目配置**仍可**由项目 `.env` 设置（有意保留的 portable 约定，且它不关审查）——
  本笔只把「关审查这一档」排除出仓库可写范围。

**边界（如实记）**：只挡 `DALUO_DANGER`；其它「行为开关」（如 `DALUO_REQUIRE_SANDBOX`）不在本笔的
信任边界内（它们只会更严或更可见，不关审查）；用户级设置与进程环境仍可开危险模式（那是用户自己的决定）。

**测试**：`cli/test/project-env.test.ts`（过滤/其余键保留/验收：喂给 `dangerModeFromEnv` 不开危险模式、
`parseProfileEnv` 档位照用户设置）；`cli/test/session-setup.test.ts`（真装配：项目 `.env` 写
`DALUO_DANGER=1` ⇒ `s.danger=false`、Guardian 照挂、启动出声；对照 `.env` 的 `DALUO_PROFILE` 仍生效）。

## 演进：Guardian 的声明驱动高风险集合 + 判定指纹复用（P1-09 两半，2026-11-20）

P1-09 此前「半落」：三态 parse 与 review→confirm 都在，但**高风险集合仍是硬编码四元组**
（`guardian.ts` 的 `isHighRiskTool`），**判定指纹复用**没有。

1. **声明驱动**：`Tool.guardianReview?: boolean`（`agent/tool.ts`）——工具可以声明「我也要过审」；
   dispatch 的 `toolMetaOf` 把它放进 `ToolExecution.meta`，`isHighRiskTool(name, meta)` 认声明。
   **内置四个永远在**（bash/edit/write/multiedit）：声明只能**加**不能摘——用一条声明关掉
   安全门是这条设计的反面。老调用点只传名字时行为逐字不变（只看内置四个）。
2. **指纹复用**：同一工具 + 同一入参（**对象键排序后的稳定序列化**，`{a,b}` 与 `{b,a}` 同一指纹）
   只审一次，缓存 `approve`/`deny`（LRU 上限 64）；**`review` 不缓存**——它要问人，同调用两次
   可能是两个不同的人/两次不同判断。`createGuardianListener(..., { reuseVerdicts?: false })` 可关，
   `onVerdictReused` 给判据确认「真的没再调 LLM」。
   为什么省：同一条命令在「重试工具 / 模型绕路重试 / doom-loop 前几次」里会重复出现，每次都多一次
   LLM 往返；缓存键不是命令字符串（`bash -c '...'` 包装差异会被稳定序列化抹平的是**同形入参**，
   不是语义等价——不同形入参照旧各审一次，这是刻意的：不猜语义等价）。

判据（`packages/core/test/agent/guardian.test.ts`，新增 5 例）：声明的低风险名过审且不声明时零调用；
内置四个不受 `guardianReview:false` 影响；同形入参两次只审一次（键序无关）、换入参再审；
deny 复用、review 每次都问（confirm 两次）；`reuseVerdicts:false` 每次都审；指纹纯函数键序/数组顺序。

## 演进（2026-12-04）：完全放开档不再为危险命令弹确认 —— 「全部放行」补齐最后一处例外

上面 2026-11-04 那条定稿解决的是 Guardian 的例外；2026-11-19 落的「危险命令模式表」（`spec/policy.md` 同日演进）
又引入了一处例外：表恒开，`danger-full` 档下 `ask` 类危险命令照样问。2026-12-04 用户现场撞上
（档显示「完全放开」、卡是 `curl|sh` 确认、且那条命令里根本没有真的管道执行，见
`postmortem/0018-danger-table-vs-full-access.md`），口径收口为：

- **`danger-full`（完全放开）= 危险模式**：`ask` 类危险命令不问（落回正常处置，用户显式 `ask` 规则仍会问）。
- **`workspace` / `read-only`**：危险命令照旧每次确认（三按钮，无会话授予）。
- 缺省档就是 `danger-full`，所以缺省配置下危险命令**不再产生确认**；`Composer.tsx` 的档位说明
  （「不限路径 · 不审查」）与事实一致，无需改文案。

与既有「`guardianEnabled: 现档() !== 'danger-full'`」同一判据：档位名就是总开关，新层若要拦人，
必须先改档名的语义（或明确写出「这是本档不生效的对例外」），不能各层自行决定。

**当天下午的追改（2026-12-04，用户定稿「对表 DSH，删掉内置硬墙」）**：上面「硬墙不动」那句也撤了——
内置 `rm -rf` / `chmod -R` / `chown -R` 的 deny 规则、`DEFAULT_FORBIDDEN` 的 5 条子串、以及危险模式表的 `deny` 处置
全部删除；表只产生 `ask`，且它在完全放开档同样不问（只剩 `danger-patterns.ts` 的 ask 与 `policy.ts` 的
`DEFAULT_BASH_ASK_RULES` 一条 `rm -r`，两者同一条降级口径）。仍会拒的是与命令形态无关的那几道：
越界写、凭据短名单、逃逸门、plan 只读、用户自配的 `forbiddenCommands` / `{action:'deny'}` 规则。
后果如实记：完全放开档下 `rm -rf /`、fork 炸弹、`mkfs`、关机**会真的执行**。
口径与证据见 `spec/policy.md` 末尾「演进（2026-12-04）：对表 DSH 删掉内置硬墙」。
