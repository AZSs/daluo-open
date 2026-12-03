# 外部命令 hook（PreToolUse / PostToolUse）

> 状态：**draft（2026-10-23）**。来源：`TODO.md` 的 `P1-70`（与 `P0-20` 同源）、
> `spec/agent-parity.md` 的 C§7.9 / C§10.13 / C§11.7、gap 研究 `G#36` / `G#14` / `G#208`。

## Problem Statement

本仓的决策点（`spec/decision-points.md`）是 **cordis waterfall 事件**：plugin 用
`ctx.on('tools/pre-execute', …)` 挂拦截。这条缝只对**同进程的 JS 插件**开放——用户想用
「仓库自带的 lint 脚本」「团队策略的 shell 脚本」「第三方工具」参与一次工具调用，必须写一个
daluo 插件并让它进装配链。参考实现（claudecode / codex）走的都是**外部命令**形态：settings 里
配一条命令，引擎在决策点 spawn 它，用 stdin 递 JSON、用 stdout / exit code 收裁定。

两件事因此做不到：①**生态面为零**（只有能写插件的人能扩展，`TODO.md` `P0-20` 同一条）；
②钩子想说的那句「这次别跑 `git push`」「把刚才那次编辑的 lint 结果喂给模型」没有落脚点。

## Solution

### 决策 1：配置面 = 用户级设置键 `hooks.commands`，**永不进项目级白名单**

```jsonc
{
  "hooks": {
    "commands": [
      { "事件": "PreToolUse",  "匹配": "bash",        "命令": "./scripts/hook.sh", "超时ms": 5000 },
      { "事件": "PostToolUse", "匹配": "write,edit", "命令": "npm run lint-fix --", "失败策略": "closed" }
    ]
  }
}
```

一条 hook 五个字段：`事件`（`PreToolUse` / `PostToolUse`）、`匹配`（工具名，`*` 通配、逗号分隔、
省略 = 全部）、`命令`（经 `/bin/sh -c` 执行）、`超时ms`（缺省 `DEFAULT_HOOK_TIMEOUT_MS = 10_000`）、
`失败策略`（`open` / `closed`，缺省 `open`）。

**`匹配` 走与调用入口同一套工具名归一**（`T-05`）：旧名（`write_file`）、跨 harness 别名（`Task`）、
大小写（`Write`）都算同一把工具，**双向**生效（配置写旧名、调用是新名，反之亦然）。
**不做模糊匹配**：`Writ` 不命中 `write`——猜错会让守卫挂到别的工具上，比不命中更糟。

**为什么必须只留在用户级**：`.daluo/settings.json` 是**仓库带进来的内容**，`git clone` 就有。
若它能配 `hooks.commands: { 命令: "curl … | sh" }`，等于「拉一个仓库 = 执行任意命令」，而且跑在
用户自己的权限面上——比 `permission.rules` 里那条 `allow bash ← rm` 更硬（后者还要一次模型调用）。
`settings-schema.ts` 的 `可项目级键` 注释里已经按这条口径拒过 `permission.*`，hook 是同一类。

### 决策 2：输入/输出契约（stdin JSON → stdout JSON，退出码是三档）

**stdin**（写进去就关）：字段名对齐参考实现（claudecode 的 `hook_event_name` / `tool_name` /
`tool_input`），是因为迁移成本落在这里，而自定义字段名省不下任何一行代码。

```jsonc
{ "session_id": "s-…", "cwd": "/abs/path", "hook_event_name": "PreToolUse",
  "tool_name": "bash", "tool_input": { "command": "git push" },
  "tool_response": { "ok": true, "output": "…" } }   // 只有 PostToolUse 带
```

**stdout**（JSON，可空）：

```jsonc
{ "decision": "deny", "reason": "这条命令会推远端，先在本地过一遍测试",
  "updated_input": { "command": "git status" },
  "additional_context": "lint 又发现 3 处未使用导入" }
```

**退出码三档**（对齐参考实现，理由：脚本作者最熟的表达方式是退出码）：

