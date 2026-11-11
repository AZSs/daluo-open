# 设置底座 + 项目（工作区）选择与切换

> 状态：**proposed（2026-09-16）**。用户口径：「需要客户自己选项目，他选哪个，就存哪个，这个其他项目有参考的」。
> 上游证据：dsh `packages/api/workspace-controller/src/directory-picker.ts`（174 行，**逐字实读**）。
> 本片把 `spec/web-desktop.md` §7/§8 里**归属=宿主**的两行（目录选择器、设置的持久化层）落成实现。

## Problem Statement

页面现在只会用**启动时的工作目录**：头部那颗 chip 是死的，用户没法换项目。换项目的唯一办法是
杀掉服务、换个目录重启——这与「一个 agent 产品该有的样子」差得远。而 dsh 的模型里，
**工作区是会话的属性**（`WorkspaceFileScope` 由 header 的 `cwd` 解析出来），所以它天然能换。

我们要在**不改会话模型**的前提下给出这条路：让用户自己选目录、选中的**登记进注册表并记住**、
当场生效（不必重启）。

## Solution

### 决策 1：设置另起一个文件 `<configHome>/settings.json`（**不是**塞进 config.json）

`config.json` 由凭证那条路拥有（`daluo config`、LLM 三键），而它的读写实现**只认已知字段**：
`loadUserConfig` 只挑 `baseUrl/apiKey/model/contextWindowTokens/trustedDirs`，`saveUserConfig` 也只写这几个。
若把设置混进同一个文件，**下一次 `daluo config` 保存就会把设置静默抹掉**——这不是风格偏好，是等着发生的丢数据。

所以：

- 设置落 `<configHome>/settings.json`，形状 `{ version: 1, values: { "<namespace>.<key>": <JSON 值> } }`；
- **读写都保留未知键**（与上面那条教训相反的做法：新版本或别的工具写的键不许被抹掉）；
- 命名空间用点分键（`workspace.activeRoot`、`workspace.pickerRoots`），值必须是 JSON 可表达的值；
- 文件损坏 → 当空设置（**不抛**，与 `loadUserConfig` 同一条容错纪律）。

> **如实记**：两个配置文件是当前实现的产物，不是终态。归宿应是「一个文件 + 保留未知键的读写」，
> 但那要求先把 `user-config.ts` 的读写改成保留未知键；本片不顺手改凭证那条路（它牵着 onboarding/trust），
> 记为后续。**不隐瞒**：这条取舍写在这里，而不是让后来者自己撞见两个文件猜为什么。

### 决策 2：浏览面 `GET /fs-dirs`——**只列目录、限定在允许根内**

上游 `directoryPicker.list(path)` 的语义照借：初始 = home，返回该层 + 祖先链；**能力缺失明拒而不是近似**
（`refuse rather than approximated`）。我们的形态：

- **只列目录**（`entries` 里只有目录名）：选项目只要目录，**列文件等于把整个文件系统的目录树白送出去**——
  那是 `/files` `/file` 那条面的事，不该在这里再开一次。
- 初始路径 = `$HOME`；`path` 必须在**允许根**内（缺省 `[realpath($HOME)]`，可由设置
  `workspace.pickerRoots` 加宽）。判定与 `/files` 同款：realpath 解析后必须落在某个允许根之内 ⇒
  工作区外的软链与 `..` 都出不去。
- **这一条面按设计会回吐绝对路径**（选项目要的就是路径），与 `/files`「绝不回绝对路径」的纪律**不冲突**：
  那条纪律的目的是「别把工作区根白送给页面」，而这里路径就是产品本身。两者都在 spec 里写清，
  免得后来者以为是笔漏。
- 有界：一层最多回 `MAX_DIRS=500` 个目录并如实报 `truncated`。

### 决策 3：切换 `GET /workspace` + `POST /workspace {path}`——**选中即登记 + 记住 + 当场生效**

