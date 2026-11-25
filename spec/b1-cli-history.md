# b1-cli.md 的演进记录（2026-11 从 `spec/b1-cli.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

## 演进


### 2026-09-29：退出码规范化（`G9-03`）——输入错误 `42` / 轮数超限 `53` 单列

**问题**：`run` 收了尾但「没干完」时，`budget-turns`（轮数耗尽）与一般错误同为 `1` ⇒ 脚本/CI **分不出
「撞了轮数上限」和「网络挂了」**；而「输入错误」当时是 `2`，其码值只是本仓约定，不是从上游取的契约。
上游 gemini-cli headless 把这两类**单列**（`42` / `53`）。

**做法**：把码值收敛成**一张表**——新增 `packages/cli/src/exit-codes.ts` 的 `EXIT`
（`ok` 0 / `error` 1 / `config` 3 / `corrupt` 4 / `input` 42 / `turnLimit` 53 / `interrupted` 130），
`errors.ts`（含 `STOP_REASON_EXIT_CODES`）与八个子命令模块（`run` / `auth` / `memory-grants` / `queue` /
`rewind` / `session` / `workspace` / `worktree`）**一律改为引用常量**，不再散落字面量。

**破坏性变更（干净，不留兼容层）**：
- 输入错误的码 **`2` → `42`**（顶层 usage 与各子命令的用法错一并改，避免「同一语义两个码」）。
- `budget-turns` 的码 **`1` → `53`**；其余 stopReason 仍 `1`。
- 其余档（`0` / `1` / `3` / `4` / `130`）**值不变**，只在语义上明确它们同属「非 0 = 失败」这一族。

**边界（如实记）**：
- 不是所有 `2` 都属于本仓 CLI 退出码：`bash` 工具里被调命令的 `2`（`spec/bash-background.md`）、
  打包/闸脚本自身的 `2`（`spec/sandbox.md` / `spec/completeness-gate.md` / `spec/tech-stack.md`）
  **都不是 CLI 退出码**，一个都没动。
- `packages/cli/src/tui/keys.ts` 里那个 `return 2` 是 **UTF-8 字节长度**，不是退出码 —— 不动。

**判据**：`packages/cli/test/errors.test.ts`（`EXIT` 表逐值钉 + `budget-turns` → 53 + 其余档 → 1 +
唯一成功档 `plan-submitted`）、`packages/cli/test/exit-code-e2e.test.ts`（真子进程：撞轮次预算 → **53**；
**新**：无 prompt 的用法错 → **42**）。

### 2026-09-29：`run` 新增 `--output-format`（`G9-02`，结构化输出）

`daluo run` 多一个**带值选项** `--output-format <text|json|stream-json>`（缺省 `text`）。
契约、`result` 对象 schema、`stream-json` 的「**流 ≡ 日志**」不变式、stdout 卫生与失败语义
（失败不写半成品 JSON）**全文在 `spec/cli-structured-output.md`**，本节不重复。

对本文件的两点影响：
- §3 的 **flag 语义**多一个带值选项：`--output-format` **缺值 / 非法值一律 exit 42**（与 `--resume` 缺值同档），
  由 `parseCliArgs(args, { valueOptions: [...VALUE_OPTIONS, 'output-format'] })` 处理（`args.ts` 的
  `VALUE_OPTIONS` 改为**导出**，供子命令增量注册——不再抄第二份带值选项清单）；usage 文本同步列上。
- **`text` 档（缺省）行为逐字不变**（含 `日志: <path>` 仍在 stdout）——老档没有被顺手改掉。

### 演进：`--debug` 调试通道（2026-10-13，`TODO.md` 的 `G8-09`）

上游三家都有 debug 入口（claudecode `--debug`、`/debug-config`；codex `debug *`）。daluo 此前**没有统一的调试开关**——
要看「这一轮用的哪个模型、烧了多少 token、缓存为什么断」得去翻会话日志（`daluo log`）或自己 parse `stream-json`。

