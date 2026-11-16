# settings.md 的演进记录（2026-11 从 `spec/settings.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

## 演进：M2 四条（`M2-5`/`M2-6`/`M2-9`/`M2-10`，2026-10-14 第 125 批）


| 条目 | 今天的证据 / 裁定 |
|---|---|
| `M2-5` 设置体系（命名空间 + 持久化 + 只读/可写分层） | **已在（形态不同）**：设置走**单一用户级文件**（`settings.json`） + **命名空间常量**（`SETTING_*`，`config-registry` 的 45→46 个旋钮逐个有落点）；**未知键与别人的键原样保留**（判据在 `server/test/server.test.ts` 的 `/settings` 用例）；「只读/可写分层」= **界面偏好（可写）** 与 **凭据（`config.json`，只写不读）** 分文件。**不做**「配置深度合并」（合并规则越多越容易出「我的配置被谁改了」的悬案） |
| `M2-6` 凭证 API（只写不读：`describe`/`set`/`unset`） | **半在**：**只写不读**这条纪律在 ✓（`config.json` 的 `apiKey` 只在**写入**路径出现；读路径不回吐明文，界面只显示「已配置」）；**没有**「describe/set/unset」这套**显式 API 面**（今天由用户配置/环境变量与 `POST /providers` 管理）。**触发条件**：真出现「第三方工具要程序化管凭据」的实例 ⇒ 那时照「只写不读 + 每次可 audit」的口径做 |
| `M2-9` Agent 预设（创建时固定、可编辑/复制/删除） | **形态不同**：本仓没有「Agent 预设」这个对象 —— 最接近的是**角色**（`subagentRoles`：name/persona/tools/model，装配方声明）、**权限档**（profile）、**目标/计划模式**；「创建时固定」在本仓对应「**会话初冻结**」（`G1-01`）。**触发条件**：真出现「用户要在界面上管理几套 agent 配置」的实例 ⇒ 那时做成**设置里的具名条目**（复用 roles 的形状），不新造概念 |
| `M2-10` 消息反馈事件 + goal 分操作 API | **已在**：**消息反馈**有 `spec/message-feedback.md`（反馈是一条**事件**，可回放、可统计）；**goal 分操作**有工具面（建/改/确认/放弃）+ 事件投影 ⇒ 「分操作」不是在 API 上开一堆动词，而是**同一个事件流的不同命令**。判据：`message-feedback` 与 `goal-completion` 的判据族 |


---

## 演进（2026-10-19 刀64）：`permission.readRoots` —— 用户说了算的「可读根」


`/allow-dir` 把目录加进设置时写的是这一个键（`string[]`，绝对路径）：

```json
{ "version": 1, "values": { "permission.readRoots": ["/Users/me/src/sibling-repo"] } }
```

- **它不在网页 `/settings` 的白名单里**（白名单仍只有那六个界面偏好）：放宽「agent 能读哪里」是**安全决定**，
  不该由一个网页表单顺手改——同本文件决策 5 的「权限档只读回显」。
- **只影响读**：`policy` 把它并进 `readOnlyRoots`（与技能根同一份语义），写工具的可及根仍只有 `cwd`。
- **用户级、跨项目**：它不是项目配置（项目里不该能给自己加权限），而是「这台机器上我愿意让它读哪些目录」。
- **读侧纪律照旧**：坏值（非字符串项、空串）当没设（`stringListSetting`）；未知键原样保留
  （`saveSettings` 那一条）——用户手改这个文件加了别的东西，下一次 `/allow-dir --save` 不会把它抹掉。

## 演进（2026-10-19 刀66）：`permission.rules` —— 用户手写的权限规则表


`object[]`，一行一条规则（语义见 `spec/permission-response.md` 的刀66 演进节）：

```json
{ "version": 1, "values": { "permission.rules": [
  { "action": "allow", "tool": "bash", "prefix": "npm test" },
  { "action": "deny",  "tool": "web_fetch" }
] } }
```

- **它是本仓第一个 `object[]` 类型的键**：schema 生成器为此扩了一档（`{type:'array', items:{type:'object'}}`），
  单一来源仍是 `settings-schema.ts` 的 `设置项们`，`check:config` 照旧逐字节比对生成物。
- **逐项校验而不是整份作废**：坏项（`action` 不认识、`tool` 空、`prefix` 不是字符串）丢掉，好项照常生效
  （`解析权限规则`）。理由与 `stringListSetting` 那条一致：手改一份设置不该让产品变哑；
  但也不能整份失效——那会让「我明明写了 deny」变成一句谎。
