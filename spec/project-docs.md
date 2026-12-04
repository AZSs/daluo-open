# 项目规范四级加载（对齐 claudecode 的 memory 文件层级）

> 状态：**draft（P0，2026-12-04）**。前身：`spec/system-prompt.md` 决策 6（仓根五处固定位置）。
> 本 spec 把那五处扩成 Managed / User / Project / Local 四级，并补齐 rules 目录、`@include`、
> 排除模式、额外目录、条件规则、去重与预算。

## Problem Statement

大罗现在只在会话建立时读 **cwd** 的五份文件（`packages/core/src/agent/project-docs.ts:84-93`），
子目录规范靠「读过该子树」懒注入（`packages/core/src/agent/nested-docs.ts`）。四个硬缺口：

1. **从子目录启动会丢仓根规范**。`project-docs` 读的是 cwd，不是仓根；`nested-docs` 又假定
   「根规范已经常驻」并把仓根排除在祖先链外（`nested-docs.ts:4,9,109`）。两者在 cwd≠仓根时互相矛盾
   ⇒ 在 `/repo/apps/web` 里开会话，`/repo/CLAUDE.md` **一次都不会被注入**。这是当前最硬的缺陷。
2. **没有 Managed 层**。机器级统一政策（组织/镜像/受管环境）无处安放。
3. **`.claude/rules/*.md`、`@include`、排除模式全都没读**。规范只能堆在单文件里：长规范无法拆分复用，
   想退掉某个文件也没有入口。
4. **没有总预算，返回值也撑不起可观测性**。层级一多静态 system 无界增长；而加载结果只有 `docs`
   （`project-docs.ts:61-63`），说不出「谁被排除、谁被省略、谁读不了」。

## 与既有设计的关系

- 只影响**静态 system 的内容**；不碰事件日志、fold、决策点（三原则不动）。
- 保留 `G4-32` 的裁定：多层**一律拼接**，冲突以**靠后者**为准，不引入「重叠部分整段替换」的覆盖语义。
- 本 spec 兑现 `G4-27`（条件规则）、`G4-31`（祖先链）的触发条件，并取代决策 6 的「不做」清单
  （父目录链、rules、`@include`、排除、额外目录）。
- 项目规范是**仓库内容当指令**（prompt injection 面）。本 spec 只改「读什么、按什么顺序读」，
  动作仍受 policy / guardian / 文件门约束。

## Solution

**四级 = 四类指令文件，加载顺序即优先级（越靠后越具体）**：

```
Managed 文件 → Managed rules
→ User 文件 → User rules
→ 逐目录（文件系统祖先链，由远及近，根目录 / 本身不读）：
     AGENTS.md → CLAUDE.md → .claude/CLAUDE.md → .claude/rules/**/*.md
     → AGENTS.local.md → CLAUDE.local.md
→ 额外目录（permission.readRoots / 程序化入参，同一套顺序）
```

每个候选文件进入同一条管线：路径归一 → 排除模式 → 已处理去重 → 读盘（空文件跳过）→
`@include` 递归（深度 5、循环即停、扩展名白名单、跨工作区需授权）→ 单份截断 → 总预算裁剪 → 渲染。

加载结果除 `docs` 外还给一份**报告**（每层份数、被排除、被省略、不可读、超限），供诊断命令与测试断言。

条件规则（rules 的 frontmatter 声明了路径 glob）不参与启动加载，只在**本会话触碰了匹配路径**时注入；
它们走**动态上下文块**，不进静态 system。

## 领域语言

- **四级**：Managed（机器政策）/ User（用户全局）/ Project（入库的团队规范）/ Local（本机个人规范）。
- **rules 目录**：`<层>/.claude/rules/` 下的 `.md`，递归子目录；无 `paths` 的是无条件规则。
- **条件规则**：`rules` 里带 frontmatter `paths` 的文件，只在触碰路径匹配时才加载。
- **包含（include）**：规范文件里用 `@path` 引入另一份文件，被包含文件作为**子条目**排在包含者之后。
- **排除模式**：设置里的 glob 列表，命中即不加载（只作用于 User / Project / Local）。
- **报告**：与加载结果同一次读取产出的结构化账（份数/排除/省略/不可读/超限），不是第二份真相。

## 对照表（上游实测 vs 大罗现状）