- `GET /workspace` → `{ root, name, registered }`（页面头部据此显示项目名）。
- `POST /workspace {path}` 一次做三件、每件都有判据：
  1. **登记**（`WorkspaceLog.create({ root: realpath(path), title: basename })`，M1-2 的注册表，**幂等**）
     ——「他选哪个，就存哪个」；
  2. **记住**（写设置 `workspace.activeRoot`）——下次启动/刷新还是它；
  3. **当场生效**：切换本进程的活动根，并**作废并关闭缓存的工具装配**（装配里捕获了旧的 cwd：
     policy 白名单、会话索引、repo_graph 都按旧根建过）。
- **旧会话不迁移也不丢**：会话日志住在各自工作区的 `.daluo/sessions/`。切过去看不到它们，
  切回来就还在——这条要写在 spec 里，因为它就是「活动根」这个语义的推论。
- 校验：路径必须存在、必须是目录、realpath 必须落在**可切换根**内；否则 `400`（`bad-request`/`outside-workspace`）。
- **可切换根 = 允许根 ∪ 已登记的工作区根**（2026-09-19 修订，用户实测驱动）。此前只看 `pickerRoots`，
  于是「菜单里摆着的工作区」与「切得过去的工作区」是两个集合：用户在 D 盘开的项目登记在册、菜单里就摆着，
  点它却回「切不过去：路径在允许浏览的根之外：D:\DesktopProjects\Nodejs\daluo」——**假 affordance**
  （摆一个点不动的入口比不摆更坏）。而这条路本来通着：CLI/`serve --cwd` 早就能以它当根启动，
  只有 UI 回不去，等于「切走就再也切不回来」。
  **边界**：只有**切换**放宽——`/fs-dirs`（浏览）仍只认 `pickerRoots`：
  「回到用过的项目」与「拿 cookie 就能枚举整个文件系统」是两件事，决策 2 那条安全理由一个字没变。
  实现是纯函数 `switchableRoots(roots, registered)`（顺序稳定、去重），判据 8 + 变异（退回只看 roots 即红）。
- **认 cookie**（与其它端点同一道信任围栏）。

#### 决策 3 的补丁（2026-11，工作区实体面第 1 刀）

实体层（`WorkspaceLog` 的 `create`/`rename`/`reorder`/`unregister`）早就齐了，缺的是「按 id 认人」的宿主 API。
补两条，都不新增实体能力：

| 端点 | 语义 | 失败路径 |
|---|---|---|
| `POST /workspace/select {workspaceId}` | 按**列表里的那一项**切根（与按路径切等价地走 `resolvePickableDir` + 写设置 + `switchRoot`） | id 不存在 ⇒ `404`；目录已被删/移走 ⇒ `404`（复用同一条解析路径，**不放松任何包含判定**）；有会话在跑 ⇒ `409 busy` |
| `POST /workspaces/rename {workspaceId, title}` | 改显示名（落 `workspace/renamed` 事件） | id 不存在 ⇒ `404`；空名 ⇒ `400`；**重名 ⇒ `409 conflict`** 且注册表一个字不动 |

- **为什么按 id 切不是「按路径切」的糖**：菜单点的是列表项，不是一条路径。三种情形不等价：注册表存
  realpath 而用户手里可能是符号链接写法；root 已删的死条目（按路径说「没有这个目录」，按 id 才能说
  「这一项的工作区没了」）；`GET /workspaces` 合成的 `'active'` 占位条目根本不对应路径。
- **`'active'` 可点**：它切到当前根并直接回现状（**不重建资源**）——菜单里摆着就必须能点（同「假 affordance」那条）。
- **重名为什么在路由层先判一次**：`log.rename` 的重名拒绝是**抛 `Error`**，穿到端点就成了 `500 internal`
  （界面只能说「保存失败」）。路由层按注册表现状先判只为**让状态码说真话**；语义裁决仍归 `foldWorkspaceEvent`
  （自查漏掉的拒因会以异常露出 = fail loud，不静默通过）。
