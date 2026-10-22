# 会话内模型切换（M2-7）：模型是**会话属性**，且落进日志

> 状态：**proposed（2026-09-16）**。上游证据：dsh `packages/api/session-controller/src/commands.ts:133`
> （`selectModel`）+ `src/catalog.ts`（`buildModelCatalog`）+ `src/index.ts:254/263` 两个 `@Remote`。
> **本片有一次契约演进**（新事件 `session/model-changed`），按 `spec/session-event.md` 的演进法则与
> `session/renamed` 的先例做：schema + fold + 判据同一提交。

## Problem Statement

模型由**环境/配置**决定（`DALUO_LLM_MODEL` / `config.json`），一个进程一个模型。页面上换不了：
想用便宜模型闲聊、用强模型啃难题，得杀服务改环境重开。dsh 那边这是**会话属性**（Session-local），
所以我们照它的形状做。

## Solution

### 决策 1：模型切换**落进会话日志**（新事件 `session/model-changed`）——一处与上游的分歧

上游 `selectModel` 只做两件事：`agents.selectForNextRequest(agent, selected)`（**运行态**，下一个请求生效）
+ `agentDefaultModel.saveSelection(selected)`（**全局默认**，失败只 warn）。**它不往会话日志里写**。
也就是说：在 dsh 里，「这条回答是哪个模型产的」在会话记录里**查不到**（只有当前默认值）。

我们**落日志**，因为在这个产品里那是要能审计的事实——与 `@` 引用那次的同一条理由：
真相是日志，而「谁产出了这句话」是事实不是显示状态。派生规则很轻：
**某条事件生效的模型 = 它之前最后一条 `session/model-changed`**（没有就是配置默认值）。

- 形状：`{ type: 'session/model-changed', model: string }`，`model` 非空（空模型名是用户错误，schema 层 fail loud）。
- fold：元数据事件（同 `session/renamed`）——投影 `state.model` 最新值、**不进 messages**、**compaction 不触碰**。
- 不进 messages 的后果要说清：模型切换不会以「某条消息」的身份出现在对话里（它不是对话内容，是会话配置）。

### 决策 2：模型目录 = provider 的 `/models` + 兜底；**探不到不是错误**

上游把「每个 provider 的模型清单」做成了 provider 分组 + **isolated provider failures**（一个 provider 炸
不影响目录）。我们是单一 endpoint，对应物就是：**清单取不到时回 `{ models, failure }`，不是 500**
（页面据此知道自己看的是**不完整**清单，而不是「就这些模型」）。

- 清单来源：`GET {baseUrl}/models`（OpenAI 兼容；复用同一个 baseUrl/apiKey/超时/fetch 注入）。
- 兜底并入：设置里的 `models.known`、**当前值**、配置默认值——**当前值永远在列表里**（否则 UI 会出现
  「当前模型不在可选列表」这种自相矛盾的显示）。
- 排序去重，`failure` 里给可读原因。

### 决策 3：校验口径（借上游「校验靠解析」）——**验过就说验过，没验就说没验**

上游 `selectModel` 先 `llm.resolveCallConfig` 解析，解析不过 → `session/model-unavailable`。
我们对应：

- `model` 非空必填（400 `bad-request`）。
- **清单取到了** ⇒ 要求成员资格，不在清单里 → 400 `model-unavailable`（这就是「验过」）。
- **清单取不到** ⇒ **接受任意非空名**，但响应里 `checked: false` + 原因（**不假装验过**）。

### 决策 4：生效粒度 = **下一个请求**（不打断正在跑的）

上游 `selectForNextRequest` 的语义原样借：切换是给**下一次** LLM 调用用的。`/chat` 开跑时决定用哪个客户端：

```
会话日志里的模型（最近一条 session/model-changed）
  ?? 设置 models.default
  ?? 客户端自带的模型（配置/环境）
```

机制用现成的 `LlmClient.withModel(model)`（同一 endpoint、同一 fetch/超时/重试，只换 model）——
它本来就是为团队异构议事会做的（`runner.ts:575` 的成员 `model` 字段），是这条能力的**同源先例**。

### 决策 5：同时存为默认（`models.default`），但失败不回滚选择

上游同款（切换也更新默认，失败只 warn）。我们的选择**已经落进会话日志**，所以即使设置写失败，
这个会话的模型也不会丢——如实回 `defaultSaved: false`，不假装存上了。

