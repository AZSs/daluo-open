# 插件贡献工具（宿主侧接缝）

> 状态：**proposed（2026-09-16）**。承接 `spec/plugin-system.md`（装载）与 `spec/plugin-ui.md`（页面面）。
> 本片补上插件**最实的一件能力**：给 agent 加一个工具。用户 2026-09-16「继续」＝按清单往下做这一件。

## Problem Statement

插件现在能拦决策点、能往页面加设置行，但**不能给 agent 加工具**——而"给 agent 加能力"才是插件的第一诉求。
工具面今天是 `assembleTools()` 一处装配（`packages/core/src/agent/assembly.ts`），插件够不着。

**为什么不能顺手做**：`ToolRegistry` 是**普通类**、**per-run** 新建（`spec/tool-registry.md:12` 明写：
「它是工具名 → 定义的状态，非 DI 分发器；per-run 新建，与 cordis fiber 生命周期错位」）——
所以「插件注册工具」要选一个与 fiber 生命周期一致的**落点**，不能把 registry 本身变成服务。

## Solution

### 决策 1：插件给的是**完整 `Tool` 对象**，不另立契约

`register(tool: Tool)`——`Tool` 是本仓已有的工具契约（`packages/core/src/agent/tool.ts`）。
不引入「插件工具描述符」，因为那会造出第二份契约：`readOnly` 必填、`present` 必须是纯函数、
`maxResultSizeChars` 是执行旋钮不进 LLM……这些约束**必须原样继承**，否则插件工具就成了契约的例外。

### 决策 2：注册面 = ctx 上的 `pluginTools` 服务（与 `pluginUi` 同款）

`PluginToolRegistry extends Service`，名字 `pluginTools`；插件 `inject: ['pluginTools']` 消费。
生命周期理由与 `plugin-ui` 完全一致（注册项跟装配走、卸载即消失），**并且**：
`inject` 缺席时 cordis 的光纤会停在 PENDING ⇒ 审计会报出来（不静默）。

**校验放在注册时**（形状错当场报，别等 dispatch 才发现）：`name` 非空、`run` 是函数、
`readOnly` 是**布尔**（必填——`tool.ts` 的原文是「强制显式声明副作用，消除按工具名猜只读与否的 if 链」，
插件工具不该有豁免）、`parameters` 是对象、`present` 给了就得是函数。
**插件内重名**：后注册的报错（不静默覆盖，同 `pluginUi` 与 loader 的口径）。

### 决策 3：与**内置**工具重名 → **拒绝并报错**（不静默覆盖）

这是本片最重要的一条，理由不是洁癖：**policy 是按工具的 `meta` 做判定的**（readOnly / shell / pathScoped）。
一个插件把工具叫 `bash`，就会让「policy 看到的工具语义」与「实际执行的东西」分离——
那是绕过安全面的正门。所以合并时撞名**一律抛错**，消息点名两个来源（内置 vs 插件），
让作者改名（想覆盖内置能力应当走配置/开关，不是抢名字）。

### 决策 4（R24 起为 **4'**）：合并发生在**装配内部**，载体不许自己拼

`mergeTools(builtin, plugin): Tool[]` 仍是纯函数（core）：内置在前、插件在后、撞名抛错。
**但"谁来调它"变了**：

- **改前**（本决策的原话）：三个载体各调一次（CLI 在 `setupSession` 的产物里、server 在 `/chat` 里、
  MCP 在注册 registry 前）——「调用点分散但判定只有一份」。需求清单 **R24** 点名的正是这个形态的代价：
  **「再加一个 carrier 就再漏一次」**（自己拼表就会漏掉撞名判定 ⇒ 插件工具悄悄覆盖内置工具，
  那是绕过安全面的正门）。
- **现在**：合并搬进 `assembleDecisionContext` **内部**，`DecisionAssemblyInput.builtinTools` 是
  **必填入参**，载体拿到的 `plugins.tools` **已经是合并结果**。⇒ 「忘了合并」不再可能：
  忘了传内置工具表**编译器先报**（本仓一贯口径：能交给类型挡的就不靠自觉）。
- **判据跟着翻面**：`packages/core/test/plugin/wiring.test.ts` 那条从「三个载体都要含 `mergeTools(`」
  改成「**都不许含** `mergeTools(`，且都要把 `builtinTools` 交给共用入口」。