- **落法：只复用既有信号，不新开诊断源。** 那些事实**已经**在事件流里（`message/assistant.model` / `.usage`、
  `prompt/cache-break`、`session/model-changed`、以及 2026-10-14 追加的 `compaction/summary.summarySource`
  ——**压缩降级**那一档，`G1-43`）。`--debug` 走 `RunInput.onEvent`——**与 `--output-format stream-json`
  用的是同一条接缝**——把它们翻成一行一条写 **stderr**（`packages/cli/src/debug-channel.ts` 是纯格式化器，可单测）。
- **两条硬边界（有意）**：
  ① **不出正文 / 思维链**——只出模型名、token 计数、缓存断裂的**指纹**；调试通道一旦能出内容，它就成了泄漏面。
  ② **不认识的事件不发声**（`debugLine` 对其余类型返回 `undefined`）——否则它会慢慢长成「第二份阅读视图」，
     而本仓明令禁止同一语义两张表（`spec/session-log-inspect.md` 的同一条理由）。
- **通道卫生**：诊断行**只写 stderr**。与 `stream-json` **可叠加**（那条仍只写 stdout）；`text` 档 stdout 逐字不变。
- **缺省关**：不开 `--debug` 时**一行都不多**（阴性对照已入判据）。
- **判据**：`packages/cli/test/debug-channel.test.ts`（6 条：模型 + 计数、含缓存命中；**不出正文**；没账不编；
  模型切换 / 缓存断裂各一行；**压缩降级才出声**（`rule-degraded` 报一行，`rule`/`llm`/`explicit`/缺字段一律不报）；
  其余事件不发声）+ `packages/cli/test/debug-e2e.test.ts`（**真子进程**：`[debug]` 只在 stderr、
  stdout 干净、不开 `--debug` 时零行）+ `packages/cli/test/chat.test.ts` 一条（`chatLoop` 直驱：
  诊断写**调试出口**、不进正常输出 `write`）。
- **覆盖面（2026-10-13 追加）**：`daluo run`（真子进程判据）与 **`daluo chat`**（`chatLoop` 直驱判据）都已接。
  `chat` 走**独立调试出口** `writeDebug`（缺省 stderr），与 `write`（正常输出）分开。
  **仍未接**：`tui`（有自己的渲染器；它不是上游点名的 debug 入口，属统一性上的欠账，**如实记**）。
  > 试过给 `chat` 写子进程判据，**跑不通也不该跑通**：非 TTY 下 `chat` 不跑回合（mock 收到 0 个请求）
  > ⇒ 那类判据只能是假的。改走 `chatLoop` 直驱（同 `chat.test.ts` 的既有范式）。

### 演进：`/debug-config` —— 把「生效配置」摊开（2026-10-13，`G8-09`）

上游点名的第二个 debug 入口。此前「我这次到底用的哪个模型 / 什么档位 / 有没有定价 / 预算多少」**只能靠回忆**
（`daluo doctor` 说的是日志落点与环境健康，`daluo usage` 说的是用量——都不是「生效配置」）。

- **内容**（`packages/cli/src/debug-config.ts`，**纯函数**）：模型 / 权限档 / **定价（没配要连带说清后果：
  成本列不出现、`maxCost` 会在装配期报错）** / 运行预算（只列设过的维度，一个都没设 ⇒ 明说「无限制」）/
  上下文窗口与保留条数 / 计划模式 / 目标模式 / 项目规范是否读到。
- **注册在装配处、不进 core 的内置集**：它的内容**宿主专属**（要模型 / env 档位 / 预算 / 定价），
  而 core 的内置集会被 Web 面（`/commands` 端点）复用——那边的「配置面」不是同一回事。宿主用
  `describeConfig` 注入渲染器；**没注入就如实说「本入口没有可展示的配置面」**，不编。
- **值来自真装配**（`llm.model` / `s.profile` / `s.budget` / `s.pricing` / `s.compact` / `s.planMode` / `s.goalMode`），
  不另读一遍环境——否则「打印的配置」与「实际跑的配置」会漂。