## Testing Decisions

1. **契约**：新事件的 schema 解析（空 model 拒）；fold 投影 `state.model` 为最新值；**不进 messages**；
   `current === foldSession(events)` 不变式仍成立；compaction 不触碰（沿用既有 compaction 判据的写法）。
2. **客户端的两个能力**：`withModel` 换 model 但**保住注入的 fetch/超时/重试**；
   `listModels` 解析 OpenAI 形状、非 2xx/坏 JSON → 抛（由端点转成 `failure` 而不是 500）。
3. **端点**：`GET /models` 清单 + 当前值在列表里；provider 失败 → 200 + `failure`（**不是 500**）；
   `POST /session-model` 落事件（读回日志核对）+ 写默认 + 返回 `checked/defaultSaved`；
   不在清单里 → 400 `model-unavailable`；空名 → 400；无 cookie → 401。
4. **端到端（最强的一条）**：切到 X 之后，**该会话的下一次 `/chat` 请求真的打到 X**
   ——用注入的 fetch 捕获请求体的 `model` 字段断言（不是看返回值，是看**真发出去的请求**）。
5. **变异**：①切换不落事件 ②`/chat` 不看会话模型（恒用配置默认）③清单取不到时也拒绝（把 `failure`
   当硬错）④不在清单里也放行（成员资格失效）。
6. **活体**：真服务上 `GET /models`、切一个会话的模型、发一条消息，核对请求里的 model 与会话日志里的
   `session/model-changed`；再切回来。

## Out of Scope（本片不做，附理由）

1. **推理档位（reasoning effort）/ 多 provider**：上游有 `provider` + `reasoningEffort` 两维；我们是单
   endpoint，加这两维要么引多 provider 注册表（另一片），要么给不存在的旋钮做 UI（空壳）。
2. **模型的上下文窗口随切换更新**：`contextWindowTokens` 目前随三键一起声明（2026-09-15 用户裁定），
   属于「配置提供商的属性」。切换模型时窗口要不要跟着改是**另一个判断**（我们不知道新模型的窗口），
   本片不猜；**如实记**这条缺口。
3. **每会话的 fallback 链 / 温度等采样参数**：同上，等有真实需求再定口径。
4. **模型目录的缓存与后台刷新**：上游每次 `modelCatalog()` 现取（provider 清单在其本地注册表里）；
   我们现取一次网络请求。真觉得慢再加缓存（先把语义钉住）。

## 演进：模型目录**按提供方分组**、选择**一体**、成员资格改 **advisory**（2026-09-19，用户实测驱动）

用户实测三个现象：「回复呢」（空回复）、「为什么这里切不了模型」、「切不了提供商」，并让我去看 dsh
（`D:\DesktopProjects\Nodejs\deepseek-harness`）怎么做的。三处都改了，其中两处是**翻面**。

### 一、决策 2 修订：目录**逐提供方探**，失败互相隔离

**改前**：`/models` 只探**当前那一条**连接、把结果摊成一张平表。某条探不通 ⇒ 整张表只剩
「当前模型」一项（那条老纪律「当前值永远在列表里」把它补上）⇒ 用户看到一个**只有一项的下拉**，
分不清是「坏了」还是「只有这一个」。这正是用户问「为什么这里切不了模型」的场景。

**改后**（对齐 dsh `packages/api/session-controller/src/catalog.ts` 的 `buildModelCatalog`）：
逐条提供方探（`llmRef.withConfig({baseUrl, apiKey}).listModels()`），**单个 provider 的失败被隔离**
——dsh 原话 *successful non-empty provider groups and isolated provider failures*。
响应里每组带自己的 `failure`，当前在用的那组标 `active` 并排最前：

```
groups: [{ id, name, baseUrl, active, models: [{name, contextWindowTokens}], declaredCount, probedCount, failure? }]
```

平表 `models` **仍然回**（老纪律：会话日志里记着的模型可能早不在任何目录里，它必须还能显示出来）。

### 二、决策 3 **翻面**：成员资格从「硬拒」改成 **advisory**

**改前**：「清单取到 = 验过 ⇒ 不在里面就 400 `model-unavailable`」。它把用户卡死过：目录探不到时
列表只剩一项，而那一项**也不在**探到的清单里 ⇒ 连唯一能选的那一项都切不动。