- **顺带修掉一处既有缺陷**（落地 R24 时逮到）：CLI 的 `escalate` 工具原先 `push` 在
  `const tools = [...plugins.tools]` **之后**，而 `mergeTools` 是**拷贝**一份 ⇒ 它只进得了
  `assembly.tools`，**真正交给 runner 的 `tools` 里从来没有它**（低档 profile 下模型永远看不到升级能力）。
  既有判据断言的是 `s.assembly.tools`（**钉错了对象**）所以一直绿着——现在判据钉 `s.tools`
  （真正交出去的那份），且升级工具的 push 挪到合并**之前**（两份都对）。
  **教训**：判据要钉"被消费的那份数据"，不是"顺手能拿到的那份"。

### 决策 5：插件工具**继承既有的决策点面**，不是后门

插件工具与内置工具走**同一条 dispatch 链**：`tools/pre-execute`（policy/ask）→ `tools/execute`（guardian）
→ `tools/post-execute`（后置诊断）→ 结果预算/落盘。判据里各钉一条，避免"插件工具绕开策略"这种假想变成事实。

**但有一条现存缺口要如实记**（探针证据，2026-09-16）：

```
profile=read-only   → {"kind":"allow","input":{"url":"https://example.com"}}   ← 非路径、readOnly:false
profile=workspace   → {"kind":"allow",…}
profile=danger-full → {"kind":"allow",…}
对照 write_file（pathScoped）→ {"kind":"ask",…}      ← 路径类是对的
```

即：**非 bash、非 `pathScoped` 的副作用工具在当前 policy 下每一档都放行**，插件工具与内置的
`web_fetch` 同类（它注释里说 read-only 档已由 `readOnly:false` 修好——**实测没修**，那次改动只覆盖了
plan 模式与 MCP 暴露面）。**本片不改 policy**：那是改既有工具（`web_fetch` 等）的行为，属单独一次拍板
（见 Out of Scope 与「待拍板」）。插件工具因此**与内置工具同命**——不因为它是插件就更危险，也不更安全。

### 决策 6：插件工具**不注入系统提示行为**，但呈现面自动受益

`capability` 是给内置工具注入行为指引的档位（memory/todo/goal/…），**没有插件档**——
所以插件工具只把自己交给模型（name/description/parameters 照常进请求），不额外塞 prompt 段落。
理由：插件的行为指引应当写在它自己的 `description` 里（那是模型看得到的地方，也是唯一不失真的地方）。
若插件给了 `present`，则**照常**进 `tool/result.present` 落日志，页面那套工具卡自动用它（无需页面改一行）。

## Testing Decisions

1. **注册表**：注册后可 `list()`；形状问题（缺 name / `readOnly` 不是布尔 / 没 run / parameters 非对象 /
   `present` 非函数）注册时即报；插件内重名报错；disposer 幂等且注销后消失（阳性对照：不注销时在）。
2. **`mergeTools`**：不撞名 → 拼接且顺序稳定（内置在前）；**撞名 → 抛错且消息含工具名与"内置/插件"归属**；
   空插件列表 → 原样返回（不复制无谓开销）。**变异**：去掉撞名判定 ⇒ 用例转红。
3. **装配顺序**：`pluginTools` 服务在用户插件之前提供（`inject: ['pluginTools']` 的插件是 active；
   阳性对照：去掉这条 ⇒ 审计里是 pending 并点名缺 `pluginTools`）。
4. **端到端（本片最硬的一条）**：带插件的真会话里，**模型调用插件工具且真执行**——
   从会话日志取证据：请求里出现过该工具名（`message/assistant` 的 tool-call）、`tool/result` 是它的输出。
5. **继承策略（不是后门）**：同一个插件工具在 plan 模式下被 policy 拒（`readOnly:false` 触发只读护栏），
   在正常模式下放行；再配一条 `tools/post-execute` 的旁证（诊断链同样经过它）。
6. **结构门**：三个载体都用 `mergeTools`（不再有把 `assembly.tools` 直接喂给 runner/registry 的手写路径）。

## Out of Scope（附理由）

1. **改 policy 让非路径副作用工具在各档降 ask**（决策 5 那条缺口）：**属单独一次拍板**——它会改既有工具
   （`web_fetch` 等）的行为，不是插件面能顺手决定的。**建议**：把 `pathToolAutoApprove` 那类判定扩到
   `readOnly === false && !shell && !pathScoped` 的工具（read-only/workspace 档 → ask），并在提交信息里
   显式写明这是对既有工具的行为收紧。
2. **插件工具的更细粒度权限**（只允许某插件在某个 profile 下出现、按来源记审计）：今天插件 = 配置作者 =
   同一信任域，不假装有隔离。