- **仍然不上网页 `/settings`**：放宽/收紧权限是安全决定，白名单仍只有那六个界面偏好。
- **用户级、跨项目**：与 `permission.readRoots` 同族；项目里写不了自己的越权。
- **第一个有产品写侧的用户级权限键**（刀67b，2026-10-20）：确认条上的「总是允许（写进设置）」点一下，就把那条规则
  追加进这个键（`persistPermissionRule`）。写之前**重读**一遍盘上的值再追加——不覆盖用户手改；
  同一条已在则不动（幂等）。落点与撤销方式印在选项说明里（「写进设置 `permission.rules`：allow bash ← …，
  删掉那条即可撤销」）。**记忆里的那份同时 push 一份**（policy 与 `命中权限规则` 看的是同一数组）
  ⇒ 本会话下一次调用就不问了。写盘失败时**这一次不放行**并如实说明（见 `spec/permission-response.md`）。
- **也是第一个有删侧的用户级权限键**（刀69）：`/permissions rm <序号>` 会把那一条从内存与这个键里**一起**删掉
  （盘上按**内容**过滤——用户手改过文件时顺序/条数都对不上，按下标切会删错一条且没有回执）。
- **可选的自证样例**（`P1-04`，2026-10-21）：每条可带 `examples: { match?: string[]; notMatch?: string[] }`
  ——作者把「这些该命中 / 这些不该命中」写进设置，装配层真跑一遍匹配器并在 `/permissions` 里如实报结论
  （`自证 2/2` / `自证失败：反例「npm publish」被命中` / `无自证（原因）`）。样例字符串按该规则的**匹配维度**
  解释（shell ⇒ 命令；路径类 ⇒ 路径）。`examples` 不吃 schema 的那套校验（`permission.rules` 是
  `object[]`，items 的字段不逐项生成），脏项在 `解析权限规则` 里逐条丢掉。**写侧不产它**：确认条上的
  「总是允许」写出的规则没有作者意图可表达。详见 `spec/policy.md` 的「规则自带自证」演进节。

## 演进（2026-10-21，`P1-29` 第二批）：压缩旋钮进设置面 —— 买到的是**持久与可发现**


五个压缩旋钮此前只有 env（`DALUO_SESSION_KEEP_MESSAGES` / `KEEP_TOKENS` /
`RESERVE_OUTPUT_TOKENS` / `COMPACT_BUFFER_TOKENS` / `LLM_SUMMARY`）。env 改一个值要么每次
启动前 export，要么写进 shell rc（于是整台机器、所有目录、连 `daluo auth` 都一起变，而且
**这个仓里没有任何地方能回答「现在到底是多少」**）。设置文件买到的是这三样：
**持久**（写一次就在）、**可发现**（`spec/settings.md` 的表格 + `schema/settings.schema.json`）、
**可审计**（`loadSettingsSync` 是唯一读入口，不必猜 shell 里 export 过什么）。

> ⚠ **自我否决（同日复核）**：这一节初稿写的是「env 是进程级、压缩是**项目级**——同一个 shell
> 里两个项目该有两个值」。**这句是错的**：`globalSettingsFile()` 是**用户级单份**
> （`~/.config/daluo/settings.json`，`project-paths.ts:132`），仓里没有项目级设置覆盖
> ⇒ 设置面和 env 一样给不了「两个项目两个值」。真实收益只是上面那三样（持久/可发现/可审计），
> 与作用域无关。**「按项目分档」是独立缺口**，登记在下面「作用域缺口」段——它不能顺手做，
> 因为项目级设置是**仓库带进来的内容**，`permission.*` 一类键一旦可被项目覆盖就是安全面。

现在它们都有同名设置键（`设置项们` 里登记，`schema/settings.schema.json` 由生成器写出）：

| 键 | 类型 | 缺省 | 同义 env |
|---|---|---|---|
| `compaction.keepMessages` | integer ≥ 3 | 40 | `DALUO_SESSION_KEEP_MESSAGES` |
| `compaction.keepTokens` | integer ≥ 1000 | 20000 | `DALUO_SESSION_KEEP_TOKENS` |
| `compaction.reserveOutputTokens` | integer ≥ 1000 | 20000 | `DALUO_SESSION_RESERVE_OUTPUT_TOKENS` |
| `compaction.bufferTokens` | integer ≥ 0 | 13000 | `DALUO_SESSION_COMPACT_BUFFER_TOKENS` |
| `compaction.llmSummary` | `on`/`off` | `off` | `DALUO_SESSION_LLM_SUMMARY` |