| 维度 | claudecode（`src/utils/claudemd.ts` 等） | 大罗现状 | 本 spec |
|---|---|---|---|
| Managed | 平台目录的 `CLAUDE.md` + `.claude/rules`，恒加载 | 无 | 同一形态，路径换成 daluo 的应用名 |
| User | `~/.claude/CLAUDE.md` + `~/.claude/rules` | 只读 `~/.claude/CLAUDE.md` | 补齐 rules |
| Project | 祖先链逐目录：`CLAUDE.md`、`.claude/CLAUDE.md`、`.claude/rules` | 只读 cwd，且只读一份 | 祖先链 + 三处候选 |
| Local | 每目录 `CLAUDE.local.md` | 只读仓根两份 `.local.md` | 每目录都读 |
| 遍历终点 | 文件系统根，**根目录本身不读**（`while (currentDir !== parse(currentDir).root)`） | 不遍历 | 同上游 |
| `@include` | 四种前缀、叶子文本、扩展名白名单、深度 5、防环、外部需授权 | 无 | 同上游 |
| 排除 | `claudeMdExcludes`，picomatch，只作用 User/Project/Local | 无 | 设置键 + 同一作用域 |
| 额外目录 | `--add-dir`（env 门） | 已有 `permission.readRoots`（用户级只读根） | 复用 readRoots，不新增 CLI 面 |
| 条件规则 | rules 的 frontmatter `paths`，按触碰路径匹配 | 无 | 同上游，触发点用大罗的懒注入集合 |
| 去重 | 路径归一 + 软链接双登记 + 嵌套 worktree 跳过主仓 | 无 | 同上游 |
| 单份上限 | 40000 字符（`getLargeMemoryFiles` 只筛出告警，不截断） | 40000 字符（截断 + 如实说明） | 保留截断 |
| 总预算 | 无（只记总量日志） | 无 | 新增，超限按层次省略并点名 |
| 渲染 | 一段强制措辞 + 每份 `Contents of <path>（描述）:` | 中文强制措辞 + 每份 `### <path>（N 字符）` | 保留现有措辞与块头，顺序说明按实际层生成 |

**上游细节已实读核对**：遍历到 `/` 且不含 `/`；Windows 管理目录是 `C:\Program Files\ClaudeCode`；
`MAX_MEMORY_CHARACTER_COUNT` 只用于筛出「过大文件」告警，不截断内容；排除模式与文件路径两端都按
realpath 展开。**注释与实现漂移一处**：文件头说「被包含文件排在包含者之前」，实现是**包含者先、
被包含者后**（`claudemd.ts:663-682`）。本 spec 按实现。

## 参考实现调研（2026-12-04，逐仓实读）

| 项目 | 排除模式锚点 | 软链接 / 越界处理 |
|---|---|---|
| claudecode | 只对**绝对路径**做 picomatch（`claudeMdExcludes` 的 schema 描述原话）；Managed 永不被排除 | `safeResolvePath` 解析软链接，原路径与真实路径都登记；外部 include 需授权 |
| RuoCun | 工作区根（`classifyPath` 用 abspath + `commonpath`） | **再叠加 realpath 的 commonpath 判定**；另查 NFKC/控制字符伪装 |
| wave-agent | 无对应排除机制（规则文件全量加载） | `MemoryRuleManager` 用 `realpath` + visited 防环 |
| ZCode | 无对应排除机制 | manifest 直接跳过软链接条目（`entry.kind !== "symlink"`） |
| codex | 无对应排除机制（文件树 + grep） | 拒绝软链接的 memory root（`symlink_metadata` 判 `is_symlink`） |

**结论**（本 spec 据此调整）：① 排除模式锚在**工作区根**并同时支持绝对模式，而不是 cwd；
② 判界必须用 realpath（RuoCun 同款），软链接视为不可信（wave/ZCode/codex 同向）；
③ 不采纳 RuoCun 的 NFKC/控制字符伪装检测——本能力读的都是仓库内文本，没有「用户输入路径」这一层。

## 用户故事

