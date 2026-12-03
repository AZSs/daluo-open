# CC mods 吸收层（claude-code-mods bridge）

> 状态：**阶段 1（band + Pane）已接 loader/manager（2026-12-01）**。`packages/core/src/mods/cc/` 提供 CC mods 运行时桥；
> `hooks.json modules` 自动加载、事件派发、band 发布到状态带；Pane/富渲染与 surface 触发仍待做。

## 用户故事

- 作为**已经写了 Claude Code mod** 的插件作者，我要**不重写业务逻辑**就能在大罗里跑起来，以便**命令守卫、提示改写、输入框上方的 band** 照常工作。
- 作为**大罗维护者**，我要**只服务能诚实服务的契约面**，缺的当面报错并留差异清单，以便**不把兼容层做成静默降级**。
- 作为**装了带 skills 的 CC/Wave 插件**的用户，我要**插件里的 `skills/` 被大罗发现并注册**，以便模型能按技能正文调用插件自带脚本，而不是让我手工把技能复制到项目目录。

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

## 插件包内 skills（2026-12-02）

> 状态：skills 已落地；agents/MCP 在 `spec/plugins-agents-mcp.md` 另立一轮（声明式组件，已接）。

### 来源与形状

- 插件包：`<configHome>/plugins/<pkg>/`。**skills 发现面**的 manifest 候选按优先序：
  `.claude-plugin/plugin.json`（CC）→ `.wave-plugin/plugin.json`（Wave）→ `plugin.json`（大罗最小形状）。
  没有 manifest 的目录不算插件包，即使它有 `skills/`。
- **Wave manifest 只用于 skills 发现**：`读插件包` 的缺省候选仍是 CC/大罗两种，mods loader 不会因为本轮
  把 Wave-only 包当成可执行 mods 包（否则它的 `hooks.json modules` / classic shell hooks 会进默认开的执行面）。
  要让 Wave 的 commands/hooks 也进执行面，是另一刀，不在本轮。
- 技能：`<pkg>/skills/<name>/SKILL.md`，`skills/` 下可递归（深度 ≤ 8）。单一形态，不认扁平 `skills/x.md`；
  `skills/SKILL.md`（没有独立技能目录）跳过并点名。
- 解析复用 `parseSkillMd`：`name` / `description` 缺失或 frontmatter 坏时回退（目录名 / 正文首行 / 技能名）；
  空正文且无 frontmatter 的文件跳过并点名。
- 候选的 `source = plugin:<manifest.name>`；listing 里渲染成 `〔来源：plugin:<包名>〕`（模型可见），
  `resourceBase` = **技能目录**的绝对路径。

### 开关与优先级

| 项 | 口径 |
|---|---|
| 开关 | `DALUO_PLUGIN_SKILLS`：不设 / `0` / `false` / `off` / `no` = **关（默认）**；`1` / `true` / `on` / `yes` = 开（大小写与首尾空白容忍）；其它值 **fail loud** |
| 项目 `.env` | **可以开**（per-repo opt-in，与 `DALUO_SKILL_ROOTS` 同款）；它不能设 `DALUO_DANGER`，但能设本开关——这是有意的项目级配置，不是静默默认 |
| 关闭 | 不注册 provider、不读插件目录；技能列表与改动前**逐字一致**（不悄悄改系统提示） |
| CLI | `run` / `chat` / `tui` 共用 `技能注册表`：先注册 `FileSystemSkillProvider`，开关开时**再**注册 `PluginSkillProvider` |
| server | `buildSkills`：开关坏值**任何分支都 fail loud**；显式 `skills` 整条接管（不追加）；否则 `skillRoots` 非空时建 FS provider；开关开时**即使没有 skillRoots** 也建注册表并只加插件 provider。插件根用 `deps.configDir()`（与 settings/mods/凭证同一目录） |
| 优先级 | 现有 FS 根（项目/用户/`.claude`）**先**，插件包**后**；注册顺序即 first-wins。项目里的同名技能不会被插件静默覆盖 |
| 包间/包内同名 | 包间按 **manifest.name**、包内按 **SKILL.md 相对路径**的**码点序** first-wins（不用 localeCompare，避免跨机 ICU 漂）；manifest.name 相同 ⇒ 目录名码点序 tie-break（罕见）；被忽略项逐条 warn，**点名胜出者与输家（含路径）** |

### 路径变量与脚本

- 正文、description 里的 `${CLAUDE_PLUGIN_ROOT}` 与 `${WAVE_PLUGIN_ROOT}` 在**加载/列出时**替换为插件包根的
  `realpath` 绝对路径（只认这两个变量，不做任意模板展开）。