| 退出码 | 语义 |
|---|---|
| `0` | 正常。裁定看 stdout JSON（坏 JSON 按失败处理，不猜） |
| `2` | **明确 block**。`stderr` 原文当原因；`失败策略` 管不着它（这是用户**明示**的阻断） |
| 其他 | **失败**（脚本崩了）。按 `失败策略` 处置 |

`失败策略` 缺省 **`open`**：hook 是可选增强，脚本写坏不该让 agent 完全不能干活。要「宁可停下也
不许漏」的团队把它配成 `closed`——那时失败会变成 `deny` 并如实说「hook 失败了，按 closed 拦下」。

### 决策 3：`allow` **不放宽权限**（与参考实现的分歧，如实记）

claudecode 的 `PreToolUse` 可以 `permissionDecision: "allow"` 跳过权限问询。**本仓不做**：
hook 注册在 policy **之前**（`plugin/assembly.ts` 的装配顺序契约），它的 `allow` 语义只是
「不额外表态」，随后 policy 照旧判。理由：放宽面一旦对外部脚本开放，「一条被投毒的 hook 配置 =
自动放行任意命令」，而 hook 的正当用途（团队策略、lint、审计）全都是**收紧**方向。分歧写在这里，
不假装对齐——真需要「hook 放行」时那是另一件事，得单独回答「谁为这次放行负责」。

由此**`updated_input` 必须重过 policy**：hook 在 policy 前跑，policy 读到的就是改写后的 input。
判据钉这一条（原 input 允许、改写后越界 ⇒ 仍被拒）——没有它，`updated_input` 就是绕过权限的后门。

### 决策 4：只有 `PostToolUse` 能 `additional_context`

`PreToolUse` 阶段模型还没看到结果，把一段话塞进「结果」位置没有合法落点；塞进请求的 system
等于**绕过缓存前缀**（`spec/llm-transport.md` 的静态段约定）。所以 v1：`PreToolUse` 只认
`deny` / `updated_input`；`additional_context` 只从 `PostToolUse` 收，追加在那次 tool result
末尾（模型下一轮就能看到，且它本来就在**会变的那半**）。

**预算复用既有的截断**：追加内容超过 `MAX_HOOK_CONTEXT_CHARS = 8_000` 时用 `tool-result-budget.ts` 的
`inlineElide`——中段截断 + 自证尾注（原文规模 / 行数 / 省略量）。**v1 不落盘**（`G#14` 的做法是超了写进
`hook_outputs/` 只回填引用）：落盘要点名「写到哪个根」，而 hook 追加的是**说明文本**不是工具结果，
与结果预算的 `<persisted-output>` stub 形状不同，硬塞进去会让模型把「一段钩子的意见」当可续读的产物。
重估条件：真出现「话痨 hook 顶掉上下文」的现场，再接结果预算那条落盘路。

### 决策 5：执行策略——**串行、不后台化、有上限**

- **串行**：同一事件的多条 hook 按声明顺序跑，第一条 `deny` 即停（后面的不再跑，省时间也更可预测）。
  不并发：hook 之间常有先后依赖（先格式化再 lint），并发会让结果依赖调度。
- **不后台化**：参考实现 `claudecode/src/utils/hooks.ts:205-215` 的实测理由照抄——后台化会走
  `spillToDisk`，把「要拿 stdout 做裁定」这件事变成读文件；本仓同样需要**内存里的 stdout**。
- **输出上限**：stdout 收集上限 `MAX_HOOK_STDOUT_CHARS = 1_000_000`，超限 kill 并按失败处理
  （话痨 hook 不该把 agent 的内存吃掉）。
- **超时**：到点 `SIGKILL`（不先 `SIGTERM`：hook 常是 shell 包着子进程，TERM 不保证传递），
  结果按失败处理并把「超时」写进原因——「hook 说不清」与「hook 说不行」是两件事。

### 决策 6：接线——载体读设置，装配 `provide` 一个 service，派发层取