- **判据**：`packages/cli/test/debug-config.test.ts`（3 条纯函数：摊开生效值；**没配定价要说清后果**；预算只列设过的维度）+ `chat.test.ts` 一条（宿主渲染器真被调到，且**只发 1 次 LLM 请求**——斜杠命令是宿主动作）。
- **边界**：**空会话不能执行**（registry 既有语义：还没身份）；Web 面**没有**这个命令（见上一条理由）。

---

## 演进：产品壳与集成面十八条（`G9-01`/`04`/`05`/`08`/`09`/`11`/`18`/`29`/`30`/`31`/`42`/`44`/`45`/`46`/`47`/`48`/`52`/`55`，2026-10-14 第 123 批）


| 条目 | 今天的证据 / 裁定 |
|---|---|
| `G9-01` 非交互 / 脚本入口（`-p`、`exec`、`run`、`-x`、`--message`） | **已在（入口名不同）**：`daluo run`（一次性、非交互是**缺省**）+ `daluo chat`（交互）+ `--output-format text|json|stream-json` 结构化档；**没有** `-p`/`-x`/`--message` 这些上游别名（多一个别名就多一条「它和谁等价」的说明）。判据：`cli/test/run-args.test.ts` + `structured-output-e2e.test.ts` |
| `G9-04` 非交互下的程序化凭据（API key 环境变量；主动拒绝短命 session token） | **已在（形态不同）**：凭据链 = **`process.env` > 用户配置 > 项目 `.env`**（`resolveLlmEnv`），`DALUO_LLM_API_KEY` 是程序化入口；「短命 session token」在上游是**用会话令牌冒充 API key** 的形态 —— 本仓的 `launchToken` 只用于**网页侧**鉴权（与 LLM 凭据是两套，互不相干）⇒ 不存在那种混用 |
| `G9-05` CI 集成与 GitHub Actions 专门文档 | **不做**：`.github/` 已于 2026-11-10 删除（最后剩的 `pages.yml` 在私有仓库 + 免费 plan 下必然 422），**CI 更早就按用户决定撤销**（`spec/product-v1.md` 记过）；专门文档要配一套**真跑过**的流水线，否则就是「文档里有的流程没人跑」。**触发条件**：真恢复 CI（或用户要一份可复制的流水线模板）时 ⇒ 先跑通一条最小流水线再写文档 |
| `G9-07` 插件加载与回合启动的竞态开关（默认 10s、上限 300、0 关闭） | **已落（本片真改动）**：见 `spec/plugin-system.md` 第 123 批（`loadPlugins` 的 `deadlineMs` + `DALUO_PLUGIN_LOAD_TIMEOUT_MS`（10s / 300s 上限 / 0 关）+ 登记 + 判据 + 变异 3/3 真红） |
| `G9-08` 重定向 stdout 即自动进入非交互模式 | **形态不同**：本仓由**命令**决定形态（`run` 非交互、`chat`/`tui` 交互），不按「stdout 是不是 TTY」猜 —— 猜错的两个方向都糟（管道里冒出交互 UI / 终端里少画界面）。判据：`stdout-guard.test.ts`（`daluo run` 的 stdout 只有结果与 `日志:` 两行） |
| `G9-09` 失败时不输出格式良好 JSON 的明确承诺 | **已在（有判据）**：`--output-format json` 下**失败不留半成品** —— 缺凭证 ⇒ `exit 3` 且 **stdout 一个字节都没有**（判据「失败不留半成品：缺凭证 ⇒ exit 3 且 stdout 一个字节都没有」）；轮数超限 ⇒ 仍给一个 `result`（`is_error=true` + `stop_reason`）且退出码非 0。**承诺的原文**就在 `spec/cli-structured-output.md` |
| `G9-11` 底层双向 JSON-RPC 控制面（把 agent 当长驻子进程驱动） | **已在（形态不同）**：`daluo mcp` 把 agent **作为 MCP server** 暴露（stdio 上的**双向 JSON-RPC**，`run_agent` 等工具）⇒ 「别的程序把 agent 当子进程驱动」这条已经成立，且**走的是生态标准协议**（MCP）而不是自定义 JSON-RPC。判据：`mcp server 侧` 的 E2E（`--all-tools` 真跑一次会话） |
| `G9-18` 内核不感知 UI（UI 通过协议订阅事件） | **已在**：core **不依赖任何 UI 包**（架构闸钉 6 个包的**包级边**，UI 依赖 core 而不是反过来）；UI 面走**事件**（`GET /events` SSE）+ `GET /page` + 轨迹视图。判据：`check:architecture` + `ui-refs`/`ui-markdown` 那族 |
| `G9-29` 斜杠命令面（声明 90+ vs 文档可枚举约 30，口径不一致） | **形态不同**：本仓的斜杠命令是 **TUI 的命令面**（数量由实现决定），而「声明 90+」是上游的口径问题（声明与可枚举不一致）—— 我们**不复制**那种「先声明一个大数」的做法。**触发条件**：真出现「用户找不到某条命令」的实例 ⇒ 那时做 `daluo help <topic>` 式的**可枚举清单**，而不是先凑数量 |
| `G9-30` 自定义 slash 命令 | **不做**：TUI 命令面由产品定义；用户想扩展应走**插件**（进程内决策点）或**技能**（预写指令集），而不是让用户往产品里塞命令。**触发条件**：真出现「必须让用户加一条自己的斜杠命令」的实例 ⇒ 那时定**来源与信任**（同外部 hook 的取舍） |
| `G9-31` Shell 补全（bash / zsh / fish / PowerShell 四套） | **不做**：四套补全要跟着命令面与参数面**持续同步**（每加一个 flag 都要改四处），而收益是「少敲几个字」。**触发条件**：真出现「用户手敲子命令经常错」的实例 ⇒ 那时先做 **bash/zsh 两套**（覆盖绝大多数），并把它**生成**自同一份命令表（不手写四份） |
| `G9-42` 鉴权常量时间比对 + 免鉴权白名单（先比长度再 `timingSafeEqual`，异常一律 false） | **已在**：`server.ts` 与 `trust.ts` 都用 `node:crypto` 的 `timingSafeEqual`，且**先比长度**（长度不同会抛，而长度不是秘密）；免鉴权白名单 = `/health` 与 `/auth`（其余先过信任围栏 + 会话 cookie）。判据：`server/test/trust.test.ts` + `server.test.ts` 的 401 路径 |
| `G9-44` 队列语义（busy 即入队 + 把 queued 回给调用方 + 超限抛错不静默丢） | **已在（形态不同）**：**会话在跑时**再发 ⇒ 服务端 **409 明拒**（不把它正在用的资源拆一半）；**输入队列**是另一条面（`daluo queue` + `spec/input-queue.md`：入队/查看/摘除，超限报错）。判据：`server.test.ts`（409）+ `cli/test/queue.test.ts` |
| `G9-45` abort 两级语义（在跑 ⇒ abort 并 await；在队列 ⇒ 只摘除），aborted 不被 finally 覆盖 | **已在（形态不同）**：**在跑 ⇒ abort** 全链路已接（`/interrupt`、`/runs/:id/cancel`，signal 透到 bash / 子代理 / workflow / 成员）；**未开跑**的不会被冒充成已处理（输入队列在消费前才摘）；**中断收尾走显式路径**（`closeInterruptedTurn`：闭合悬空工具调用 + 注入「结果未知」的中文提示），不会被 `finally` 覆盖成「正常结束」 |
| `G9-46` `forceStop` = 清队列 + **先同步落盘** + 再 abort，并用 `persistedMessageId` 回执 | **半在**：**已落盘的不丢** ✓（事件 append 即落盘 + fsync，abort 不改已写的行）；**清队列 + 回执 id** ✗（本仓没有「强制停止」这个组合动作：停止 = 中断在跑的 run，输入队列各自管理）。**触发条件**：真做桌面端那个「强制停止」按钮时 ⇒ 一起定「回执 id 给谁、清队列要不要留痕」 |
| `G9-47` 落盘串行化 + 显式注释「不要 await 下一条会死锁」 | **已在（形态不同）**：写路径是**单写者 + 跨进程 writer lock**（`session/writer-lock.ts` 的 `claimWriterLock`）+ append-only；「不要 await 下一条会死锁」在本仓表现为**同一条纪律**（写锁持有者才写、写完即放），且 `EventLog` 的 append 已串行化（`chain`） |
| `G9-48` 状态唯一写入口（改状态自动触发广播，二者不可分叉） | **已在（构造性）**：状态的唯一真相是**事件日志**，投影（fold）是纯函数派生 ⇒ 「改状态」与「广播」不是两件事（`GET /events` 订阅的是**日志**；`request-invariant` 每请求真跑「模型可见 ⟺ 已记录」）。判据：`fold.test.ts` + `request-invariant` + SSE 族 |
| `G9-52` 全局配置 / 密钥 / 日志布局分离（配置深度合并、密钥单文件、日志目录） | **已在（形态不同）**：**一个用户级目录**（`userConfigDir`：`XDG_CONFIG_HOME` 或 `~/.config` + `daluo`，**只有一条规则**）；`settings.json`（界面偏好/定价/授权，**未知键与别人的键原样保留**）、`config.json`（提供方与凭据）、`sessions/`（会话日志）、`index/`（派生索引，可丢弃）分文件分目录；「深度合并」不做（合并规则越多越容易出「我的配置被谁改了」的悬案） |
| `G9-55` 编辑器级报错回流（LSP 诊断注入 agent 上下文） | **已在**：编辑/写入后 LSP 诊断**后置注入**（`spec/c3-lsp.md` + `lsp` 工具的 `diagnostics` 操作，`G2-62`）；诊断超时/失败**如实标注**（`G2-58`：不许把「没答」当「没问题」） |

