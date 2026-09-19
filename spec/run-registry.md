# run 注册表与生命周期（R10）+ 库侧默认预算（R13）+ run ↔ 业务实体关联（R14）

> 来源：外部产品需求清单 `docs/daluo-base-requirements.md` 的 **R10**、**R13** 与 **R14**。
> R10/R13 同属清单落地顺序 **S2** 第二段「一条真实 agent run（R12 + R10 + R13）」，R12 已在前一片落地
> （`spec/llm-structured.md`）。R14 被 **R25**（`spec/session-events.md`：事件词表封闭、领域态不进日志、
> 关联走 `session/labels`）解锁后单独落地。用户口径（2026-09-19）：「**要求去除硬编码，不采取兼容模式**」
> 「产品暂无人使用，可进行破坏性变更，但**需要文档记录**」。

## Problem Statement（两条都实测过）

**R10：run 的状态只有服务端内部知道。**

```ts
// packages/server/src/server.ts（改前）
const runningAborts = new Map<string, AbortController>()   // 中断控制器：外部拿不到
const runningOf: SessionRunningOf = (file) => runningAborts.has(file)
// GET /running?session=<文件名> → { running: channels.has(file) }   ← 只答一个布尔
```

三个后果（清单原话）：①`/running` 只答"这个会话是否在跑"，**问不出"哪个 run、谁启的、什么时候起的、
结果怎样"**；②`/interrupt` 与 `/running` 还是**两张表各查各的**（一个查 `runningAborts`、一个查 `channels`）；
③产品那句「按钮触发后能查*这条记录的任务*在跑吗/进度/结果；能取消；刷新页面不丢」没有任何基座支撑——
要跨进程观测只能自己 follow JSONL 并按 seq 解析。

**R13：库侧"缺省无预算"。** 清单自己做过口径修正：产品入口**都有**缺省（CLI 的 run/chat/mcp-agent 与
server 的 `/chat` 都带 `maxTurns` 200），缺口收窄为「**嵌入方直接调 `AgentRunner.run` 时得自己记得带
budget**」——忘了就只有 Scheduler 那条 5000 步硬闸，而**那是护栏不是预算**（抛错、不优雅停、不给可解释的
终止原因）。`spec/budget.md` 里那句「库语义不变：缺省仍不设预算（嵌入方自决）」是**明文写着的决定**，
本片把它翻面。

## Solution

### R10：`RunRegistry`（core）+ 三条端点（server）

```ts
// packages/core/src/agent/run-registry.ts（纯内存、无 IO）
class RunRegistry {
  start({ sessionId, logFile, principalId?, meta?, nowMs? }): { id: `run-…`, abort: AbortController }
  finish(id, { status: 'done'|'failed'|'cancelled', error?, nowMs? }): void   // 幂等
  get(id) / list({ sessionId?, logFile?, status?, principalId? }) / runningOf(sessionId)
  cancel(id) / cancelByLogFile(logFile)      // 幂等
  subscribe(listener): () => void
}
```

**决策 1：注册表**不持有正文**。** 只有身份、状态、时间、标签（`meta`）与中断器——**进度与结果仍从会话日志读**
（日志是唯一真相，这条不因为多了一张表而改变）。注册表回答的是"有没有、谁启的、到哪一步了"，不是"说了什么"。

**决策 2：每实例一个，不做进程单例**（与 `backgroundRegistry` 有意不同）。那个是"进程里所有会话共享的后台
任务台账"；而一个进程里可能有两个 server（**测试里遍地都是**），单例会让 A 的 `/runs` 列出 B 的 run。
载体自己持有一个，server 经 `handle.runs` 暴露给装配方。

**决策 3：`cancelled` 的含义定死为「这次调用让一个还在跑且尚未被取消过的 run 进入取消」。**
取消是**协作式**的（`abort()` 只发请求，run 自己收尾），所以第二次调回 `false`——但 `record` 照给，
调用方据此知道现在什么状态。**幂等由两个条件实现**：跑完的已从 `aborts` 下架；还在跑但已取消过的
`signal.aborted` 为真。（原先还多写了一句 `status !== 'running'` 检查，**变异证明删掉行为不变**——死分支，已删。）

**决策 4：被取消的 run 不许标成 `failed`。** abort 会让在飞的 fetch 抛错，若 catch 一律标 `failed`，
那个 run 的终止原因就永远显示"出错"（且 `finish` 幂等，finally 里那条 `cancelled` 救不回来）。
所以 catch 里**先看信号**再按错误收尾。