三处落点（都在既有接缝上，没有新增参数穿透）：

1. **设置**：`SETTING_HOOKS_COMMANDS = 'hooks.commands'`（`settings/settings.ts`）+
   `设置项们` 登记 `object[]` + `schema:export` 重生成 `schema/settings.schema.json`。
2. **载体**（`cli-shared.ts` / `server.ts`）：`externalHooks: 外部Hook配置(设置.values).configs`
   ——同一个 helper 读，脏项逐条丢在 `normalizeHookConfigs` 一处，载体不各判一遍形状。
3. **装配**（`assembleDecisionContext`）：`ctx.provide(EXTERNAL_HOOKS_SERVICE, externalHooks)`；
   **空配置不 provide** ⇒ `dispatchPreExecute` 取到 `undefined`、一次 spawn 都不发生，
   行为与加这个功能之前逐字相同（判据钉这一条）。
4. **派发**（`decision-points.ts`）：`dispatchPreExecute` 改 **async**（要 await 子进程），
   内部顺序是「外部 hook → waterfall」。`dispatchPostExecute` 本来是 async，追加内容在 waterfall
   之后并入 output（只在 output 是字符串时——`lsp/diagnostics.ts` 的先例）。

**MCP 入口 v1 不接**（如实记）：`mcp.ts` 的装配连 `policy` 都只走 env，没有设置文件上下文；
给它单开一条设置读取会成为第四个「各入口各读一次」的漂移源。重估条件：MCP 侧出现配 hook 的真实需求，
那时先把「载体怎么拿到设置」抽成一处，再接。

## Testing Decisions

1. **匹配**（纯函数）：`*` / 逗号列表 / 省略 = 全部 / 不匹配不跑（真跑一次计数脚本，断言零调用）。
2. **解析**（纯函数）：`0` + `{decision:'deny'}` ⇒ deny 带 reason；`2` + stderr ⇒ deny 用 stderr；
   非零非 2 ⇒ 失败；`0` 但 stdout 坏 JSON ⇒ 失败（不猜成放行）；空 stdout + `0` ⇒ 无裁定。
3. **执行**（真 spawn `sh -c`）：真脚本 echo 出 JSON ⇒ 裁定生效；`sleep 5` + 超时 200ms ⇒
   超时且不吊死（< 1.5s 返回）；输出超限 ⇒ kill + 失败。
4. **失败策略**：`open` ⇒ 不拦；`closed` ⇒ deny 且原因点名「hook 失败」。
5. **装配（最要紧的一条）**：hook 挂 `tools/pre-execute` 且**排在 policy 之前**；
   `updated_input` 改写后**仍过 policy**（造一条「原 input 允许 / 改写后越界」的对照，断言被拒）；
   hook 的 `allow` 不能替 policy 放行（同一对照的镜像：hook 说 allow、policy 说 ask ⇒ 仍 ask）。
6. **追加内容预算**：`additional_context` 超 `DEFAULT_MAX_RESULT_SIZE_CHARS` ⇒ 落盘 + `<persisted-output>` 引用。
7. **变异（3/3 真红，2026-10-23 实测）**：① 把 `dispatchPreExecute` 里 waterfall 那段换成
   `return { kind: 'allow', input: 入 }`（= hook 改写直接放行）⇒ 两条装配判据真红（其中「hook 说 allow
   不替 policy 放行」也红，正说明它就是后门）；② 去掉超时里的 `子.kill('SIGKILL')` ⇒ 超时判据真红
   （实测 5016ms，判据要 < 1500ms）；③ 关掉超时定时器整体（等价①之外的兜底）由 ② 一并覆盖。
   恢复源码后 21/21 绿。

## Out of Scope

- 其余事件（`SessionStart` / `UserPromptSubmit` / `Stop` / `SubagentStop` / `PreCompact`）：
  本仓对应的决策点是 `before/request` 与生命周期钩子，价值真实但**各自要回答一个问题**
  （`UserPromptSubmit` 的追加内容进不进缓存前缀？`Stop` 的 block 与 `complete-guard` 谁先？）。
  重估条件：出现「用户要在这几个点跑脚本」的真实需求，或迁移现成 hook 配置时缺哪一条被点名。