- **切根前先登记旧根**（本次顺带修的真缺陷）：`POST /workspace` 此前只 `create(target)`，旧根只在
  「恰好先调过 `GET /workspaces`」时才登记 ⇒ 从别的入口切走会让旧根从菜单里消失（「切走就再也切不回来」）。
  现在切之前在 `ensureRegistered(root())`，并在其后**重新 `restore` 注册表**——`ensureRegistered` 另起一个
  `WorkspaceLog` 实例写同一份账本，手里的实例 seq 当场过期（`append` 的串行化只保护同一实例）。
- **排序（`reorder`）仍未做**：菜单暂无排序 UI，实体能力已在账本里、无消费方 §不接（同一刀不铺空面）。
- 判据：`packages/server/test/workspace-lifecycle.test.ts` 8 条（真 e2e 主线 + 三条失败路径 + `'active'` 可点
  + 空名/缺字段 + 改成自己名字幂等），变异 6/6 真红。

### 决策 4：呈现（下一笔提交）——头部项目名可点，弹层浏览 + 「选中此目录」

选完 `POST /workspace` 成功后 `location.reload()`：最省状态、最不容易出现「界面说切了、底下没切」。

## Testing Decisions

1. **设置读写**（core）：未知键**保留**（写回后仍在——这条直接钉住决策 1 的教训）；损坏文件当空不抛；
   缺目录自动建；namespace 读值/列表值的类型校验（错类型当没设）。
2. **浏览面**：初始 = HOME（不传 `path`）；只回目录不回文件（造一个文件，断言不在 `dirs` 里）；
   越界（`..`、HOME 外的绝对路径、指向外部的软链）→ 400 且不回吐内容；一层超上限 → `truncated: true`；
   无 cookie → 401。
3. **切换**：`POST` 后 `GET /workspace` 返回新根；**注册表里真有这条**（读回注册表文件核对 root/title）；
   设置文件里 `workspace.activeRoot` 真的写成新根；`/files` 立刻按新根列（例如新根里放一个标记目录，
   切换后能列到）——**「当场生效」必须有这条端到端证据**，不能只看返回值。
4. **作废装配**：切换后 `sessionIndex`/policy 跟着新根（用「新根里造一个标记文件，`/search` 或 `/files` 能反映」来证）。
5. **拒绝口径**：不存在的路径、非目录、越界路径各 400 且**注册表与设置都不变**（失败不能留半截状态）。
6. **变异**：①浏览面连文件一起列 ②越界判定去掉 realpath 那道 ③切换不写设置 ④切换不登记注册表
   ⑤切换不作废装配。
7. **活体**：真服务上切到一个临时项目目录 → 头部/`/files` 都变；重启后仍是它（设置生效）。
   再把项目切回来。

## Out of Scope（本片不做，附理由）

1. **原生目录选择器**（`native` 档）：上游那个是给桌面壳的 OS 弹窗；Web 载体没有这个能力，
   而按上游的规矩「能力缺失就明拒，不近似」——故本片只做 `browse` 档。
2. **新建目录**（上游 `createDirectory`）：它是一条**写**面，要走 policy 与审批（`spec/c1-permission-ask.md`），
   与本片的只读浏览不是一件事。需要时另片。
3. **每个会话各自的 cwd**（dsh 的模型）：我们是「活动根 = 进程属性」，切根只影响**新**会话与文件/检索面。
   改成会话级要动 `SessionEvent`（会话头存 cwd）+ 侧栏按工作区分组，是另一个量级的改动。
4. **多工作区并排 / 跨工作区检索**：同 3 的推论，另片。
5. **设置的 UI 面板**（字体、字号、主题写进用户配置等）：本片只做「项目」这一个消费者，
   其余等有真实需求；**不铺空面板**（`CLAUDE.md:12`）。

## 决策 5：**设置面板**——每一项背后都有真行为（2026-09-16）

dsh 的设置是一棵树（General / Models / Plugins / Agent presets / Skin Center / Pet / Usage Statistics…）。
对我们有意义的是**「这一项改了会真的改行为」**——不铺空壳（`spec/roadmap.md:18`）。所以本片只开这几行为：

