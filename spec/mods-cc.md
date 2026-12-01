# CC mods 吸收层（claude-code-mods bridge）

> 状态：**阶段 1（band + Pane）已接 loader/manager（2026-12-01）**。`packages/core/src/mods/cc/` 提供 CC mods 运行时桥；
> `hooks.json modules` 自动加载、事件派发、band 发布到状态带；Pane/富渲染与 surface 触发仍待做。

## 用户故事

- 作为**已经写了 Claude Code mod** 的插件作者，我要**不重写业务逻辑**就能在大罗里跑起来，以便**命令守卫、提示改写、输入框上方的 band** 照常工作。
- 作为**大罗维护者**，我要**只服务能诚实服务的契约面**，缺的当面报错并留差异清单，以便**不把兼容层做成静默降级**。

## 原则：吸收，不复刻

- 参考 DSH `experimental/claude-code-mods` 的 bridge 范式：**mods 是插件**，`register(on, options)` 由宿主包一层；
  宿主用自己的 `$`/元素树/存储实现 CC 的契约，而不是复制 CC 运行时。
- 差异必须**显式**：未服务的事件在加载时告警、未服务的 `$` 成员调用即点名报错、`ui.open` 明确回 `{ isPlaced: false }`。
- 信任层级：阶段 1 的 CC mods 与宿主同进程执行（与 DSH 一致，也是 CC 的原生语义）；**不**自动获得大罗自有 mods 的
  子进程隔离；是否开启由载体显式决定（后续 `DALUO_CC_MODS=1`）。

## 服务面（阶段 1）

| 面 | 服务 | 说明 |
|---|---|---|
| 入口 | `register(on, options)`、`on(name, matcher?, handler)`、`($, e, next)` | matcher 只做浅比较（如 `{ tool: 'Bash' }`） |
| 链 | `next(e)` 一次性、可 await；下层结果在 handler 返回 `undefined` 时胜出；`next.signal` | 单层 5s 预算（本层耗时，`next` 内不计） |
| 事件 | `session.start` / `prompt.submit` / `turn.start` / `turn.complete` / `tool.call` / `ui.render` | 引擎侧映射在后续接入时补 |
| `$.ui` | `resolve`（Box/Text/Button/Input/Select/Code/Progress/Markdown/Raster）、`open`→真放置（每个 mod 单 pane）、`close`、`panes`、`invalidate`、`status`、`toast`、`log` | band 走状态带；Pane 走右侧面板（桌面/TUI） |
| `$.state` | `get/set`（按 `{plugin,key}`，进程内） | token-weather 的历史读数就靠它 |
| `$.session` | `id`、`cwd()`、`usage()` | `usage` 由载体注入（缺省空对象） |
| `$.clock` | `now/sleep/after/every` | 定时器随 `释放()` 清理 |
| `$.store` | `get/set/delete/keys` | 缺省进程内 Map；接入后落 mods store |
| `$.command.register` / `$.prompt.submit` | 由 facts 注入 | 未注入则点名报错 |
| 未服务 | `$.process` / `$.http` / `$.env` / `$.tool` / `$.noun` | 调用即 `no implementation for <ns>.<method>`，并记录缺口 |

## 元素

CC 的 `Box/Text/...` 是函数（`children` 在 props 里），转成大罗的声明式树；**不认识的 props 忽略**，
不让第三方多写字段导致整棵树被拒。颜色/粗体/暗淡按我们的槽位表达。

## 明确不支持（写进差异清单）

- `ui.blit`、`e.props.scroll`、多 pane：只支持每个 mod 一个 Pane + 声明式 `Raster`；像素级 blit 未服务。
- classic **shell hooks**（`hooks.json` 的 `type:"command"`）：不执行，只接 `modules` 的 JS。
- marketplace/`claude plugin install`：不做；插件按目录接入。
- `$.process`/`$.http`/`$.env`/`$.tool`/`$.noun`：不开放（与威胁模型一致），报错点名。

## 验收场景