**优先级：设置 > env > 产品缺省。** 设置文件是**用户对本机 daluo** 的显式意图（手改，或将来由面板写），
env 是进程默认（部署 / CI 的粗调，也可只对一条命令生效）。两者都给且不同时以设置为准——否则「我明明在设置里设了」会变成
最难查的那类现场。反向也钉住了：**只设一项不会整份覆盖**，没写的那些仍然听 env。

### 作用域缺口 —— 同日落地：项目级设置覆盖（白名单 + 默认拒绝）

用户级单份 ⇒「同一个 shell 里两个项目两个值」**没解决**。同日补上 `<cwd>/.daluo/settings.json`
覆盖层（`loadSettingsForProject(用户文件, cwd)`，装配层一处接入，`run`/`chat`/`tui` 三入口同时生效）。

它与用户级设置有个本质区别：**项目级文件是仓库带进来的内容**——`git clone` / `git pull`
就能改你的 daluo 行为。所以三条安全前置条件缺一条都不开：

1. **白名单键**才允许项目级覆盖：只有 `compaction.*`（5 键）与 `ui.*`（7 键）——共 12 键，见下表。
   初稿这里写的是「`compaction.*` / `ui.*` / `pricing.*` / `tools.*`」，落地时收紧：`pricing.*` 会让
   「花了多少」读数说谎，`tools.*` 里有超时/上限（改大等于绕过预算）。**宁可少给，缺口另开一条。**
   `permission.*`（规则 / 只读程序 / 可读根）、`llm.*`（端点 / 凭据）、`authorizations`、
   `lsp.*`（会起进程）**必须禁**——一条写进仓库的 `permission.rules: allow bash ← rm` 就是
   自动放行任意命令，且用户完全不会去看 `.daluo/` 里有什么。
2. 被忽略的键要**如实告知**（「本仓的项目级设置里有 N 个键属于禁止作用域，已忽略」），
   不能静默——静默会让作者以为自己生效了。
3. 白名单**默认拒绝**：新增设置键若没登记「可否项目级」，一律按禁止处理
   （与 `blind-spot-registry` 同一条纪律：没登记就是没覆盖）。

**落地形态**（`settings-schema.ts` 的 `可项目级键`，白名单本身就是代码）：

| 可项目级（12 键） | 理由 |
|---|---|
| `compaction.keepMessages` / `keepTokens` / `reserveOutputTokens` / `bufferTokens` / `llmSummary` | 压缩预算：压多少、留多少，是项目口味 |
| `ui.theme` / `fontSize` / `sendWhileBusy` / `processDisplay` / `goalMode` / `vim` / `scale` | 外观：长什么样 |

**不许进白名单的**（写进代码注释，让下一个人别再问一遍）：`permission.*`（一条写进仓库的
`allow bash ← rm` 就是自动放行任意命令，而用户根本不会去看 `.daluo/`）、`llm.*` / `models.*`
（换端点或换模型 = 把请求发到别处，或换掉成本口径）、`pricing.*`（改金额读数 = 让「花了多少」说谎）、
`authorizations` / `memoryGrants`（授权账本是**用户裁定**，不能让仓库替用户签名）、`workspace.*`
（会话落点）、`ui.sessionOrder`（那是**本机状态**，会被本机写回，不是对项目的偏好）。

**`plugins.disabled` 不进白名单**（模块 11，2026-11-04）：值 = 被页面停用的用户插件 id 数组。它必须活在
**用户级**——项目级写这个键等于「拉一个仓库就能停掉你本机的安全/省钱插件」，与 `permission.*` 同一条理由。
内置 / 注册表插件不在射程内（装配侧只对用户条目过滤，见 `spec/plugin-system.md` 演进节）。

**写盘只写用户级**：装配层落盘仍是 `loadSettingsSync(用户文件) → saveSettings(用户文件)`。
拿合并结果去写会把项目级里那几个「被忽略」的键顺手写进用户设置——那是把仓库的意图
偷渡成用户的意图。

**告知在前置条件②的位置**：`项目级忽略提示(被忽略)` 生成一句话（哪个文件 / 哪几个键 / 为什么 /
去哪看全表），TUI 在起手以 `role: 'system'` 条目印出来（`TuiAppProps.bootNotices`）。
系统条目不会赶走首屏卡片（刀78 的空态判据只要求「没有非 system 条目」）。

