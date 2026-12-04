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
2. **没有 Managed 层**。机器级统一政策（组织/镜像/受管环境）无处安放；用户级与项目级都能被会话
   自己改，政策层不能。
3. **`.claude/rules/*.md`、`@include`、排除模式全都没读**。规范只能堆在单文件里：长规范无法拆分复用，
   想退掉某个文件也没有入口。
4. **没有总预算**。层级一多，静态 system 无界增长，且没有「哪几份被省略」的可观测面。

## 与既有设计的关系

- 只影响**静态 system 的内容**，不碰事件日志、fold、决策点（三原则不动）。
- 保留 `G4-32` 的裁定：多层**一律拼接**，冲突以**靠后者**为准，不引入「重叠部分整段替换」的覆盖语义。
  本 spec 推翻的是决策 6 的「不做」清单（父目录链、rules、`@include`、排除、额外目录）。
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
→ 额外目录（--add-dir，同一套顺序）
```

每个候选文件进入同一条管线：路径归一 → 排除模式 → 已处理去重 → 读盘（空文件跳过）→
`@include` 递归（深度 5、循环即停、扩展名白名单、跨工作区需授权）→ 单份截断 → 总预算裁剪 → 渲染。

条件规则（rules 的 frontmatter 声明了路径 glob）不参与启动加载，只在**本会话触碰了匹配路径**时注入。

## 领域语言

- **四级**：Managed（机器政策）/ User（用户全局）/ Project（入库的团队规范）/ Local（本机个人规范）。
- **rules 目录**：`<层>/.claude/rules/` 下的 `.md`，递归子目录；无 `paths` 的是无条件规则。
- **条件规则**：`rules` 里带 frontmatter `paths` 的文件，只在触碰路径匹配时才加载。
- **包含（include）**：规范文件里用 `@path` 引入另一份文件，被包含文件作为**子条目**排在包含者之后。
- **排除模式**：设置里的 glob 列表，命中即不加载（只作用于 User / Project / Local）。

## 对照表（上游实测 vs 大罗现状）

| 维度 | claudecode（`src/utils/claudemd.ts`） | 大罗现状 | 本 spec |
|---|---|---|---|
| Managed | 平台目录的 `CLAUDE.md` + `.claude/rules`，恒加载 | 无 | 同一形态，路径换成 daluo 的应用名 |
| User | `~/.claude/CLAUDE.md` + `~/.claude/rules` | 只读 `~/.claude/CLAUDE.md` | 补齐 rules |
| Project | 祖先链逐目录：`CLAUDE.md`、`.claude/CLAUDE.md`、`.claude/rules` | 只读 cwd，且只读一份 | 祖先链 + 三处候选 |
| Local | 每目录 `CLAUDE.local.md` | 只读仓根两份 `.local.md` | 每目录都读 |
| 遍历终点 | 文件系统根，**根目录本身不读** | 不遍历 | 同上游 |
| `@include` | 四种前缀、叶子文本、扩展名白名单、深度 5、防环、外部需授权 | 无 | 同上游 |
| 排除 | `claudeMdExcludes`，picomatch，只作用 User/Project/Local | 无 | 设置键 + 同一作用域 |
| 额外目录 | `--add-dir` + env 门 | 无 | CLI 参数 + 程序化入参 |
| 条件规则 | rules 的 frontmatter `paths`，按触碰路径匹配 | 无 | 同上游，触发点用大罗的懒注入集合 |
| 去重 | 路径归一 + 软链接双登记 + 嵌套 worktree 跳过主仓 | 无 | 同上游 |
| 单份上限 | 40000 字符（只告警，不截断） | 40000 字符（截断 + 如实说明） | 保留截断（比上游更安全） |
| 总预算 | 无（只记总量日志） | 无 | 新增，超限按顺序省略并点名 |
| 渲染 | 一段强制措辞 + 每份 `Contents of <path>（描述）:` | 中文强制措辞 + 每份 `### <path>（N 字符）` | 保留现有措辞与块头，顺序说明按实际层生成 |

**实测漂移（照代码，不照注释）**：上游文件头注释说「被包含文件排在包含者之前」，实现是**包含者先、
被包含者后**（`claudemd.ts:663-682`）。本 spec 按实现。

## 用户故事