- 作为在 monorepo 子包里工作的 agent，我要读到从仓根到当前目录每一层的规范，以便不违反上层与当前层的既有约定。（优先级：P1）
- **为什么是这个优先级**：从子目录启动丢仓根规范是当前**已经在发生**的错误，不是理论缺口；规范读错会静默改错代码。
- 作为受管环境的使用者，我要有一层机器级政策规范，以便组织规则不依赖每个项目自己抄一遍。（优先级：P1）
- **为什么是这个优先级**：Managed 是四级的定义之一，缺它就只能叫三级；且政策层一旦缺席，受管环境无法统一约束。
- 作为维护长规范的开发者，我要能拆分文件、`@include` 复用、按路径退掉某些文件，以便规范可维护而不是越堆越长。（优先级：P2）
- **为什么是这个优先级**：拆分与排除决定规范能不能规模化，但在单仓日常里不如前两条致命。
- 作为使用者，我要知道这次到底注入了哪几份、哪些被排除或省略，以便不误以为模型看全了规范。（优先级：P2）
- **为什么是这个优先级**：静默少读一份规范与读错规范是同一类失败；可观测面是前三条的兜底。

**独立测试**：`packages/core/test/agent/project-docs.test.ts` —— 用注入式文件系统造多层目录，逐条断言顺序、去重、截断、预算与报告；装配面另由 CLI 测试独立证明「真发出去的 system 里有它」。

## 验收场景

- AC-1：假设 Managed 目录里有 `CLAUDE.md` 与 `.claude/rules/a.md`，当加载项目规范，则两份都出现且 `a.md` 排在 `CLAUDE.md` 之后、其余各层之前。
- AC-2：假设 `~/.claude/CLAUDE.md` 与 `~/.claude/rules/r1.md` 都存在，当加载，则两者都出现且排在 Managed 之后、Project 之前。
- AC-3：假设仓根与两层子目录各有 `CLAUDE.md` 且 cwd 在最深一层，当加载，则由远及近三层都出现且顺序为仓根 → 中层 → cwd。
- AC-4：假设文件系统根 `/CLAUDE.md` 存在且 cwd 在其下，当加载，则根目录那份不被读取。
- AC-5：假设同一目录同时有 `AGENTS.md`、`CLAUDE.md`、`.claude/CLAUDE.md`、`.claude/rules/x.md`，当加载，则顺序为 `AGENTS.md` → `CLAUDE.md` → `.claude/CLAUDE.md` → `x.md`。
- AC-6：假设两层目录各有一份 `CLAUDE.local.md`，当加载，则两份都出现，且每份排在同目录团队文件之后、下一层目录之前。
- AC-7：假设规范里写了 `@./a.md`、`@~/b.md`、`@/tmp/c.md`、`@d.md` 四种前缀，当加载，则四个被包含文件都注入且排在包含者之后。
- AC-8：假设 `@x.png` 出现在正文、`@a.md` 出现在代码块里，当加载，则两者都不被当作 include。
- AC-9：假设 a.md 包含 b.md、b.md 又包含 a.md，且另一条链深达 6 层，当加载，则 a 只出现一次、第 6 层不再展开、且不抛错。
- AC-10：假设项目设置里写了「允许外部包含」，而 include 指向工作区外的文件，当加载，则该文件不注入（项目设置不能自授权）；只有用户级或 Managed 级设置授权后才注入。
- AC-11：假设排除模式命中某项目的 `CLAUDE.md` 与某个 include 目标，当加载，则两者都不出现；同一路径换到 Managed 层则仍出现。
- AC-12：假设 `permission.readRoots` 里的目录存在四处候选文件，当加载，则四处按同一顺序出现在结果末尾。
- AC-13：假设同一文件既被目录遍历命中又被另一份 `@include` 命中，且另有经软链接的同一文件，当加载，则它只出现一次，位置取首次命中的位置。
- AC-14：假设在嵌套 worktree 里，主仓根与 worktree 根都有 `CLAUDE.md` 与 `CLAUDE.local.md`，当加载，则主仓那份 `CLAUDE.md` 被跳过、`CLAUDE.local.md` 仍被读取。
- AC-15：假设单份规范 50000 字符，当加载，则内容截到 40000 并在该节标注原文大小与「用读文件工具读全文」的指引。
- AC-16：假设全部规范合计超过总预算，当加载，则按加载顺序从前往后整份省略（Managed 永不省略），并在节末逐份点名省略了谁。
- AC-17：假设 Managed 层自身就超过总预算，当加载，则 Managed 全量注入、其余层全省略，并在节末声明「预算不足」。
- AC-18：假设本机没有任何 Managed / 同级 rules / 祖先链 / include / 本地文件，当渲染，则输出与改动前的 golden 文本逐字一致。
- AC-19：假设条件规则的 frontmatter `paths` 是 `src/**/*.ts`，当本会话触碰 `/repo/src/a.ts`，则该规则出现；触碰 `/repo/docs/a.md` 时同一规则不出现。
- AC-20：假设条件规则已在上一轮注入，当本轮没有再触碰匹配路径，则该规则不再注入一次；当会话历史被压缩到不含那次触碰事件，则同一规则也不再注入。
- AC-21：假设 cwd 是仓根且本会话读了 `apps/web/x.ts`，当构建请求，则该子目录的规范只出现一次（来自懒注入），仓根规范只出现一次（来自常驻）。
- AC-22：假设 `DALUO_PROJECT_DOCS=off`，当加载，则四级全部不注入；当 `DALUO_DOCS_LOCAL=off` 时，只有两份个人文件消失。
- AC-23：假设加载过程中有文件被排除、被省略、读不了、被截断，当运行诊断命令，则输出逐层份数与这四类条目的路径。
- AC-24：假设工作区内的软链接指向工作区外的文件，当加载（`@include` 目标或直接候选文件都算），则未授权时该内容不注入，且路径进报告。
- AC-25：假设 `rules` 文件带 frontmatter `paths`，当启动加载，则它不出现在静态结果里（只由触碰路径时的条件通道注入）。
- AC-26：假设一个规范文件 `@include` 了超过上限的文件数，当加载，则只处理到上限，不再继续展开，剩余候选进报告。
- AC-27：假设从子目录启动且仓根有 `CLAUDE.md`，当排除模式写 `**/CLAUDE.md`，则仓根那份也被排除（锚点是工作区根，不是 cwd）。
- AC-28：假设条件规则放在 `rules` 的子目录里，当本会话触碰匹配路径，则它被注入（条件通道递归子目录）。
- AC-29：假设单份规范超过 4 MB 的字节上限，当加载，则**不读取**该文件、路径进报告（不先整份读入再截断）。
- AC-30：假设有文件因份数或预算未注入，当渲染，则逐份点名；当 Managed 独占预算，则明写「预算不足」。