| 面板项 | 键（落盘） | 真的会怎样 |
|---|---|---|
| 主题（跟随系统/亮/暗） | `ui.theme` | 换 token 表（与主题接缝同一条） |
| 对话字号（12–18） | `ui.fontSize` | 只改 `#stream` 的 `--chat-font`；**不动侧栏与头部的密度**（那是设计，不是偏好） |
| 界面缩放（自动/100/125/150/200%） | `ui.scale` | 整页一起放大（root `zoom` + `--ui-vw/--ui-vh`）：字号、内边距、面板宽、0.5px 线**同时**放大，一个设计数字都不动。**自动档**按「窗口 vs 设计参照 1280×800」推断（≥1.5 取 150%、≥2 取 200%，否则 100%）；**缺省 `auto`**（由来与实测见 `spec/web-ui.md` 决策 62） |
| 跑着时发送（排队/插话） | `ui.sendWhileBusy` | 决定「发送键」的运行中语义；另一个档位挂在旁边的副键上（两档互补） |
| 完成回合的过程（折成一行/全摊开） | `ui.processDisplay` | 决定 `shouldFold` 的第一条：`expand` ⇒ 连失败都不折 |
| 目标模式（关/开） | `ui.goalMode` | 决定这一轮有没有「目标」这一步：开了才有 `goal` 工具与 `GOAL_PROMPT`，且活跃目标下必须显式表态才算完成；**缺省关**——普通问答与只读探查不该被催着表态（`spec/a2-plan-goal.md` 演进7） |

- **接口只认白名单**：`GET/POST /settings` 只读写这六个键 + 只读回显 `models.default`。
  设置文件里还有工作区根、模型清单这类东西，网页没有理由去写它们（写错=把用户的项目配置改坏）；
  白名单之外的键**写了也不认**。落盘用**命名空间键**（`ui.theme`），接口用友好名——两者的映射只在服务端一处。
- **值一律归一化**：越界字号夹到区间、三态乱写回落安全缺省（主题→`system`、跑着时发送→`queued`**不打断**、
  过程→`fold`）。手改坏一份设置不该让页面崩。
- **两档开关只认字面 `on`**（`ui.goalMode`）：别的字符串一律归一化回 `off`——**一个手滑的字符串不该把闸打开**。
  它与 `DALUO_GOAL=1`（CLI/MCP 侧）、`RunInput.requireGoalCompletion`（嵌入方）是同一个开关的三种入口。
- **未知键原样保留**：由 core 的 `saveSettings` 保证（顶层未知键与 `values` 里的陌生键都留着），
  判据直接断言「别人的键还在」。
- **权限档只读回显**：`profile` 由**启动环境**（`DALUO_PROFILE`）决定。把「放宽自己的权限」做成网页可写的
  开关是**安全决定**，不该顺手加——要加得单独拍板（面板上写明理由，不给灰按钮）。
- **配置文件**：面板显示路径 + 一键复制（浏览器打不开本地文件，就把路径交出去，别假装能打开）。
- 主题从「只写 localStorage」改成写设置（**偏好是用户的，不是某台浏览器的**）；侧栏折叠这类**视图态**
  仍留在 localStorage——它不是偏好，是「这台机器上我想怎么看」。

### 判据（补充）

4. **端点**：缺省值可读；白名单内的键生效且**越界值被归一化**；白名单外的键写不进来；
   顶层未知键与 `values` 里的陌生键**原样保留**；无 cookie → 401。
5. **取值规则**（core）：字号夹区间、非数字回落缺省、三态乱写回落安全缺省（每条都是「宁可保守」的方向）。
6. **页面接线**：面板骨架（`hidden` 纪律同 picker）、三个分段控件的 `aria-pressed` 跟随设置、
   字号 ± 走步进函数、四个键都调 `POST /settings`、点外面/Esc 收起。

## 决策 3 修订：启动时的活动工作区根（2026-09-16）

原话（`server.ts` 里的注释，仍保留其精神）：「启动值 = `opts.cwd ?? process.cwd()`——**显式给的目录优先**；
设置里的『上次项目』不做隐式接管，那会让『在 A 目录起的服务』实际服务 B，属于惊吓不属于便利」。