- AC-1：假设加载 token-weather 的发布模块原样（只注入 `usage`），则派发 `session.start`/`turn.complete` 后请求 `ui.render AbovePrompt` 返回含 `Clear` 与 `20% of context` 的 band 树；`props.hasSurvey` 时 `next` 让位返回 undefined。
- AC-2：假设一个守卫 mod 注册 `tool.call {tool:'Bash'}`/`prompt.submit`/`ui.render`，则命中危险命令返回 `{deny}`、安全命令走 `next` 得 undefined、prompt 链能改写文本、元素表能构造 `GUARD` 树。
- AC-3：假设 mod 调用未服务的 `$.process.run`，则派发事件时调用点抛 `no implementation for process.run`、运行时的「缺口」列表包含该项（不静默降级）。
- AC-4：假设插件包的 `hooks/hooks.json` 声明 `modules`，则 manager 加载后 `装上` 含该模块、派发 `session.start`/`turn.complete` 后 token-weather 的 `ui.render` 树发布到状态带；`tool.call` 的 CC `{deny}` 出现在钩子结果里。
- AC-5：假设 TUI 跑一轮，则 `turn.start`、`prompt.submit`、`turn.complete`（`ok` 反映成败）都会派发给 mods/CC 桥，失败只进诊断、不影响这一轮。
- AC-6：假设 CC mod 在 `session.start` 里 `ui.open({id,title,focus})` 并在 `ui.render Pane` 返回 Box/Text/Raster/Button，则 manager 的 `打开s` 含该 pane、`面板s` 发布该树（Raster 映射为 Raster 节点）。
- AC-7：假设 CC mod 用 `$.command.register({name})` 注册命令并在 `command.run` 返回 `{text}`，则命令面可见、`运行命令` 返回该文本（`/mods` 回执用它）。
- AC-8：假设社区入口是 TSX（`@jsx h`）且用无扩展名相对 import，则编译成自包含 ESM 后能加载并渲染出树（h/Fragment 由桥注入）；嵌套 `Text` 扁平化为可读文本。
- AC-9：假设跑 `npm run desktop:smoke:cc`（真 Electron + 临时 XDG + 官方 code-modernization），则 `/chat` 触发 `session.start` 后执行 `modernize-panel` 返回 ok、Dock「面板」页签渲染出官方 Pane（文案含 `Modernization`）。
- AC-10：假设宿主提供 `ccViewport`（TUI 用真实终端尺寸），则 `ui.render` 的 `e.props.bodyColumns/bodyRows` 与 `scroll` 用该视口，不再固定 120×10。
- AC-11：假设 readline chat 跑一轮，则 `turn.start`/`prompt.submit`/`turn.complete`（`ok` 反映成败）都派发给 mods/CC 桥。
- AC-12：假设 mod 调 `ui.blit({requestId,key,cells,columns,rows})`，则渲染该 pane 时对应 `Raster` 节点的 cells/columns/rows 被覆盖（blit 后动画帧可见）。
- AC-13：假设 mod 调 `$.process.run(argv)`，则白名单内的命令以 argv（无 shell）、工作区 cwd、超时、最小 env 执行并返回 stdout/code；白名单外（如 `rm`）点名拒绝。
- AC-14：假设 `hooks/hooks.json` 有 classic `type:"command"` hooks，则 `SessionStart` 以 stdin JSON/超时/`CLAUDE_PLUGIN_ROOT` 执行（副作用可见），`PreToolUse` 的 `{"decision":"block"}` **与 `exit 2`+stderr** 都进入钩子结果（可拦工具）；`prompt.submit` 的 `text`/`prompt` 两种载荷都归一成 CC 的 `prompt`。
- AC-15：假设 mod 用 `$.env.get/set`、`$.noun.event`、`$.tool.call`、`$.http.fetch`，则会话级 env 可读写、noun 事件进广播面、tool.call 走工具链、http 只允许 http(s) 且带超时/4MB 上限。
- AC-16：假设 mod 打开多个 pane，则面板/打开请求用 `mod#pane` 复合 id 并存；surface 发 `press` 时按 requestId 调渲染期登记的 `onPress` 回调（单 pane 仍用 mod id）。
- AC-17：假设命令 md frontmatter 声明 `arguments: system`，则正文 `$system` 展开为第 1 个参数、`$ARGUMENTS` 仍为整段；未声明时 `$system` 原样保留。
- AC-18：假设 CC mod 用 `$.fs.read(<cwd>/file)` 的绝对路径，则工作区内路径折成相对后照常读（区外仍拒绝）；官方 Pane 因此能读到 `analysis/`。
- AC-19：假设 CC 的 `Raster.cells` 是 `columns*rows` 个 u32 三元组的 base64，则解码成纯文本码点矩阵（非该形状原样保留），面板不再显示 base64。

## 真机翻新实战（2026-12-02）

工作区 `/tmp/daluo-modernize/testplatform`，临时 XDG（复制真实 provider 配置 + 官方插件，不碰用户配置），
`DALUO_RUN_MODS=1 daluo run` + `--permission-mode bypassPermissions` 无头跑官方工作流：

- `modernize-preflight` → `analysis/testplatform/PREFLIGHT.md`（14 KB）
- `modernize-assess` → `ASSESSMENT.md`（24 KB）、`ARCHITECTURE.mmd`、`SECRETS.local.md`；真跑 35 分钟/426 次工具调用。
  结论：443 KSLOC Java 8 / Spring Boot 2.2.9，99.3% 为 CodeWave 生成代码、无测试、私有 Maven 依赖缺失、
  明文凭据 / 生成器 SQL 路径 / 41 条未认证路由，建议 rearchitect。
- `modernize-transform testplatform StringInTextLogicService`（人工计划门 `--resume` 批准）→
  `modernized/testplatform/StringInTextLogicService/`：Java 21 / Spring Boot 3.5.16，86 条测试、
  `EQUIVALENCE.json` 56/56、canary 变异 18 失败，判定 verified；`mvn test` 自跑 exit 0。
- 真机证据：打包 app（`desktop:pack`）在临时 XDG 下读取真实 `analysis/`，面板显示阶段/模块状态并截屏。

**边界**：这是 443 KSLOC 系统的「评估 + 一个垂直切片」；全量 rearchitect/transform 是多阶段工程，
不在本会话内假装完成。`transform` 的计划门需要人批准（本轮用 `--resume` 明确批准了四个决策）。