## Implementation Decisions

### 1. 总顺序与逐目录顺序

总顺序：`Managed 文件 → Managed rules → User 文件 → User rules → 逐目录（远→近）→ 额外目录`。

逐目录顺序：`AGENTS.md → CLAUDE.md → .claude/CLAUDE.md → .claude/rules/**/*.md → AGENTS.local.md → CLAUDE.local.md`。
rules 内部按相对路径字典序。`AGENTS.md` 先于 `CLAUDE.md` 是既有约定（后者为准），上游没有 AGENTS 这张牌。

### 2. Managed 层与信任边界

平台目录：macOS `/Library/Application Support/daluo`、Windows `C:\Program Files\daluo`、
其余 `/etc/daluo`。目录可用环境变量覆盖，但**只服务测试与受管打包**：覆盖值不改变「恒加载、免排除」
的语义，文档明确写出这一点，避免把最高优先指令指向任意目录当成日常用法。

Managed 只受总闸影响，不受三档设置源开关与排除模式影响。

### 3. 遍历范围

文件系统祖先链：从 cwd 逐级上溯到 `/`，**不含 `/` 本身**；反转后得到「远→近」。不按 git 根截断
（上游就是走到文件系统根）。

### 4. `@include` 与外部授权

四种前缀（`@path`、`@./x`、`@~/x`、`@/x`），只在 markdown 叶子文本里生效（代码块与行内代码不算）。
只放行文本扩展名（白名单符号 `TEXT_FILE_EXTENSIONS`）。深度上限 5（当前文件深度 ≥5 即不再展开）。
路径归一后查重，重复即跳过（同时防环）。不存在静默跳过。**包含者先、被包含者后**，被包含者记 parent。

**外部包含的授权域**：工作区根 = cwd 的 git toplevel（非 git 时 = cwd）。目标不在其下即「外部」。
外部包含**只认用户级与 Managed 级设置**（键 `projectDocs.includeExternal`）；项目级设置里的同名键
一律忽略——否则一个恶意仓库可以自己授权，把 `@~/.aws/credentials` 这类文本读进 prompt。