**改后**：选择**一律记下**，只如实回报 `found`（`true`/`false`/`null`=目录取不到、**不猜**）；
真正的把关交给**下一次请求**——上游不认会当场报错（见 `llm-transport.md` 的流内错误帧那条，fail loud）。
依据是 dsh 那条注释：*catalog membership is advisory, so a route serving a model it stopped advertising
is missing from the groups yet perfectly usable*。**代价如实记**：选一个上游不支持的模型现在会被记下来、
要到下一次请求才报错（改前是选的时候就拒）——这是有意的取舍：**目录不是真理，上游才是**。

### 三、新增：`{provider, model}` 是**一次选择的两半**（改前没有提供方入口）

dsh 的选择对象是 `ModelSelection { provider, model, reasoningEffort? }`（`packages/core/agent/src/model-selection.ts:17-24`）
——**提供方与模型一起选**，列表按 provider 分组。改前 daluo 的 composer 里**只有模型下拉**，
换提供方只能绕到设置页点「设为当前」（用户问「切不了提供商」）。

现在 `POST /session-model` 接受可选的 `provider`：给了就**顺带换提供方**（写 `activeProviderId` +
`applyActive` 热替换连接，与 `POST /provider {op:'activate'}` 同一条路），并复用它的两条守卫
（关掉的 → 409；不存在 → 404）。页面上是原生 `<optgroup>` 分组的下拉，
**`option.value` 是「提供方 + 模型」的唯一键**——同一个模型名可以出现在多条提供方下（实测 `MiniMax-M3`
两条都有），同值项在原生 `<select>` 里不可区分，任何按 `.value` 定位的代码都会选错那一条。

**换模型在会话里看得见**：事件仍是元数据（决策 1 的 `session/model-changed`，不进 messages），
但页面给了它一个**过程行标签**（`模型已切到 <model>`）。改前它露出的是原始 type 字符串。
dsh 为此专门补一条 user 消息（`modelSwitchNotice`）；我们靠已有的元数据事件 + 标签达到同一个读者价值，
不新增事件类型。

### 四、Out of Scope #2 **翻面**：每模型窗口**已经**驱动压缩

原文写着「切换模型时窗口要不要跟着改是另一个判断……本片不猜」。2026-09-19 做了（`web-ui.md` 决策 64）：
`ProviderModelEntry.contextWindowTokens` + core 的 `compactBudgetForModel(provider, model, fallback, env)`，
链是**模型级 > 提供方级 > 装配时那份**，在 run 装配处（唯一知道 `chosenModel` 的地方）算。

### 五、仍未做

- **目录缓存/后台刷新**（Out of Scope #4 仍然成立）：现在是**每次 `/models` 逐条并行探**——
  两条提供方实测各 ~0.3s，可接受；但提供方一多会线性变贵。dsh 有 `ModelCatalogDirectory`
  （共享 in-flight + `idle/loading/ready/error` 生命周期 + generation 失效），真觉得慢就照它加一层。
- **`reasoningEffort` 作为选择的第三半**：dsh 有（且模型元数据里报 `efforts` 与 `defaultEffort`）；
  daluo 的传输层没有这个档，不摆空下拉。

### 判据与变异

`packages/server/test/model-catalog.test.ts`（9 条）：分组与失败隔离（甲探不通、乙照样有目录）、
当前组排最前且带 `active`、平表仍含两家模型、`{provider,model}` 一体切换（活跃提供方换掉 + 落日志 + 持久化）、
**端到端**（换完提供方下一次请求真的打到新端点，看真发出去的 URL）、关掉的 409 / 不存在 404、
页面侧（optgroup 分组、唯一键、三样一起交、`found` 三态如实回报、过程行标签）。
`session-model.test.ts` 判据 3 **翻面**（advisory）。
**变异（规则必红过，各 2 条判据红、exit=1）**：①探测失败的 catch 改成 `throw`（失败不再隔离）；
②换提供方时不 `applyActive`（只改配置不改连接）。

### 六、呈现侧翻面：模型座位从**原生 `<select>`** 改成**自绘两级菜单**（2026-09-19，用户实测「样式不行」）