- 作为在 monorepo 子包里工作的 agent，我要读到从仓根到当前目录每一层的规范，以便不违反上层与当前层的既有约定。（优先级：P1）
- **为什么是这个优先级**：从子目录启动丢仓根规范是当前**已经在发生**的错误，不是理论缺口；规范读错会静默改错代码。
- 作为受管环境的使用者，我要有一层机器级政策规范，以便组织规则不依赖每个项目自己抄一遍。（优先级：P1）
- **为什么是这个优先级**：Managed 是四级的定义之一，缺它就只能叫三级；且政策层一旦缺席，受管环境无法统一约束。
- 作为维护长规范的开发者，我要能拆分文件、`@include` 复用、按路径退掉某些文件，以便规范可维护而不是越堆越长。（优先级：P2）
- **为什么是这个优先级**：拆分与排除决定规范能不能规模化，但在单仓日常里不如前两条致命。
- 作为使用者，我要知道这次到底注入了哪几份、哪些被排除或省略，以便不误以为模型看全了规范。（优先级：P2）
- **为什么是这个优先级**：静默少读一份规范与读错规范是同一类失败；可观测面是前三条的兜底。

**独立测试**：`packages/core/test/agent/project-docs.test.ts` —— 用注入式 read 造多层目录，逐条断言顺序、去重、截断与预算；装配面另由 CLI 测试独立证明「真发出去的 system 里有它」。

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
- AC-10：假设 include 指向工作区之外的文件且未授权，当加载，则该文件不注入；开启外部包含授权后同一引用注入。
- AC-11：假设设置里的排除模式命中某项目的 `CLAUDE.md`，当加载，则它不出现；同一路径换到 Managed 层则仍出现。
- AC-12：假设 `--add-dir` 指向另一个目录且其中三处候选都存在，当加载，则三处按同一顺序出现。
- AC-13：假设同一文件既被目录遍历命中又被另一份 `@include` 命中，当加载，则它只出现一次，位置取首次命中的位置。
- AC-14：假设单份规范 50000 字符，当加载，则内容截到 40000 并在该节标注原文大小与「用读文件工具读全文」的指引。
- AC-15：假设全部规范合计超过总预算，当加载，则按加载顺序从前往后整份省略（Managed 永不省略），并在节末逐份点名省略了谁。
- AC-16：假设本机没有任何 Managed / 同级 rules / 祖先链 / include / 本地文件，当渲染，则输出与改动前逐字一致。
- AC-17：假设条件规则的 frontmatter `paths` 是 `src/**/*.ts`，当本会话触碰 `/repo/src/a.ts`，则该规则出现；触碰 `/repo/docs/a.md` 时同一规则不出现。
- AC-18：假设从 `/repo/apps/web` 启动且祖先链已注入 `web/CLAUDE.md`，当本会话读 `/repo/apps/web/x.ts`，则懒注入不再重复该目录的规范。
- AC-19：假设 `DALUO_PROJECT_DOCS=off`，当加载，则四级全部不注入；当诊断命令输出项目规范一节，则逐层给出实际注入份数与被排除/省略的条目。

## Implementation Decisions

### 1. 总顺序与逐目录顺序

总顺序：`Managed 文件 → Managed rules → User 文件 → User rules → 逐目录（远→近）→ 额外目录`。

逐目录顺序：`AGENTS.md → CLAUDE.md → .claude/CLAUDE.md → .claude/rules/**/*.md → AGENTS.local.md → CLAUDE.local.md`。
rules 内部按相对路径字典序，保证确定性。`AGENTS.md` 在 `CLAUDE.md` 之前是既有约定（后者为准），
上游没有 AGENTS 这张牌，这条差异是刻意的。

### 2. Managed 层

平台目录：macOS `/Library/Application Support/daluo`、Windows `C:\Program Files\daluo`、
其余 `/etc/daluo`。环境变量可覆盖该目录（测试与受管打包用）。Managed **恒加载**，不受三档设置源开关
与排除模式影响，只受总闸影响。

### 3. 遍历范围

文件系统祖先链：从 cwd 逐级上溯到 `/`，**不含 `/` 本身**；反转后得到「远→近」。不按 git 根截断——
上游就是走到文件系统根，按 git 根截断会让 `~/CLAUDE.md` 这类上层规范在不同仓里行为不一致。

### 4. `@include`

四种前缀（`@path`、`@./x`、`@~/x`、`@/x`），只在 markdown 叶子文本里生效（代码块与行内代码不算）。
只放行文本扩展名（白名单符号 `TEXT_FILE_EXTENSIONS`，二进制一律不读）。深度上限 5（当前文件深度 ≥5 即不再展开）。
路径归一后查重，重复即跳过（同时防环）。文件不存在静默跳过。**包含者先、被包含者后**，被包含文件记 parent。
跨工作区引用需要授权：`projectDocs.includeExternal`（User 层恒允许，与上游同款）。

### 5. 排除模式

设置键 `projectDocs.excludes`（`string[]`，picomatch，`dot: true`）。只作用于 User / Project / Local；
Managed 永不排除。模式与文件路径两端都按 realpath 展开，否则 macOS 的 `/tmp → /private/tmp` 会漏匹配。

### 6. 额外目录