**判界必须用真实路径**：字面路径在界内、`realpath` 在界外（仓库提交一个指向 `/etc/passwd` 的软链接）
同样算外部；直接候选文件与 `rules` 目录也在同一条判界里（它们不是 include，但泄漏面相同）。
Managed/User 两层不受此判界约束——它们的目录本来就在工作区外。

### 5. 排除模式

设置键 `projectDocs.excludes`（`string[]`，picomatch，`dot: true`）。只作用于 User / Project / Local；
Managed 永不排除。模式与文件路径两端都按 realpath 展开。排除发生在**预算裁剪之前**，并且同样作用于
`@include` 的目标与条件规则的候选。

**锚点 = 工作区根**（git toplevel；非 git 时 = cwd），**不是 cwd**。理由来自参考实现实测：
claudecode 的 `claudeMdExcludes` 说明原话是「Patterns are matched against absolute file paths using
picomatch」，示例 `**` 前缀加 `code/CLAUDE.md`——它压根没有 cwd 锚；按 cwd 锚会让「从子目录启动时
祖先链上的仓根规范排除不掉」。两种写法都认：绝对模式对绝对路径匹配；相对模式先对**工作区相对路径**
匹配，再退回绝对路径匹配（保住 `**` 前缀的全局语义）。

### 6. 额外目录

复用既有用户级设置 `permission.readRoots`（`SETTING_PERMISSION_READ_ROOTS`），加程序化入参
`additionalDocDirs`；**不新增 CLI 参数**。加载 `AGENTS.md`、`CLAUDE.md`、`.claude/CLAUDE.md`、
`.claude/rules` 四处，顺序与逐目录一致；不读个人文件（那是本机配置，不属于额外工作区）。

### 7. 设置源与环境开关

三档独立开关：`DALUO_DOCS_USER`、`DALUO_DOCS_PROJECT`、`DALUO_DOCS_LOCAL`，取值 `off/0/false/no` 关闭，
其余视为开启。总闸 `DALUO_PROJECT_DOCS=off` 关掉全部（含 Managed）。所有新环境变量必须登记进
`scripts/config-registry.ts`，并由装配方算好后经 runner 传给子运行（与既有 `projectDocsDisabled` 同款），
不让 core 回读 `process.env`。

### 8. 预算

单份上限 40000 字符（截断 + 如实说明）；总上限 `MAX_PROJECT_DOCS_TOTAL_CHARS`（默认 120000，
环境变量可覆盖）。超出总预算时**按加载顺序从前往后整份省略**——即先省略最不具体的层（User → 由远及近
的 Project → rules → Local），Managed 永不省略。省略项逐份点名（路径 + 原因），不静默丢。
Managed 自身超预算时全量注入、其余全省略，并声明「预算不足」。

**扇出上限**：单次加载最多处理 `MAX_DOCS_PER_LOAD`（默认 200）份文件，包含 `@include` 展开；
计数的是**实际读盘次数**（不是注入份数），检查在读 `readFile` **之前**——否则两千个条件规则文件
会被白读一遍。超出的**真实存在**的候选进报告 `omitted`（不存在的候选不记账）。
**单份字节上限** `MAX_PROJECT_DOC_BYTES`（4 MB）：超过的文件在读取前直接拒掉并进 `unreadable`，
避免一条病态大文件先把整份读进内存再截断。

### 9. 条件规则

rules 文件可用 frontmatter `paths`（glob 数组）声明适用路径；启动只加载无条件组——
带 `paths` 的文件在静态加载时**跳过**（含 frontmatter 原文也不进 system），只走下面的条件通道。条件组在会话内按
触碰路径匹配后注入：`Project` 的 base 是 `.claude` 所在目录，Managed/User 的 base 是 cwd；匹配用
ignore 语义。触发集合 = 本会话成功读取**或写入**过的路径——与 nested-docs 的「只读触发」刻意不同：
规则管的是「该怎么改」，改之前就该知道。

条件规则走**动态上下文块**（不是静态 system）；`rules` 目录递归子目录（含软链接，按真实目标判类型），
与静态加载器共用同一套 realpath 判界（外部 rules 目录整个不读）；同一规则在同一会话内只注入一次（按路径去重）；
会话历史压缩到不再含那次触碰事件后，规则不再注入（已经注入的内容仍在消息里，与 `M-02` 同一条账）。
相对路径与运行中切换工作目录的处理沿用 `M-02` 的既有安全规则。