改前的做法是原生 `<select>` + `<optgroup>`（我当时选它的理由写着「零新控件、键盘/读屏天然可用」）。
用户看到实况后判定不行，并贴了 dsh 的形态作参照——理由是硬的：**两条提供方的目录加起来 210 个模型**，
原生下拉就是一长条**系统平列表**（一列两百行、分组名挤在顶上、宽度由系统定），既没有搜索也没有分组标题。

现在照 dsh 的 `ModelSelect`（`packages/client/ui-model-selection/src/client/ModelSelect.tsx:300-330`）做：

| 层 | 内容 |
|---|---|
| **根 pane** | `模型` 行（标签 + **当前值** + `›`）→ 下钻进模型列表；`管理模型` 行 → 打开**既有**的设置·模型页（不是新能力） |
| **模型 pane** | 过滤框 + 逐条提供方的**失败告警**（`<provider> 目录取不到：<原话>`）+ 按提供方分组的行（当前那条 `✓`、带窗口徽章） |

dsh 的模型 pane 还有 `loading` 与「错误条 + Retry」两态（它的目录是远程 RPC）；daluo 的 `/models`
是一次 fetch、页面侧没有重试语义，所以只保留**失败告警行**，不摆 Retry（摆一个点不动的钮就是假入口）。

**与参照的一处有意差异**：加了**过滤框**。dsh 的目录只有几个模型、用不着搜索；我们 210 个没有搜索没法用。

**纪律照旧**：面板 `position:fixed` 且**向上开**（composer 在底部），落点走 `menuOffsetUp` 且坐标先过
`toLayoutRect`（决策 62 的两套坐标）；点外面收起带 `isConnected` 守卫（重画过的点击节点会游离——
这个坑当天咬过两次）；键盘自己补上（原生 `<select>` 白送的 Esc/↑↓/Enter，自绘要自己实现）。

**座位标签的一条真 bug（活体抓到的）**：`glm-5.3` 在**两条提供方下都有**，而标签原先按「不在活动组就写它属于哪家」
逐个赋值 ⇒ **后一组覆盖前一组**，切到 codemaker 之后标签还写着 `· ai.yunxinapi.com`。
现在**先在活动组里找**：命中就不带后缀，只有它不在活动组目录里时才写归属。

**判据**：`model-catalog.test.ts` 新增 5 条（座位是按钮不是 select / 根 pane 两行 + 模型 pane 四件 /
键盘四键 / 标签归属先在活动组里找 / 落点走布局空间 + 点外收起守卫）；既有 3 条**翻面**
（判据 7 的「模型下拉」、骨架度量里 `#model` 的 select 皮 → `.modelseat` 的按钮皮、用量芯片的相邻关系）。
**活体**（2560×1271）：根 pane 读数 `['模型  glm-5.3', '管理模型  ›']`、面板 320×77（设计值）；
模型 pane 有搜索框、分组标题 `本地 codemaker（当前）` / `ai.yunxinapi.com`、210 行、当前项 `✓ glm-5.3 128K`；
**过滤 `opus-4-6` ⇒ 210 行缩到 5 行**；点一行 ⇒ 菜单自动关、`activeProviderId` 与 `runningBaseUrl` 都换、
回执「已切到 本地 codemaker / glm-5.3」。

## 演进：`message/assistant` 带上「当轮实际用的模型」（2026-10-13，`G8-30` 第 1 段）

- **补的洞**：决策 1 把「这条回答是哪个模型产的」定为要能审计的事实，但落地只覆盖了**切换**场景 ——
  `session/model-changed` 只在用户显式切模型时写（全仓唯一写入点 `server.ts:1868`），而**缺省模型只在配置里、
  不进日志**（`fold.ts` 的 `state.model`：缺省 `undefined` = 用配置默认）。⇒ 从没切过模型的会话（绝大多数）
  日志里推不出模型，**任何按模型解析单价/成本的读侧都只能算错** —— 这正是 `G8-26` 拆出的 `G8-30`
  （跨会话成本聚合）的**硬前置**。
- **落法**：给 `message/assistant` 加**可选** `model: string`（非空），值是**这一轮 request 实际发出去的 model**
  （`request-step.ts` 两处 append：工具轮与收尾轮都盖）。可选 ⇒ 既有事件零迁移、旧日志照读。
- **与 `session/model-changed` 的分工（不是第二真相）**：后者是**会话设置**（用户选了哪个模型；跨 run 持久、
  下一轮沿用），前者是**观测到的产出者**。两者可**合法不一致**：`before/request` 决策点改 model 时，
  落盘记的是**改后那个**（判据 ② 钉住）；配置默认改了之后，老日志仍如实说得出当时是谁产的。