这条「起手通知不破坏首屏」**由两条判据钉住**（`tui-layout.test.ts`「起手通知」），因为它已经错过一次：
① 零条通知 ⇒ `initialModel()` 与 `emptyTui()` **逐字等价**（整个模型 `toEqual`，不是「屏上看起来一样」——
空条目在屏上就是一行空白，肉眼看不出；`entries.length === 0` 另钉一遍）；
② 有通知 ⇒ 首屏第一行仍是卡片顶边、卡片整块 `slice(0, 卡片行数)` 与 `起手提示()` 全等（通知不许插进卡片中间）、
且通知必须**真出现在屏上**（只进模型不渲染 = 假绿）。变异 3/3 真红：通知不落条目 / 零条留空条目 /
空态判据退回 `entries.length === 0`。

**判据 11 条（core）+ 3 条（装配层），变异 4/4 真红**：
① 白名单加一条 `permission.rules` ⇒ 2 条红（「安全面永远不在白名单」+ 「安全面键被点名忽略」）；
② 合并不过滤（全收）⇒ 3 条红；
③ 装配层不合并项目级 ⇒ 2 条红（穿透 + 被忽略）；
④ 提示恒不出声 ⇒ 1 条红。
其中「**安全面键永远不在白名单**」那条判据不靠记性：它按前缀（`permission.` / `llm.` / `models.` /
`pricing.` / `workspace.` / `authorizations` / `memoryGrants`）扫白名单，谁把安全面键加进去就红。

**边界（如实记）**：
- 项目级文件**缺省不建**（`projectSettingsFile` 不做 `mkdirSync`）：可选覆盖层，不该让用户仓库
  的 `git status` 永远脏一条。
- 只有 CLI/TUI 三入口合并（与 `compact` 的设置面同一条边界）；`serve` / `mcp` 仍只认 env。
- `mergeProjectSettings` **不看值、只看键名**：值类型校验留在各读取方（`sessionCompactBudget`
  那类 fail loud 仍在原位生效）。
- 合并只在**启动时**发生一次；项目级文件在会话中途被改不会热生效（与用户级一致——只有
  `/model` 那条路会现读）。

**非法值两边都 fail loud**（`compaction.keepMessages: 2` ⇒ 装配期抛，消息点名设置键）。
同一个旋钮两套容错（env 抛、设置静默取缺省）会让「设了没生效」变成常态，而压缩设错的后果
（每轮都压 / 压了等于没压）只能靠人看出来。

**schema 的数值域是运行时的下限的逐字复制**：`minimum` 与 `COMPACTION_*_MIN` 同源，判据拿它们当尺子
（差一就变成「编辑器放行、运行时抛」）。`bufferTokens` 的下限是 **0** 而不是 1000——贴着窗口边压是
一种正当取舍，声明成 1000 会把一种合法配置挡在编辑器外。

**改完什么时候生效**：下一次装配会话起（`/model` 换模型本来就要重算预算，那时会**重读**设置）。
`/compact` 手动压缩用的是当前会话已有的预算，不重读。

**边界（如实记）**：
- **`daluo serve` 与 `daluo mcp` 仍只认 env**——它们没有设置文件的句柄，接上要另开一刀
  （与「`permission.rules` 只对 CLI/TUI 生效」同一条既有边界：server 那条装配不声明 `可持久化规则`）。
- **不上网页 `/settings` 白名单**：仍是那六个界面偏好。压缩旋钮是「写文件 / 手改」级的东西，
  给它做一个滑块之前得先有「改坏了怎么回滚」的答案。

## 演进：`llm.responseFormat` 是第一个 `llm.*` 键（2026-10-22）


`可项目级键` 白名单里明令 `llm.*` 不许进（换端点 = 把代码片段发到别处）。新加的
`llm.responseFormat` 不改端点、不改账目，但**照旧只留用户级**：它改的是「请求体的形状」，
而项目级设置文件是 `git clone` / `git pull` 就能带进来的内容 —— 让仓库决定「你所有回复必须是 JSON」
不合适。所以这条键不破例，白名单一句没动。

安全面扫描那条判据（按 `llm.` 前缀扫白名单）因此仍然有效，不需要为它开豁免。

配置面有两处，层级与 `compaction.*` 同口径：**用户级设置 > `process.env` > 项目 `.env`**。
落地在 `resolveLlmEnv`（`packages/cli/src/user-config.ts`）末尾：这个函数是**逐键枚举**的，
「漏一个键 ⇒ 那个旋钮在产品入口上就是空壳」，所以新键必须在两处类型声明和末尾合成里各出现一次。

## 演进（2026-10-23）：设置写在**顶层** = 静默不生效 ⇒ 认出来并出声


来源：GitHub issue #6（外部宿主）的旁注。他们为让远程 MCP 工具在 headless 下可用，写了：

```jsonc
{ "version": 1, "permission.rules": [ { "action": "allow", "tool": "mcp__auriga__spec_tree" } ] }
```