**问题不在那条理由，在于它被 CLI 架空了**：`daluo serve 3000`（位置参数是**端口**，没有目录参数）
却无条件把 shell 的 cwd 当「显式目录」传下去，于是「设置里上次选的项目」永远被覆盖——
用户在界面里选了 A、重启又服务 B，**这才是真惊吓**（实测：设置里记着 `changxi`，实际服务的是 `daluo`）。

修订后的优先级（三档，各解决一件事）：

1. **显式 `--cwd <目录>`**（新增旗标）→ 它赢。老决策的原始意图（显式给的目录优先）原样保住。
2. 没给 `--cwd` → **设置里 `workspace.activeRoot`**，且那个目录**真的还在**（`existsSync`）。
3. 都没有（没记过 / 目录没了）→ `process.cwd()`。

配套两处：

- `ServeCommandInput` 把「shell 的 cwd」与「显式工作区根」**分成两个字段**：前者只用来就地取 `.env`/凭证，
  后者才进 `createDaluoServer`。这处拆分就是这次修订的落点。
- 读设置用 `loadSettingsSync`（构造期要同步决定起点值）；读失败/形状不对当没记过——起点值不值得让服务起不来。

判据：①没给显式目录 + 设置里有（目录在）→ 用它；②给了显式目录 → 它赢；
③设置里的目录已不存在 → 回落 `process.cwd()`。三条各一条断言（隔离 HOME，见同日的教训）。

## 决策 6：**菜单式切换** + 侧栏**按工作区分组**（2026-09-16）

原状：选项目只有「浏览目录」一条路（每次换项目都要翻目录树），侧栏只有当前一个工作区的扁平列表
（`ui.ts` 里还留着注释「跨工作区浏览要服务端能读别的 root，另案」）。本片把那一案做了：

- **菜单式切换**：点头部项目名 → 菜单（**已登记的根一步切换** + 最后一项「浏览目录…」）。
  数据面 `GET /workspaces`：把**活动根并进列表**（启动时用的根不一定被登记过，不并的话菜单里连「当前」都不出现），
  每项带 `active` / `exists`（目录被删被移**如实标**，别点了才发现）。
  为什么要有它：「换回上次那个项目」是最常见的动作，不该每次都翻目录树——这正是 dsh 那排工作区图标的作用。
- **侧栏按工作区分组**（`GET /sessions?grouped=1`）：**活动根在第一个**（用户在看的是它），其余根只读列出。
  读不到/目录不在的根**如实标**，不让一个坏根吞掉整张表。
- **活动根会自动补登记**：启动时用的根（`--cwd`/设置/cwd 决定的那个）不一定会被登记，
  不补的话切到别的项目后，菜单/侧栏里就再也找不到它了（切回去的路断掉）。`/workspaces` 与
  `/sessions?grouped=1` 在列之前幂等补登记当前根——「打开过的工作区」与菜单保持一致。
- **跨根交互的边界**：服务端仍只**服务**一个根（工具/policy/写都在活动根下）。别的根的行
  **不给行操作**（重命名/归档/删除都走活动根的路径门，给了也只会 400 —— 不给假按钮）；
  点别的根的会话 = **先记下（根+名）→ 切根 → 重载**，重载后由「刷新记得住会话」把它接回来。
- **会话记忆必须连根一起记**（活体验收逮到的）：文件名 `s-<时间戳>.jsonl` 在不同工作区里**会重名**，
  只记名字会串台——实测切回 daluo 时把**同名的**那条 daluo 会话接了回来（头部一度显示 changxi 那条的标题）。
  所以记忆存 `{root, name}`，恢复时**根要对上**、列表里也要真有它，否则清掉记忆、安静停在空态。
- 会话数量与筛选（搜索框）仍只作用于**活动根**（那是「我正在这个项目里干活」的口径）。

判据：`/workspaces` 报的就是活动根、列表里含活动项（隔离 HOME 后也成立）；`/sessions?grouped=1` 的第一组是活动组；
页面接线（菜单骨架、`/workspaces`、浏览入口、grouped 取数、别的根不给行操作、点它=先切根）。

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