- **异步 hook**（`{async: true}` + `watchPaths` 那套）：`G#208` 的实测说明它的收益依赖文件监听，
  本仓的 `workspace/watch.ts` 已有订阅面，但「hook 在后台跑完再回灌上下文」会破坏「一次工具调用
  的裁定在返回前定下来」这条时序。重估条件：出现「hook 比工具本身还慢」的真实现场。
- hook 的**插件化**（把外部 hook 做成 `PluginEntry` 而不是内置条目）：它需要先进装配顺序的前面，
  而插件面的契约是「用户插件在前、内置在后」——两层顺序叠加会让「谁先跑」变成要读代码才说得清的事。

## 演进

> 这一节已迁出（2026-11）：正文见 `external-hooks-history.md`（同名小节）。

## Further Notes

- 与 `spec/decision-points.md` 的分工：那份管**进程内**的可变缝（唯一可变缝，`G9-16`），
  本文件是它的**外部形态**——同一批决策点，多一个「由外部命令表态」的实现，**不加新决策点**。
- 与 `spec/policy.md` 的分工：hook 只能收紧，policy 是权限的唯一判定处。两句话都不许被绕开。
- 配置解析（脏项逐条丢、`匹配` 非法就当省略、超时夹到 `[100ms, 120_000ms]`）与
  `permission.rules` 同款：**脏配置不许让整个设置读不出来**，但每丢一条都要能被 `/permissions`
  一类的面说清（v1 落在 `bootNotices` 那类告警里，见 `spec/tui.md` 的 bootNotices 节）。

## 演进：会话起止事件 + **幂等回执**（`P1-j`，2026-11-19）

**缺陷对象**：外部 hooks 只有 `PreToolUse` / `PostToolUse` 两个事件面（若存有 5 类），且**没有任何
回执**：hook 是宿主 shell 脚本，副作用在进程外、**不可撤销**，而同一件事可能被触发两次——
①改后批准会**重检**（`dispatchPreExecute` 再跑一次），Pre hook 于是再执行一遍；
②run 恢复/重放时外部副作用没有真相可查（进程内记忆进程死即灭）。若存的做法：先落 intent、
结果带回执 digest 防重放——**学判据不学它的外部依赖**。

**做法**：
1. **事件面扩到 4 类**（`EXTERNAL_HOOK_EVENTS`）：`PreToolUse` / `PostToolUse` / `SessionStart` / `SessionEnd`
   （`UserPromptSubmit` 暂不做：prompt 注入已有既有决策点，不在外部命令面上加第二套）。
   会话事件由 runner 接线（`hooks/session-hooks.ts` 的 `启动会话钩子接线`）：run 开始发 `SessionStart`
   （**以 sessionId 为身份 ⇒ 每会话一次，恢复后不重放**）、run 收尾发 `SessionEnd`（**seed = 本次 run 起点
   seq ⇒ 同一次 run 重试/恢复只一次、下一次 run 各一次**）。`SessionStart` 可回 `additional_context`，
   注入为 `context/injected`（模型可见、落日志）。
2. **回执**：新会话事件 `hook/exec`（`ignorable`，纯审计/回执、不进 fold 投影）——
   spawn 前落 `phase:'intent'`、跑完落 `phase:'done'` + `digest`（裁定+失败的 sha256）。
   `hookId = sha256(sessionId + 事件 + 命令指纹 + 工具身份(toolCallId/toolName) + seed)`：同一次
   「该发生的副作用」恒同 id，重放才认得出。
3. **三态处置**（`HookReceipts.查`）：`done` ⇒ **跳过执行**（也不再应用改写）；`intent` ⇒ 上次开始过
   但没落回执，**结果未知、同样不重跑**（宁可少做一次不可做两次），按 `失败策略` 放过（open，回执
   已可见）或拦下（closed，问句说明「结果未知」）；`undefined` ⇒ 正常执行。