- **边界（如实记）**：曾考虑「会话开始就写一条 `session/model-changed`」的**更省**落法，**未采用** ——
  它会把会话模型**钉死**（今天未切过的会话是每次跟随配置默认），那是行为变更，不该由一片观测能力带进来。
  本片**不改** `session/model-changed` 的切换语义。
- **判据**（`packages/core/test/agent/assistant-model.test.ts`，4 条）：① 真跑工具轮 + 收尾轮都带 model；
  ② `before/request` 改 model ⇒ 记改后的；③ 该字段**不进回传**（第二个请求的 assistant 消息里没有 `model` 键）；
  ④ 契约：带 model 原样解析保留（未知键被 strip 就会红）+ 旧日志缺它照读。
- **留痕**：`schema.ts` 是点名巨石，本片 +7 行已按闸的正路在 `scripts/source-budget.json` **显式入账**。

## 演进：切换入口从**只要 HTTP 页面**扩到 **CLI/TUI**（2026-10-16，TUI 刀16）

- **补的洞**：决策 1/4/5 只落在 HTTP 端点那一处（`server.ts:1984` 内联写 `session/model-changed`），
  **终端侧没有入口**——TUI 用户想把这一会话换成强模型，只能改全局配置再重启（那会连带改掉别的项目）。
  TUI 刀16 把 `/model` 接上（选择器面板），并顺带把 `/status` 从打印改成只读面板。
- **落法**：core 侧只加了 `ensureSession`（空日志补一条 `session/created`，幂等），写入复用既有的
  `setSessionModel`；壳侧 `tui.ts` 的 `switchModel` = `EventLog.restore` → `ensureSession` →`setSessionModel`，
  下一次请求由 `LlmClient.withModel(model)` **派生**客户端（决策 4 的机制，与团队议事会席位的成员 `model` 同源）。
- **为什么必须补 `session/created`**：`setSessionModel` 走 `requireSessionId`（fail loud）。开局就 `/model` 的会话
  日志是空的 ⇒ 用户看到的是「切不了模型」这种查不出原因的**假故障**；而只补 `model-changed` 不补 `created`
  更糟——runner 之后会因 `snapshot().length !== 0` 而**永远不再写** `created`（`runner.ts` / `search.ts` 都消费它）。
  这一条规矩原本在 runner 里内联着一份，本片收敛成 core 的 `ensureSession` 由两边共用（`runner.ts` 净减 8 行）。
- **与决策 5 的一处有意差异**：TUI 的切换**不动** `models.default`。选择是**会话属性**；悄悄改全局默认等于
  让一次会话内选择影响别的项目/别的会话——那是设置页该做的事，不是这里的副作用（HTTP 那份留给页面用，照旧）。
- **缺口（如实记）**：HTTP 端点那份仍是**内联**实现，且语义与 core 的 `setSessionModel` **不同**——
  它空日志时**回落到文件名**当 sessionId（不补 `created`），core 那份是 fail loud。两条路未合并；
  要合并得先决定「空日志补 `created` 还是沿用文件名」，那是行为变更，不该由 TUI 这一刀顺带带进来。
- **判据**：`packages/core/test/session/lifecycle.test.ts`（`ensureSession` 3 例：空日志落 seq 1 的 `created` /
  已有会话一个事件都不写且返回**历史** sessionId / 幂等）+ 真 pty e2e（`MOCK_LLM_MODELS=m,strong-9`：
  Esc 取消**一个事件都不写** → 打字过滤 → Enter 采纳 → 下一轮请求 **body 里的 `model`** 真变（看真发出去的
  请求，不看返回值不看屏）→ 日志里有且只有一条 `session/model-changed`）。

## 演进：换模型可以**跨提供方**（`session/model-changed` 增加可选 `provider`）（2026-10-19，TUI 刀53）

- **补的洞**：决策 4 的机制是 `LlmClient.withModel(model)` —— 它只换**模型名**，连接（baseUrl/apiKey）与
  提供方属性（`vision` / `charsPerToken` / `contextWindowTokens`）都留在原处。于是「换到另一家的模型」这件事
  在终端侧**做不出来**：面板里就算列出了别家的名字，采纳后请求还是打在旧家的端点。用户实机问「为什么没有写
  供应商呢」，指的是同一件事的两半——看不见来源，也切不过去。