CLI 参数 `--add-dir <path>`（可重复），程序化入参 `additionalDocDirs`。加载 `AGENTS.md`、`CLAUDE.md`、
`.claude/CLAUDE.md`、`.claude/rules` 四处，顺序与逐目录一致；不读个人文件（那是本机配置，不属于额外工作区）。

### 7. 设置源与环境开关

三档独立开关：`DALUO_DOCS_USER`、`DALUO_DOCS_PROJECT`、`DALUO_DOCS_LOCAL`，取值 `off/0/false/no` 关闭，
其余值视为开启（与既有开关同口径）。总闸 `DALUO_PROJECT_DOCS=off` 关掉全部（含 Managed）。

### 8. 预算

单份上限 40000 字符（截断 + 如实说明，保留现状）；总上限 `MAX_PROJECT_DOCS_TOTAL_CHARS`（默认 120000，
环境变量可覆盖）。超出总预算时**按加载顺序从前往后整份省略**，Managed 永不省略；省略项逐份点名
（路径 + 原因），不静默丢。

### 9. 条件规则

rules 文件可用 frontmatter `paths`（glob 数组）声明适用路径；有无条件与条件两组，启动只加载无条件组。
条件组在会话内按触碰路径匹配后注入：`Project` 的 base 是 `.claude` 所在目录，Managed/User 的 base 是 cwd；
匹配用 ignore 语义（目录型模式 `src/**` 覆盖其下所有文件）。触发集合 = 本会话成功读取或写入过的文件路径。

### 10. 去重与 worktree

路径先归一（realpath + 平台大小写规则）再查重；软链接同时登记原路径与真实路径。嵌套 worktree 里，
worktree 之外、主仓之内的 Project 文件跳过（worktree 已有自己的检出），Local 文件仍读——
与上游 issue 29599 的处理同口径。

### 11. 渲染

保留现有中文强制措辞与每份块头 `### <path>（N 字符）`；层级信息放在**顺序说明**里，按实际存在的层生成。
新增 per-block 层标签会让所有现存会话的静态前缀变一次，因此不加。

### 12. 与嵌套注入的边界

常驻 = 祖先链（含仓根，到 cwd）；懒注入只处理 cwd 之下子树的团队文件与条件规则。两条路径共用同一份
「已处理路径」口径，同一文件只注入一次。这一条同时修掉「仓根已常驻」的旧假设——仓根现在**真的**常驻了。

### 13. 子代理与可观测

子代理一律注入（既有偏离保留：大罗的子代理会改代码，省这份上下文的收益小于风险）。诊断命令新增
项目规范一节：逐层份数、被排除条目、被省略条目、超限条目、总字符数。

## Testing Decisions

- **纯函数层**：`packages/core/test/agent/project-docs.test.ts`（扩展现有文件）——顺序、遍历边界、
  rules、include 四型/白名单/深度/环/缺失、排除、去重、单份截断、总预算、渲染零回归。
- **条件规则**：`packages/core/test/agent/project-docs-conditional.test.ts`——命中/不命中/相对路径越界。
- **边界**：`packages/core/test/agent/nested-docs.test.ts`（扩展）——祖先链与懒注入不重复。
- **装配**：`packages/cli/test/project-docs-assembly.test.ts`（扩展）——真 CLI 从子目录启动、总闸、
  诊断输出；server 侧用现有 `packages/server/test/` 下的会话装配用例补一条。

**闸登记时机**：本 spec 加入 `check:spec-scenarios` 清单的动作与**首批测试同一次提交**完成。
闸要求每条 AC 在指定测试文件的标题里被 `[AC-n]` 引用，测试未落地时先登记会让 `npm run check` 必红。

## 边界情况

- **文件读不了**（权限、是目录、编码异常）：当没有，不阻断会话；诊断里列为「不可读」。
- **空文件或纯空白**：不注入（注入空节只占 token）。
- **软链接成环**：按目录访问记录防环，遇到即跳过。
- **总预算被命令行调小到低于 Managed 总量**：Managed 仍全部注入，其余全省略，并在节末说明「预算不足」。
- **cwd 就是 `/`**：祖先链为空，只剩 Managed/User 与额外目录。
- **Windows 路径大小写**：查重按平台规则归一，避免同一文件被当成两份。

## 非目标

- **AutoMem / TeamMem**：上游 `MemoryType` 的另两个值属于 `memdir` 记忆系统（索引 + 主题文件 +
  选择器），与本 spec 的「四层指令文件」是两条线；大罗对应的记忆线是 `memory.jsonl`，不在本 spec 内。
- **差异化覆盖语义**：`G4-32` 已裁定拼接 + 后者为准；本 spec 不引入「重叠部分整段替换」。
- **规范内容的正确性**：本 spec 只管「读哪些、按什么顺序、多大预算」；规范写得对不对由评审与项目自己的闸管。
