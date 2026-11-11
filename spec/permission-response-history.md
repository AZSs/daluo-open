# permission-response.md 的演进记录（2026-11 从 `spec/permission-response.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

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