- 技能里的脚本按展开后的绝对路径可执行；**加载阶段绝不执行脚本**（不 `import`、不 `spawn`、不 `eval` 正文）。
- `resourceBase` 仍是技能目录；插件根只用于变量展开。
- **可读根边界（如实记）**：插件技能目录不在默认 `readOnlyRoots`/`skillRoots` 里；模型按正文用 `bash` 执行
  绝对路径脚本可行（逃逸门只看程序与 `cd`），但用 `read` 直接读插件内模板可能走跨根 ask。
  这是与用户级技能同款的既有边界，不在本轮改策略。

### 安全与限额

- 插件根、`SKILL.md` 都按 `realpath` 校验必须在包内；**越界软链**（文件或目录）跳过并点名。
  目录软链一律不跟随（避免环与逃逸）；`SKILL.md` 是软链时只有真实目标在包内才收。
- 单文件 ≤ `PLUGIN_SKILL_MAX_BYTES`（262144 字节，stat 与读后各校验一次防 TOCTOU）；
  单次发现最多 `PLUGIN_SKILL_MAX_SKILLS`（200）条技能、最多遍历 `PLUGIN_SKILL_MAX_DIRS`（300）个目录
  （与技能数分开记账，防「十万个空目录」的无界 IO）。
- manifest/hooks.json 也要求**包内普通文件 + ≤262144 字节**（FIFO/设备/巨型 JSON 拒绝；skills 面只读 manifest 元数据，不碰 hooks/commands）；manifest 的 `name` 长度 ≤128 且不含控制字符（这条同时保护 mods 面）。
- 超限/读不了/空文件/越界都**点名到插件包与相对路径**，其余技能照常列出。
- `complete:false` 只表示**发现面不完整**（目录/manifest 读不了）；单个坏文件只点名，不把「列表其实完整」
  说成「可能不全」。
- 开关关闭或插件未安装时不产生任何扫描 IO；坏包不拖垮同目录其它包。

### 生命周期

- `PluginSkillProvider.list()` **每次重新扫盘**（不跨调用缓存候选）；注册表在每次 run 装配技能面时重新 `list()`。
- 插件删除/技能文件删除后，下一次 `list()` 不再出现；先 `list()` 再删文件时 `get()` 返回 `undefined`（不悬空）。
- 插件 manager 的热重载不直接通知技能 provider；技能面在**下一次 run** 生效（如实记，不做跨子系统推送）。

### 与 CC/Wave 的差异

| 面 | Claude Code 插件 | Wave 插件 | 大罗（本轮） |
|---|---|---|---|
| manifest | `.claude-plugin/plugin.json` | `.wave-plugin/plugin.json` | skills 面三种都认；**mods 面仍只认 CC/大罗**（不扩大执行面） |
| 技能发现 | `skills/*/SKILL.md` | 同形 | `skills/**/SKILL.md`（递归，深度 ≤ 8） |
| 生效方式 | 装插件即进技能面 | 同 | **默认关**，显式 `DALUO_PLUGIN_SKILLS` 开；避免装插件悄悄改系统提示 |
| 根路径变量 | `${CLAUDE_PLUGIN_ROOT}` | `${WAVE_PLUGIN_ROOT}` | 两个都展开到包根 |
| 脚本 | 技能可引用并执行 | 同 | 可执行；加载期只替换路径、不执行 |
| agents / MCP | 插件可带 agents、MCP 声明 | 同 | **已接**（`spec/plugins-agents-mcp.md`）；依赖它们的 skill 仍按缺口如实说 |
| 隔离 | 进程内/宿主信任层级 | 宿主信任层级 | 走 daluo 自己的 `SkillRegistry`，**不进 mods 沙箱** |

### 兼容矩阵（2026-12-02）

| 面 | 状态 | 说明 |
|---|---|---|
| **skills** | **已支持（需显式开关）** | 插件包 `skills/**/SKILL.md` 进 daluo `SkillRegistry`；默认关，`DALUO_PLUGIN_SKILLS=1` 开；CC/Wave manifest 都认 |
| **commands** | **已支持** | `commands/*.md` 进命令面（AC-35）；`$ARGUMENTS` / `$1..$9` 展开后经 `$.prompt.fill+submit` 交付 |
| **hooks** | **已支持** | `hooks.json modules`（AC-4）与 classic shell hooks（AC-14）都已接；未服务事件加载时告警 |
| **agents** | **已支持（server /chat）** | 插件 `agents/` 以 `<plugin>:<path>` 命名空间进 profile roots；CLI/run/tui 暂无 `--agent` 入口（另立一项） |
| **MCP** | **已支持（stdio/http/sse/ws）** | 插件 `.mcp.json`（包裹/扁平）+ manifest `mcpServers`（对象）按 manifest 形状分流优先级；显式 `DALUO_MCP_SERVERS` 胜；sse/sse-ide/ws 支持，sdk 不支持 |