- **落法**：`session/model-changed` 增加**可选**字段 `provider`（`ProviderEntry.id`）；`SessionState.provider`
  与 `model` 同生同灭（缺省 = 沿用当前提供方，老日志原样可读）；`setSessionModel(log, model, provider?)`
  追加事件时带上；TUI 跨家时 `resolveLlmEnv({providerId, model})` → `withLlmConfig(整份)` → 落日志。
- **只存 id，不存 baseUrl/密钥**：会话日志是会被分享/导入的产物，把连接信息（尤其密钥）写进去等于把凭据散出去。
  恢复会话时用 id 去**当前**用户配置里再查一次，查不到就明说（stderr 警告、不阻断换会话）——日志与配置各自演进，
  不能假设永远对得上。这也顺带保住了「日志可跨机器携带」这条性质。
- **为什么整份换配置而不是只换连接**：能力位与窗口是**提供方属性**。只换 baseUrl/apiKey/model 会把 A 家的
  `vision: true` 带到 B 家（模型以为自己看得见图，请求里却没有图——这是最坏的一种静默错），窗口停在旧家则
  压缩阈值算错（A 家 1M、B 家 128k 时按 1M 算 = 永远不压缩，直到请求被端点拒）。壳上那格 `ctx` 的分母
  也走同一份数（TUI 里切换成功后把新窗口推回壳），否则屏上读到的占比与真正的压缩阈值是两套口径。
- **别家不探测**：`GET /models` 要拿**当前连接的**密钥去问；别家的清单只取用户配置里**声明**的那份，没声明就在
  面板的 `note` 里点名。理由：探测别家意味着在切过去之前就把别家的密钥用起来（用户并没有授权那一刻的调用），
  而「哪些模型可用」本来就是提供方声明能覆盖的语义。
- **判据**：`packages/cli/test/tui-models.test.ts`（14 例，含「两家同名不去重」「别家只列声明」「读配置失败也
  照样探测」）+ `packages/core/test/session/fold.test.ts` 与 `lifecycle.test.ts`（`provider` 落 state / 空串
  fail loud / 老日志缺省沿用）+ 真 pty e2e（两家 mock 端点：切家之后请求**真的**打到另一家的 record，日志含
  `"provider":"p2"` 且不含端口与密钥）。

## 演进：模型路由与能力卡 —— 能力卡**已在**，自动路由**不做**（`P1-27` 取证，2026-10-21）

条目原话是「单一 provider，无路由层」（A§8.2；E§1.2）。取证后这句要分两半：

- **「单一 provider」不成立**：`/model` 已能**跨提供方**切模型（本片上方 `TUI 刀53` 那节），
  提供方条目自带 baseUrl/apiKey，`activeProviderId` 一换就整份配置跟着换。
- **「能力卡」已在**（这是条目里最实的那一项，早已落）：`ProviderModelEntry` 每模型可声明
  `contextWindowTokens`（窗口是**模型属性**，同名端点下 1M 与 128k 各按各的算压缩阈值）、
  `vision`（能不能吃图）、`charsPerToken`（token 密度，中文密集模型不能按 4 字符算），
  且都带**提供方级兜底 + 模型级优先**的两档解析（`windowTokensForModel` / `charsPerTokenForModel`）。
  真实生效面：压缩阈值、`/tokens` 压力、发图与否都读这几个字段，不是死字段。
- **「路由层」确实没有，而且不该做**：本仓的模型选择是**用户裁定**（`/model` 手切，切换落
  `session/model-changed` 事件）。按「任务类型自动反推模型」会带来一个更贵的问题——
  同一个会话里答得好 / 答得差，事后**无法归因**到底是提示、上下文还是悄悄换了模型。
  本仓最忌讳的正是这种「说不清是哪一步变的」；跨模型的强需求已经由**议会席位级异构**
  （每个席位可配 `model`，同模型自审等于没审）覆盖，那是**显式声明**的异构，不是隐式路由。

**重估条件**：真出现「同一类任务反复要人手工切模型」的实测（先量：一周内 `/model` 切换次数
与切换前后的会话主题），再谈「按任务类型给**建议**」——注意是建议（模型自己调 `/model` 之外
不接受隐式换），不是自动路由。