### 10. 去重与 worktree

路径先归一（realpath + 平台大小写规则）再查重；软链接同时登记原路径与真实路径。嵌套 worktree 里，
worktree 之外、主仓之内的 Project 文件跳过（worktree 已有自己的检出），Local 文件仍读。

### 11. 渲染

保留现有中文强制措辞与每份块头 `### <path>（N 字符）`；层级信息放在**顺序说明**里，按实际存在的层生成。
新增 per-block 层标签会让所有现存会话的静态前缀变一次，因此不加。golden 文本在测试里逐字钉住。

### 12. 与嵌套注入的边界

常驻 = 祖先链（含仓根，到 cwd）；懒注入只处理 cwd 之下子树的团队文件与条件规则。两条路径共用同一份
「已处理路径」口径，同一文件只注入一次。这一条同时修掉「仓根已常驻」的旧假设——仓根现在**真的**常驻了。

### 13. 报告结构与诊断

加载结果除 `docs` 外给 `report`：`{ layers: {managed,user,project,local}[], excluded: string[],
omitted: string[], unreadable: string[], truncated: {path,chars}[], totalChars, overBudget? }`。
`overBudget` = Managed 层自己就超预算、其余层全被省略；渲染层据此明写「预算不足」。诊断面是既有 `daluo doctor`
新增「项目规范」一节，逐层给份数并列出四类条目；报告只读，不进事件日志。

### 14. 文件系统 seam

定义可注入的 `ProjectDocsFs`（`readFile`、`readdir`、`lstat`、`realpath`、`platform`、`root`），
缺省实现用 `node:fs`（与现有 `ReadFile` 同一形态），装配可替换。规则目录递归、软链接、worktree 判定、
根目录排除、Windows 大小写归一全部只经这一个口，测试不碰真盘。

### 15. 子代理

子代理一律注入（既有偏离保留：大罗的子代理会改代码，省这份上下文的收益小于风险）。

## Testing Decisions

- **纯函数层**：`packages/core/test/agent/project-docs.test.ts`（扩展现有）——顺序、遍历边界、
  rules、include、排除、去重、worktree、单份截断、总预算、报告、渲染 golden。
- **条件规则**：`packages/core/test/agent/project-docs-conditional.test.ts`——命中/不命中/去重/压缩后失效。
- **边界**：`packages/core/test/agent/nested-docs.test.ts`（扩展）——祖先链与懒注入不重复。
- **装配**：`packages/cli/test/project-docs-assembly.test.ts`（扩展）——真 CLI 从子目录启动（多层顺序、
  rules 位置、设置里的排除模式真生效）；`packages/cli/test/doctor.test.ts`——诊断一节逐层份数与排除点名。

**闸登记**：已登记进 `check:spec-scenarios`（P3，2026-12-04），23 条 AC 全部在清单文件的测试标题里被
`[AC-n]` 引用。登记放在测试齐全之后是机械必然——闸要求每条 AC 都被引用，提前登记会让 `npm run check` 必红。

## 边界情况

- **文件读不了**（权限、是目录、编码异常）：当没有，不阻断会话；报告里列为不可读。
- **空文件或纯空白**：不注入。
- **软链接成环**：按目录访问记录防环，遇到即跳过。
- **cwd 就是 `/`**：祖先链为空，只剩 Managed/User 与额外目录。
- **Windows 路径大小写**：查重按平台规则归一，避免同一文件被当成两份。
- **运行中切换工作目录**：常驻部分用会话建立时的初始 cwd 计算（静态前缀必须字节稳定）；切换后新增的
  子目录规范仍走懒注入。

## 非目标

- **AutoMem / TeamMem**：上游 `MemoryType` 的另两个值属于 `memdir` 记忆系统（索引 + 主题文件 +
  选择器），与本 spec 的「四层指令文件」是两条线；大罗对应的记忆线是 `memory.jsonl`。
- **差异化覆盖语义**：`G4-32` 已裁定拼接 + 后者为准；本 spec 不引入「重叠部分整段替换」。
- **远程 URL 包含**：上游 `@include` 也只读本地文件；远程包含是另一条能力（`G4-30`）。
- **规范内容的正确性**：本 spec 只管「读哪些、按什么顺序、多大预算」。