文件在、`daluo` 能读能存，**但规则一条都不生效**——顶层只认 `version` 与 `values`，其余键原样进
`SettingsFile.extra`（那是「更晚版本 / 别的工具写的键」的容错皿，见文件头纪律①）。
症状是「配了却被 `policy-denied`」，而病灶在「少写了一层」，两者隔着整条策略链。

**认出来**：`顶层错位键(settings)`——判据收得极窄，**只看顶层键名是否等于已登记的设置键**
（`设置项们`）。顶层出现别的键一律不算：那条容错是有意的，误报会把正常文件念成错。

**出声，不抛**：`loadSettingsSync` 的纪律是「坏设置不当空、也不让产品不可用」（文件头纪律②）。
写错一层的后果是「某项配置没生效」，不是「产品坏了」⇒ 出声 + 指路即可。两个通道各司其职：

| 入口 | 通道 | 为什么 |
|---|---|---|
| `run` / `chat` | stderr 一行（`设置错位出声`） | headless 宿主抓 stderr；stdout 契约（恰好一个 result / 流 ≡ 日志）一个字不动 |
| TUI | `bootNotices` 首屏 | 进 alternate screen 后 stderr 会被清屏盖掉 = 等于没说 |

同一套通道分工后来被**运行期的 env 旋钮**复用（`spec/config-guard.md` 演进「运行期同一条纪律」，
issue #45）：未识别的 `DALUO_*` 也走 —— `run` / `chat` / `serve` 的 stderr 一行、TUI 的 `bootNotices`。
判据 `/` 理由完全相同（headless 宿主抓 stderr；TUI 不写 stderr），故不再另起一张表。

**判据与变异（4/4 真红）**：core 5 条（认得出 / values 下不算 / 顶层别的键不算 / 多个键排序稳定 /
真文件路径）+ CLI 3 条（扁平出声 / 正确形状无声 / 没有文件无声）+ 真 pty 1 条（TUI 首屏真出现、点名那个键）。
变异：恒返回空（core 3 + cli 1 红）/ 放宽成「顶层任何键都算」（core 1 红）/ TUI 不接（e2e 1 红）/
headless 通道不说（cli 1 红）。

**判据自己踩的假绿（记下来）**：第一版 CLI 判据把 `home` 当配置目录传（真实参数是
`~/.config/daluo` 这一层），于是阳性那条红、**两条阴性对照假绿**——它们写到了 helper 不读的路径上。
阴性对照假绿比阳性对照红更危险：它什么都不验却很安静。

## 演进（2026-11-01）：`agent.personaFile` —— 默认人格文件（用户级、`--persona` 按次覆盖）


**问题**：`--persona <file>` 要求每个会话重敲路径；没人会为了「一直是小罗」每次都打一遍。

**选择**：用户级设置键 `agent.personaFile`（string），指向一份人格文件；`--persona` 按次覆盖它。
生效链：`--persona` > 设置 > 无（无 ⇒ 缺省编程 agent 的 `CORE_SYSTEM`）。解析统一收在 CLI 装配层
`setupSession`（`packages/cli/src/persona.ts` 的 `resolvePersona`），run / chat / tui 三入口同一处读。

**为什么是用户级、且刻意不进 `可项目级键` 白名单**：人格文本整份进 system 首段（`spec/system-prompt.md`
决策 9），`git clone` 一个仓库不该能改你的 agent 身份。项目级只放压缩预算与外观（既有边界）；
`agent.personaFile` 写在项目级会被记入「被忽略」并如实告知。

**判据**：`packages/cli/test/persona-e2e.test.ts` 3 例（设置生效 / `--persona` 覆盖 / 设置里的文件不存在
exit 42，真子进程 + mock LLM 记录请求体）；`persona-command.test.ts` 的 `use`/`clear` 覆盖「写设置 / 删键」
（真 tmp 目录）；settings 注册表一致性（`schema-install-consistency`）与导出（`schema-export`）回归。
`userConfigDir` 在 Windows 读 `USERPROFILE` 而非 `HOME`（`packages/core/src/session/user-config.ts`）——
e2e 隔离 HOME 时必须同时设 `USERPROFILE`，第一版两例因此假绿/假红。

**边界**：设置在**会话装配期**读一次；`--resume` 恢复会话时按当前设置重算静态 system（不重传 `--persona`
也会用默认人格，而不是退回 `CORE_SYSTEM`）；要「恢复后零漂移」仍需把人格落进装配状态（同 `spec/system-prompt.md`
决策 9 的边界，改事件契约须先改 spec + 测试）。