---

## 演进：`--version` / `--help`（2026-11-01）


- **为什么**：0.1.4 装好后 `daluo --version` 落「未知命令 · --version」exit 42（真实安装探针实测）——
  用户没法核对装的是哪个版本，提 issue / 对照 CHANGELOG 都缺一个最基础的锚点；
  同一次探针还量到 `daluo --help` 也是「未知命令 · --help」exit 42（显式求助被当成出错）。
- **裁定**：两者都与 `ls`/`usage`/`doctor` 同族，放在**凭证引导之前**（不碰配置、不需要 key）。
  `--version` 输出 `daluo <version>`；`--help` 把**同一份**用法文本（`用法()`）打到 **stdout**，
  两者都 exit 0。版本号的单一来源仍是 `packages/cli/src/version.ts`（`mcp` 的 `serverInfo.version`
  与 TUI 落款共用），不在这里另读一次 `package.json`。
- **边界**：只认「整条命令就是 `--version` / `-V` / `--help` / `-h`」；`daluo --version foo` 仍走
  未知命令（exit 42）——多余参数静默忽略会把脚本错误藏起来。无参数 / 未知命令保持「stderr + 42」，
  与「显式求助 = stdout + 0」分开。
- **判据**：`packages/cli/test/version-flag.test.ts`（真起子进程：版本输出、help 走 stdout、
  无参数仍 42、多余参数仍 42、不触发凭证引导）。