**决策 5：`?session=` 与 `?file=` 分开两个参数**（不宽容匹配）。`/running?session=` 要的是**日志文件名**
（`resolveSessionFile` 的门），而 `/runs?session=` 是**会话 id**——这两样东西在仓里都叫 `session`，
同名不同义最容易咬人（**我第一版判据就栽在这**：拿会话 id 去问 `/running`，回 400）。
各给各的名字，不做"两个都试试"。

**决策 6：不新开 run 的 SSE 端点。** 需求原话里的"刷新页面不丢"由**重新查一次 `/runs`** 就满足
（状态在服务端）；要推的话，载体用自己既有的按会话通道（server 的 `/events`）。
`subscribe()` 提供**进程内**订阅给载体用，HTTP 侧的推送留白。

### R13：`budget` 三取值，缺省有预算

`RunInput.budget?: RunBudget | 'default' | 'none'`：`'default'` / 不给 ⇒ `DEFAULT_SESSION_BUDGET`；
只有显式 `'none'` 才是无界。把"无界"从一个**省略即可得到**的默认，变成一个**必须写出来**的决定。
详见 `spec/budget.md` §6（那条被推翻的决定记在原地）。

## 收口时逮到的回归：**一个信号，所有消费者都要换**（值得单独记）

把 `/running` 改成投影自注册表之后，全量跑出 4 条红（单跑那 4 个文件全绿 → 说明是**顺序/时序相关**，
不是随机抖动：连跑两次全量，红的集合一模一样）。逐条查到根因，三条是我的、一条是既有竞态被暴露：

- **`/running` 置位变早了**：注册表在 `runs.start()` 就为真，而 `channels`/`runningLogs` 要等
  `onSessionLog`（日志就绪）才置位。而 `/sessions/rename`·`/sessions/archive`·`/sessions/delete`·
  `/session-model` 那四道单写者闸**用的还是旧信号** ⇒ 用户/判据看到"在跑"就去改名，闸却没拦住
  ——**正是它要防的双写者窗口，被我开出来了**。
  **修法不是回退**（回退就等于承认"两套在跑判据"是对的）：把那四道闸与 `/project` 的
  `channels.size > 0` 都加上注册表这一项 ⇒ 闸只会**更早**拦住，且与 `/running`、`/runs` **同一份事实**。
  这条纪律写下来：**"在跑吗"只有一个来源，改它就得把每个消费者一起改**。
- **`queue 判据 3b` 拿 `/running` 当代理信号**：它要的是"run 已进第一轮 request、但下一轮还没开始"
  那个窗口，而 `/running` 从 R10 起在 run **刚登记**时就为真 ⇒ 入队会落在 runner 还没打开日志的窗口里
  （**暴露了一个既有竞态**：`/queue` 的写入不检查写者锁）。修法是把判据等到**它真正想等的条件**——
  桩被调用过（闸门卡住的就是那次调用）。代理信号换成真条件，这条判据反而更硬。
- 顺带：`routes`/`skills-portability`/`auth` 三条**表项计数闸**因新加 3 条路由而红（60 → 63、64 → 67）——
  按规矩**带着理由**改（这数防的是"漏迁一条静默 404"，不是"不许加端点"）。

## 判据与验证（本片落的，全部实红过）

- **`RunRegistry` 单测 8 条**（`packages/core/test/agent/run-registry.test.ts`）：id 形状与登记、
  收尾**幂等**（不覆盖第一个终止原因）、列按时间倒序 + 三种过滤、`runningOf`、
  取消（信号真触发 / 幂等 / 不认识的 id 不抛 / 按日志文件取消）、订阅（含**订阅者抛错不影响收尾**）、
  **不持有正文**（字段清单就那六个）、两实例互不可见。
- **端点 6 条**（`packages/server/test/runs.test.ts`）：★ **真实时序**——起一个真在跑的 run ⇒
  `/runs` 查得到（running、principalId=local、无结束时间）⇒ 单查 / 按会话 / `?mine=1` / `?status=` ⇒
  **取消** ⇒ `/runs/:id` 变 **cancelled**（不是 failed）；幂等与 404；`status` 只认四个合法值；
  `handle.runs` 与端点**同一份事实**；★ `/running` 也投影自注册表；★ **R5 × R10**——
  注入产品 verifier 让两个"用户"各起一条，`?mine=1` 只回我启的那条。
- **R13 判据**：`budget` 不给 / `'default'` ⇒ 有预算（用 `turns` 有没有口径分辨）、
  显式 `'none'` ⇒ 无界；既有那条「无预算 → 不截断」的用例**改名 + 加断言**
  （它现在不被截断是因为 3 轮就自然结束、够不着 200 轮，不再是因为"没有预算"）。

**变异 10 处**（`.scratch/run-registry/mutate-run-gates.mjs`）：**9 处真红**——
收尾不幂等 / cancel 假装成功 / 列表不排序 / 忽略 principal 过滤 / `runningOf` 恒 false /
**run 不登记** / `/runs/:id` 认不出也 200 / `?mine=1` 不过滤 / `status` 不校验。