## 真机证据：插件包内 skills（2026-12-02）

对象：`github.com/netease-lcap/procode-client-agent` 的 Wave 插件包（仓库 `plugin/` 子目录：
`.wave-plugin/plugin.json` + `skills/procode-client/SKILL.md` + `scripts/manage-client.cjs`）。

**可复现命令**（临时 XDG，不碰用户配置；凭证只复制、不回显）：

```bash
ROOT=/tmp/daluo-plugin-skill-accept
mkdir -p "$ROOT/xdg/daluo/plugins" "$ROOT/app"
cp "${XDG_CONFIG_HOME:-$HOME/.config}/daluo/config.json" "$ROOT/xdg/daluo/config.json"
git clone --depth 1 https://github.com/netease-lcap/procode-client-agent.git /tmp/procode-client-agent
cp -R /tmp/procode-client-agent/plugin "$ROOT/xdg/daluo/plugins/procode-client-agent"

cd "$ROOT/app"
XDG_CONFIG_HOME="$ROOT/xdg" DALUO_PLUGIN_SKILLS=1 DALUO_SKILL_USER=0 \
  DALUO_MEMORY=0 DALUO_AUTO_RECALL=0 DALUO_SESSION_MAX_TURNS=8 \
  node <repo>/packages/cli/dist/run.js run \
  "请先调用 skill 工具加载 procode-client 技能，然后严格按技能正文只执行 status 查询，--workdir 用当前工作目录。不要启动流水线、不要安装任何包、不要调用 start。把 status 返回的 JSON 原样告诉我。" \
  --permission-mode bypassPermissions --output-format stream-json
```

**回执**（`/tmp/daluo-plugin-skill-accept/session.ndjson`，模型 deepseek-flash）：

- `context/injected` 的 `[context:skill]` 列出 `- procode-client〔来源：plugin:procode-client-agent〕: …`（来源在 listing 里可见）。
- 工具调用只有两条：`skill({"name":"procode-client"})` → `bash` 执行
  `node ".../plugins/procode-client-agent/scripts/manage-client.cjs" status --workdir ".../app"`。
- skill 加载结果里 `${WAVE_PLUGIN_ROOT}` 已展开成真实包根（无未解析 token）。
- status 回执 `{"connected":false,"workdir":"/private/tmp/daluo-plugin-skill-accept/app"}`；
  **没有 start、没有安装包、没有启动流水线**。
- 证据文件：`.scratch/plugin-skills-evidence/procode-status.receipt.json`（过滤回执）、
  `procode-status.session.ndjson`（18 行完整会话）、`procode-status.receipt.png`（回执渲染图；
  本会话无屏幕录制权限，**不是截屏**，已在图内标注）。