3. **热增删**（运行中加/卸工具）：装配是启动期的事；重启即可。
4. **工具的 UI 呈现让插件自带渲染器**：那是页面侧路线（`spec/plugin-ui.md` 的 `kind` 扩值），另做。
5. **插件工具的参数 schema 校验增强**（更严的 JSON Schema 支持）：沿用现有校验。

## 已拍板（2026-09-16，用户「继续」＝同意按建议修）

**已修**：`Tool.external` 显式声明 + policy 档位 gate（`spec/policy.md`、`spec/tool-registry.md` 演进）。
修法**不是**「非路径副作用就 ask」——实测那会误伤 subagent / workflow / remember / verify / send / stop
（9 个里只有 `web_fetch` 真出网）。**插件工具 `external` 必填**（同 `readOnly` 的理由，且更硬：
第三方工具默认该被当成"会出网"，让作者显式说"我不出网"，而不是宿主替他假设）。
行为收紧：`web_fetch` 在 read-only / workspace 档从 allow 变 ask（缺省 danger-full 不受影响）。

## 待拍板（停下等授权）

1. **把 profile 档位 gate 扩到非路径副作用工具**：现状是只有 `bash`（`bashAutoApprove`）与
   `pathScoped` 工具（`pathToolAutoApprove`）受档位约束，非路径的 `readOnly:false` 工具在**每一档都放行**。
   **建议**：对 `readOnly === false && !shell && !pathScoped` 的工具，read-only / workspace 档降 `ask`
   （与路径类同款口径）。**代价要明说**：这是对**既有工具**（`web_fetch` 等）的行为收紧——
   它们会开始在低档下问用户；提交信息里必须显式点出，且要补一条判据（把 `pathToolAutoApprove` 的
   对应断言搬一份到非路径支）。

## 演进

### 1. 落地（2026-09-16，本笔）

- `packages/core/src/plugin/tools.ts`：`PluginToolRegistry`（cordis Service，同 `pluginUi` 口径）、
  `toolProblem` 形状校验（`readOnly` 必填照抄 `Tool` 契约）、`mergeTools`（撞名抛错）、`pluginToolsProvider()`。
- 装配顺序改为 **`plugin-ui` → `plugin-tools` → 用户插件 → 内置**；`DecisionAssembly.tools` 给出插件工具。
- 四个消费点全部走 `mergeTools`（判定只有一份）：`cli-shared.setupSession`（`SessionSetup.tools` = 合并结果，
  run/chat/tui 三处改用它）、`server.ts` 的 `/chat`、`mcp.ts` 的 registry 注册前。
  结构门 `wiring.test.ts` 断言这几个载体都出现 `mergeTools(`。
- 判据 14 条（core 9 / server 2 e2e / 结构门 3）；**变异 3 条全红**（去掉撞名判定 / 去掉 readOnly 必填 /
  注册表条目排到最后），每条还原后 md5 一致。

### 2. 真跑（2026-09-16）

配置在仓库外（`/tmp/daluo-plugin-realrun/tools/plugins.ts`，指向 `fixtures/plugins/tool-contrib.ts`），
真 provider 跑一轮，提示词要求模型用 `plugin_echo` 回显「你好」。审计行：
`plugin-ui / plugin-tools / tool-contrib / policy / guardian` 五条全 active。
留档日志用真实 `loadEvents`/`isToolCallPart` 回放得出：

```
这一轮模型调用的工具: ["plugin_echo","goal"]
plugin_echo 结果条数: 1
  output : "plugin-echo:你好"
  present: {"title":"插件回显：你好"}
```

即三件都通了：①工具进了模型的候选面（它真调了）；②dispatch 找得到它（结果是插件的输出）；
③插件的 `present` 纯函数进了 `tool/result.present`（页面那套工具卡无需改一行就用了它）。

### 3. 顺带查实的**既有安全缺口**（2026-09-16 当天随后修掉，见本节末与 `spec/policy.md` 演进）

决策 5 那条探针的原样输出（`packages/core/src/agent/policy.ts`，非路径工具 `readOnly:false`）：

| profile | 结论 |
|---|---|
| read-only | `allow` |
| workspace | `allow` |
| danger-full | `allow` |
| 对照：`write_file`（pathScoped）在 read-only | `ask` |

`web_fetch` 的注释写着「此前标 true 的真实后果……2026-09-13 修」——**那次修只覆盖了 plan 模式与 MCP 暴露面**，
profile 档位这条路没修（探针可复现）。插件工具与它同类，所以本片**不改 policy**：改它会动既有工具的行为，
属单独一次拍板（下面是建议）。