**三处"没红"教会我的（都改在代码或判据里，不是记一句了事）**：

1. **`cancel` 里那句 `status !== 'running'` 是死分支**——删掉它行为不变（`aborts` 已在收尾时删、
   `signal.aborted` 也判得出），**已删**。
2. **`/running` 与 `runningOf` 完全没有判据**（改成恒 false 全绿）⇒ 补了「在跑 true / 跑完 false /
   `?file=` 与它同口径」那条。
3. **`?mine=1` 不可证伪**——只有一种 principal（本机路恒 `'local'`）时，那句过滤删掉也全绿 ⇒
   补了 **R5 × R10** 那条：注入产品 verifier、两个用户各起一条、只回我启的。
4. 第 10 处（被取消的 run 标成 failed）**在当前桩下不可达**：abort 不会让 `runner.run` 抛，
   所以走不到那个 catch 分支——这就是一条**变异无效**（不是闸弱）。代码留着并注明了理由
   （abort 之后仍可能因别的原因抛，那时标 `failed` 是终止原因说谎）。

## R14：run ↔ 业务实体关联

> R25（`spec/session-events.md`）已定：**事件词表封闭、领域态不进日志**，关联走 `session/labels`
> （log-only 信封）+ **业务库存实体** + **按 label 查 run**。本节就是那句「按 label 查」的落地——
> R25 结尾原话：「`labels`（信封）+ 业务库存实体 + 按 label 查（run 注册表的 `meta` 已在位）就够了」。

### Problem Statement

清单 R14 的原话：要 `run ←→ 分析记录/修复记录` **双向可查**，「现在只能靠 logFile 文件名约定，很脆」；
建议形态 `RunInput.metadata`（任意标签）+ 可按 metadata 查 run。

本仓的对应物在 R10 就建好了类型——`StartRunInput.meta` / `RunRecord.meta`（`run-registry.ts:33`）——
但**从来没有人写它、也没有人能查它**。**改前**实测（`RunFilter` 与 `RunRecord.meta` 的行号改后仍是
`run-registry.ts:53` / `:33`；`server.ts` 那两处已随本片下移，改后分别是 `:1144` 与 `:2607`）：

- `server.ts:1108` 的 `runs.start({ sessionId, logFile, ...principalId })` **不传 meta**；
- `RunFilter`（`run-registry.ts:53`）只有 `sessionId / logFile / status / principalId`，**没有 meta**；
- `?meta=` 在 `/runs`（`server.ts:2570`）里不存在。

即：`meta` 只是类型与单测里的一条预热（`run-registry.test.ts:92`），HTTP 侧**既写不进也读不出**。
产品要"这条记录的任务在跑吗"，只能自己拿 logFile 文件名去猜——正是清单说"很脆"的那条路。

### Solution：三条，各司其职

1. **写**（产品为**这一次 run**命名）：`/chat` 请求体增可选 `meta?: Record<string, string>`。
   产品是在"记录 42"这个按钮上触发 run 的，它当下就知道关联，随请求给出最直接。
2. **兜底快照**（会话级默认）：请求没给 `meta` 时，run 的 meta = **开跑那一刻该会话的 labels**
   （`labelsOf(日志快照)`）。会话本身就是信封（R25）——"这个会话属于记录 42"不该让产品每条消息重复一遍。
3. **查**：`GET /runs?meta=k=v`（可重复，**全部满足**）。`/runs/:id` 回 `run.meta`、`GET /sessions`
   回会话 `labels` ⇒ **双向**：run → 实体（run.meta / session.labels）；实体 → run（`?meta=`）。

`RunFilter` 增 `meta?: Readonly<Record<string, string>>`，语义是**子集匹配**（给的每一对都要相等；
`{}` = 不过滤；record 没 meta 时只被空过滤命中）。

### 决策（含「为什么不是另一种写法」）

**决策 1：run 的 meta 是「开跑那一刻的快照」；当前标签的真相仍在日志里。**
会话标签在 run 跑起来之后还能改（`/sessions/labels`，它拒绝在跑期间写），但 run 的 meta **不跟着变**
——它回答的是"**这次 run 当时**属于谁"，那正是"这条记录的任务"要问的。
**为什么不做成"查询时按 run 逐个读日志取最新标签"**：`/runs` 是列表端点，那样每次查询要按 record 读盘；
且它破掉 R10 决策 1（注册表**不持有正文、不碰 IO**）。快照是**有界复制**，不是第二真相。