**官方 code-modernization（无 skills）零变化**：同一份 `SkillRegistry` 在开关关/开下列技能，
`off=[] / on=[] / identical=true`（`code-modernization-zero-change.json`）。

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
- AC-20：假设临时 `<configHome>/plugins` 下有 CC（`.claude-plugin/plugin.json`）与 Wave（`.wave-plugin/plugin.json`）两个包，包内分别是 `skills/x/SKILL.md` 与 `skills/a/b/SKILL.md`，当开关开启并 `list()`，则两条技能都被列出、`source` 分别是 `plugin:<包名>`、`resourceBase` 指向技能目录、listing 里出现 `〔来源：plugin:<包名>〕`；frontmatter 缺 `name`/`description` 时回退到目录名/正文首行；没有 manifest 的目录即使有 `skills/` 也不扫；**mods loader 仍不把 Wave-only 包当插件包**（`读插件包` 缺省候选不变）。
- AC-21：假设两个插件包含同名技能、且项目根有同名技能，当开关开启并 `list()`，则项目技能按 first-wins 胜出（warn **点名胜出者 `project`**），两个插件之间按 **manifest.name** 码点序 first-wins（目录名不参与）、包内按 **SKILL.md 相对路径**码点序 first-wins，并点名胜出者与输家（含路径）；没有静默覆盖。
- AC-22：假设 `DALUO_PLUGIN_SKILLS` 未设/`0`/`off`，当装配技能注册表，则不注册插件 provider、技能列表与改动前逐字一致；设 `1`/`on` 时插件技能出现；设 `abc` 时装配期抛错（不把坏值当关）。
- AC-23：假设技能正文与 description 含 `${CLAUDE_PLUGIN_ROOT}` / `${WAVE_PLUGIN_ROOT}`，当列出/加载，则两者都替换成插件包 `realpath`；`resourceBase` 仍是技能目录；脚本路径存在但加载阶段没有执行脚本（无副作用文件）。
- AC-24：假设 `SKILL.md` 是越界软链/硬链、manifest 是越界软链、文件超过 262144 字节、单次发现超过 200 条技能、目录数超过 300、`plugins/` 条目超过 100、或递归超过 8 层，当 `list()`，则越界/超限项被跳过并**点名插件包与相对路径**，其余技能照常列出；包内软链目标在包内时可读（目录软链不跟随）。
- AC-25：假设先 `list()` 到一个插件技能，随后删除技能文件/整个插件，当再次 `list()`，则该技能不再出现；对上一次候选调 `get()` 返回 `undefined`（不悬空）；重新放回后下一次 `list()` 又出现。
- AC-26：假设临时 XDG 安装**与 procode-client-agent 同形状**的 Wave 插件（`.wave-plugin/plugin.json` + `skills/procode-client/SKILL.md` + `scripts/manage-client.cjs`），当用 CLI 同款装配建立技能注册表并调用 `skill` 工具的加载路径，则 listing 含 `procode-client`、正文里的 `${WAVE_PLUGIN_ROOT}` 展开为真实插件根；执行该脚本的 `status --workdir <临时目录>` 得到 `connected:false`，且**不启动流水线、不打印连接文件/凭证**。真实插件的同款验收回执见「真机证据」。
- AC-27：假设开关开启但官方 `code-modernization` 插件没有 `skills/`，当列出技能，则结果与开关关闭时**完全一致**（官方插件不会因为开关而多/少任何技能）；插件包只有 `hooks/commands/mods` 时零变化。
- AC-28：假设插件 `SKILL.md` 是 256KB 内、含大量空行的块标量（或 manifest 是 FIFO/超大文件），当 `list()`，则 frontmatter 解析**线性完成**、不阻塞事件循环；skills 路径**只读 manifest 元数据**、不打开 hooks/commands；FIFO/超大 manifest 被拒绝并点名。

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

## 对抗验收：插件包内 skills（2026-12-02）

两个独立 Claude Code 子 agent（安全/边界组、语义/接线组）对 `7a545d3f` 做只读对抗测试；均**无 P0**，
确认 3 个 P1 + 1 个测试假绿，已修并补回归：

| 级别 | 发现 | 修法 | 判据 |
|---|---|---|---|
| P1 | `parseFrontmatter` 块标量的连续空行分支是 O(n²)（256KB 内可冻住事件循环） | 反向扫描预计算「下一个非空行」，整份线性 | AC-28；旧 HEAD worktree 4 failed / exit 1 |
| P1 | `读插件包` 裸 `readFileSync` 读 manifest/hooks：FIFO 永久阻塞、巨型 JSON 吃内存；skills 面还顺带读 hooks/commands | 「包内 + 普通文件 + ≤262144 字节」；新增 `仅元数据`，skills 只读 manifest name/version | AC-28 |
| P1 | CLI 插件根用会话 env（含项目 `.env`）推 XDG，settings/mods/FS 用户根用进程 env | 只算一次 `configHome = 显式注入 ?? userConfigDir()`，FS 与插件共用 | CLI 回归「会话 XDG ≠ 进程 XDG」 |
| 假绿 | server「开关开 + 无 skillRoots ⇒ 只含插件技能」没有用户/项目技能阴性对照 | 补 `<configHome>/skills` 与 `<cwd>/.daluo/skills` 反例 + `configDir ≠ opts.configHome` | server AC-22 |
| 加固 | 技能名控制字符/超长、正文二进制/NUL、warn 文本 ESC 注入、上限截断未置 `complete:false`、普通文件未 list 期 realpath、空 allowlist 仍扫描、闸把注释 `it(...)` 当引用 | 逐条收口 | core AC-24/28 + `spec-scenarios-gate` |

**红证**：在 `7a545d3f` 的临时 worktree 里跑新 AC-28 ⇒ `4 failed | 14 skipped`，`exit 1`；修复后全绿。