---

## 演进：`daluo run --workflow <流程名>`（2026-11-09）


`spec/workflow.md` 的「项目级流程注册表」有了注册/增删改，但它的消费面此前只有**模型**（让 agent
自己调 `workflow` 工具按名跑）。固定编排（一条 check / 发布 / 文档批量产出）交给模型跑的代价是：
每轮都要「读注册表 → 选名字 → 调工具」，主控 token 白烧，且不保证照做。本片给出一条**不经模型**的入口。

- **语义**：`--workflow <流程名>` 直跑一条**已注册**的项目级流程（`cwd/.daluo/workflows.jsonl`）。
  主控**不发任何 LLM 请求**；node 内部仍是真子会话（子代理的活一点没少，只是主控不再是模型）。
- **flag 语义**（§3 同档）：带值选项，**缺值 exit 42**；与 prompt **互斥**（直跑没有模型能读的 prompt，
  同给即 42，既不猜也不静默丢一个）；名字**未注册 exit 42** —— 且校验在 `setupSession` **之前**，
  不建会话、不碰凭证。
- **退出码**：node 完成 ⇒ `0`；有 node 失败 ⇒ `1`（`EXIT.error`）。判定读**日志真相**
  （最后一条 `workflow/end` 的 `results` 里有 `status: 'failed'`），**不解析回复正文** —— 正文会过结果
  预算、是给人/模型看的；退出码要挂在不会被改写的事实上。