**决策 2：显式 `meta` 优先，缺省才回落会话标签；`meta: {}` 是显式清空。**
两种来源**不是并列的**：显式 = 产品为这一次 run 命名；回落 = 会话级默认。
"写了空对象"与"没写"必须分开（与 `/sessions/labels` 的 `{}` = 清空同语义）——
都当成"没给"的话，产品**没有任何办法**起一条不继承会话标签的 run。

**决策 3：`/runs?meta=` 用 `k=v`（按**第一个** `=` 切分），**不做宽容匹配**。**
没有 `=`、键为空、**同一个键给两个值**，一律 **400**。最后一条尤其要紧：
`?meta=record=42&meta=record=43` 若按"后一个赢"处理，一次拼错的查询会**静默**变成另一个查询——
仓里一贯的口径是"拒绝对不认识的输入猜"，这里照办。

**决策 4：值里可以有 `=`，键里不能**（`k=a=b` ⇒ `{ k: 'a=b' }`）。
域名类值（URL、base64 填充）常带 `=`，把它们挡在门外是自找麻烦；键是产品自己起的短名字
（`record` / `kind` / `env`），限制它不痛。**这是个真实的取舍，写下来**（不是没想到）。

**决策 5：run meta 与会话标签共用一套词汇与上限**（`assertLabelsOk`：32 条 / 键 64 / 值 256）。
两处是「同一个 notion 的两个存放点」——另立第二套校验必然漂移（一处放宽、另一处还紧着）。
所以 `/chat` 的 `meta` 形状不合法时回 **400**（人话来自同一个 `SessionLabelError`），
`?meta=` 的查询也走同一条校验（33 对 → 400）。

**决策 6：不加"按会话标签 join 出 run"的端点。**
run 的 meta 已经是那个关联的快照。要做"这个记录下的所有会话/实体"是**产品读模型**的事
（R19 的边界：业务库由产品自带驱动、不得被 fold·决策链读，基座不替它 join 业务表）。

### 代价（如实记）

选"快照"就有快照的代价：**标签设置得比 run 晚的那一次 run 不在 `?meta=` 的结果里**。
两个规避方式都由产品的调用顺序解决：①在起 run 之前设标签（`/sessions/labels` 本来就拒绝在跑期间写，
顺序天然成立）；②在 `/chat` 上直接带 `meta`。基座不替产品"事后回填"——回填等于把注册表变成可写历史，
那是第二真相的入口。

### 判据与验证（本片落的，全部实红过）

- **core（`run-registry.test.ts`，本片 +1 条）**：`list({ meta })` 子集匹配（一对命中 / 多对全中才命中 /
  值不同不命中 / record 没 meta 不被非空过滤命中 / `{}` = 不过滤）+ meta 子集过滤**叠加**既有过滤
  （会话 × meta）。
- **server（`runs.test.ts`，本片 +5 条）**：★ 显式 `meta` 走通（`/chat` 给 → `/runs/:id` 读得到 → `?meta=`
  过滤到，含**反例**：别的值查不到、与 `?status=` 叠加）；★ 缺省回落会话标签快照（先设标签再跑）；
  ★ `meta: {}` **不继承**标签、且与"没给"分得开；★ 快照语义（跑完再改标签，已结束那条 run 的 meta 不变、
  `?meta=<新值>` 查不到它）；★ 决策 4（值里带 `=` 的 URL 查得到——按**最后一个** `=` 切分会红）；
  ★ `?meta=` 三条 400（没有 `=` / 键空 / 同键两值）+ 33 对超上限 400 + `/chat` 的 meta 值非字符串 400。
- **变异 12 处，全部真红**（`.scratch/r14/mutate-r14.mjs`，还原后逐字节一致、基线退出码 0）：
  core 忽略 meta 过滤 / 用 `some` 代替 `every` / 只比键不比値；`/chat` 丢掉显式 meta / 不回落会话标签 /
  `{}` 当成"没给"；`?meta=` 解析了却不过滤 / 没有 `=` 放行 / 同键两值后一个赢 / 按最后一个 `=` 切分 /
  查询不走上限校验 / meta 值不校验类型。
- **活体验收（真服务 + 真模型，`node .scratch/r14/live.mjs <token>`）16/16 全过**：三条 run（显式 meta /
  继承标签 / 显式 `{}`）各自读到正确 meta；`?meta=` 正例各 1 条、反例 0 条；改标签后**不回填**已结束的 run；
  三条 400 的文案逐条打出。
- **一处我自己的脚本事故（记下来，免得再犯）**：活体脚本第一版把 `...init` 写在 `headers` **后面**，
  `init.headers`（content-type）把带 cookie 的那份整个盖掉 ⇒ 全程 401。**这是脚本的错，不是产品的**——
  产品侧同一串请求在修好后逐条通过。