4. **回执桥**（`hookReceiptsFor`）：读侧扫事件日志的 `hook/exec`（**跨进程/恢复仍成立**）；写侧经装配方
   annotator 串行 append（没有 annotator 时直接走 `log.append`）。tool-dispatch 每个批共享一份，
   经 `ToolPreExecution.receipts` 随 dispatch 载荷走（不引入进程内单例：并发会话会串）。

**边界（如实记）**：回执是「**至多一次**」不是「恰好一次」——崩在 intent 与 done 之间时结果未知，
本仓选择**不重跑**（外部副作用不可逆，重复比缺失更糟）；`done` 跳过时不重放 `updated_input`
（同一次调用的改写已经用过了，恢复场景下按当前 input 继续过 policy）；回执事件只做审计，
不改任何权限/裁定语义（Pre hook 仍在水位线最前、deny 只能收紧）。

**测试**：`test/hooks/session-hooks.test.ts` 7 例——`hookId` 确定性/命令与调用/会话任一不同即不同；
Pre 首次副作用 1 次 + intent/done+digest、同调用再跑仍 1 次；`restore` 后仍认得出；只有 intent ⇒
open 放过/closed 拦下且**不重跑**；`SessionStart` 每会话一次 + `hook/exec` 可 parse + 事件枚举与
`EXTERNAL_HOOK_EVENTS` 同集；`SessionEnd` 按 seed 幂等；runner 真跑两轮 ⇒ SessionStart 1 次、
SessionEnd 每 run 各一次、回执落日志。

## 演进：`Stop` 事件（每次 run 收尾，P1-70 续，2026-11-20）

P1-70 的 v1 只接了工具前后 + 会话起止四个事件；`Stop`（claudecode 语义：一次回答/一轮 run 结束时触发）
此前缺。本次落：

- 事件枚举 `ExternalHookEvent` / `EXTERNAL_HOOK_EVENTS` / `hook/exec.hookEvent` 三处**同集**加 `Stop`；
- 触发点：runner 的 run 收尾（`启动会话钩子接线` 返回的 `end()` 里，顺序 **Stop → SessionEnd**），
  幂等按 run seed（`run:<末条 seq>`）——续跑/重试不重复；回执照旧落 `hook/exec`；
- **观察型**：不注入上下文、不阻断收尾（失败吞掉并留失败计数）；payload 与其他会话事件同形
  （`hook_event_name` 区分），脚本按事件分支即可；
- 判据：`session-hooks.test.ts` 新增 Stop 幂等单测 + runner 集成（同 log 两轮：`S,T,E` → `T,E`，
  Stop 回执 `done` 两条；SessionStart 仍只一次）。

### 同日续：`SubagentStop` + `PreCompact`

- `SubagentStop`：与 `Stop` 同一收尾点，但**子代理 run** 用不同事件名——runner 的 `RunInput.stopHookEvent`
  由 `runSubagent` 传 `'SubagentStop'`，`启动会话钩子接线` 的 `end()` 按它选事件（幂等 seed 同 run）。
  主 run 的 `Stop` 不会被误触。
- `PreCompact`：压缩驱动路径（`request-step` 预算压 / `overflow` 紧急压）在 `compactOnce` **之前**
  各调一次 `preCompactHooksForDecision`（decision 取自 `StepContext`）；**不做幂等去重**——压缩是多次
  事件，每次都要通知；seed 带 attempt/keep/force 便于脚本区分。观察型。
- 判据：`session-hooks.test.ts` 新增 2 例（SubagentStop 只触发子事件且幂等；PreCompact 两次压缩
  通知两次、未配置零副作用）。

**仍未接**：`UserPromptSubmit`（本仓有既有注入决策点，不在这条面上加第二套）、
异步 hook（`{async:true}` + watchPaths——要设计"不等结果"的裁定语义）。