- **日志形状**：直跑的会话日志是**编排轨迹本身**（`workflow/start` → `subagent/*` → `workflow/end`），
  **没有** `message/user` / `message/assistant`（没有模型回合，就没有那两条）。与模型自己调工具时逐字同形
  ⇒ 回放器不需要认得第二种形状。
- **接缝**：`RunInput.runWorkflow`（core），执行体在 `packages/core/src/agent/workflow/direct-run.ts`
  （复用 run 内装配好的 `runSubagent` 闭包 —— 在 CLI 另起一套就变成第二条派活路径）。`enableWorkflow`
  不为 true 时**装配期抛**（不静默落到「空 prompt 发一次请求」）。
- **边界（如实记）**：直跑**不参与**计划模式 / 目标模式 / 完成契约（没有模型回合可收敛，`planMode` 恒 `off`）；
  「有 node 失败」只给退出码，不新增 `RunStopReason`（那会扩散到 TUI / server / 结构化输出的文案面）；
  直跑不读 `--resume` 之外的会话状态（等同于新起一份只含编排轨迹的日志）。
- **判据**：`packages/cli/test/workflow-cli-e2e.test.ts`（真子进程 + mock LLM：真跑 exit 0 且 stdout 是
  node 汇总；日志含 `workflow/start`/`workflow/end` 且**不含** `message/user`；mock 收到的请求数
  **= node 数**（1）而不是 1+主控那轮；未注册 / 互斥 / 缺值三条 42）+
  `packages/core/test/agent/workflow-direct-run.test.ts`（成功透传、工具 error 必抛、中断信号透传）。

---

## 演进：裸命令 `daluo` = 进 TUI（2026-11-25，**真缺陷/真改动**）

**现场**（用户终端实录）：在本机 `~` 下敲 `daluo`（不带任何子命令），过完信任门后得到的是一屏用法 +
`daluo: 未知命令 undefined（用法见上方）`、exit 42 —— 期望是直接唤醒面板（对齐 claude / codex 的
裸命令语义，用户原话「预期通过 daluo 命令唤醒 tui」）。

**裁定两条边**（刻意不对称）：

- **交互式**（stdin 与 stdout **都是** TTY）⇒ 等价 `daluo tui`。信任门与凭证引导**照旧先走**
  （它们位于 tui 分支之前），所以裸命令不会绕过任何一道前置。
- **非 TTY** ⇒ 保持用法错 42，只把消息从「未知命令 undefined」改成「缺少命令（交互式终端里直接运行
  `daluo` 会进 TUI；这里不是终端，请给子命令）」。为什么不也进 TUI / 也不退 0：没有终端就起不了面板，
  把「忘了给子命令」静默变成挂起等输入，比报错更糟（本条**取代**上文 2026-11-01 那条「无参数保持
  stderr + 42」的边界，那条只对非 TTY 仍然成立）。

**判据**：`packages/cli/test/tui-interactive-e2e.test.ts`（**真 pty** 的裸命令：信任门按 y ⇒ 见到
`daluo TUI ·` 表头）+ `packages/cli/test/exit-code-e2e.test.ts`（**真子进程**、非 TTY 的裸命令 ⇒ 42、
输出含「缺少命令」、**不出现** `undefined`）。两条都先红：PTY 那条修前停在用法屏（末帧是 usage +
`未知命令 undefined`），子进程那条修前 `toContain('缺少命令')` 直接红。
