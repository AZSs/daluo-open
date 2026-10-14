# 代码结构图 CodeGraph — 派生索引 + `repo_graph` 查询工具

> 状态：**accepted（契约先行；实现按本文件落地）**。本文件是「代码结构图」的**唯一裁定处**：
> 索引 schema、失效口径、工具面、以及与「按模块产出」的接法，其他 spec/TODO 引用此处，不各自表述。
> 边界遵循 `spec/derived-index.md`：**允许派生索引，但不得成为真相**。

## Problem Statement

**实测缺口（2026-09-15，本站自审跑两次真跑）**：

1. **故障那次**（旧压缩预算）：`read_file` **158 次只涉 15 个文件（91% 重复读）**，200 轮跑满预算而**写文件 0 次**。
2. **修好那次**：压缩 0 次、能写完，但 **169 轮里大头仍是 `grep/sed` 一条条拼 `file:line`**——
   因为「读整个仓库 → 写一篇长文档」这条路只能靠**逐文件读 + 文本搜**重建结构关系。

两件事都指向同一个缺失：**没有「模块 → 导出符号 → 依赖谁」这种可查的结构**。于是 agent 只能用文搜罗结构，
代价同时体现在 token（工作集爆炸）与正确性（引用靠拼、易错——而闸验的正是引用真实性）。

站点章节页**本来就按模块分**（`docs/chapters/01-event-log-fold` … `05-collaboration-ext`），
所以「按模块产出」只差一件东西：**把模块边界与符号位置变成查表**。

## 上游实证（六家实读，逐条给出处；拿来主义但先验证）

| 项目 | 有代码图工具？ | 形态与关键出处（逐字引文另见下） |
|---|---|---|
| **Tianshu-harness** | **有——唯一仓内自研且完整** | `repo_graph` 三模式 `graph/impact/flow`（`src/tools/repo-graph.ts:14-42`）；web-tree-sitter → SQLite `.rivet/meridian.db`（`src/repo/meridian-db.ts:189`）；**按 content hash 增量失效**（`src/repo/meridian-parser.ts:84`、`src/repo/meridian-indexer.ts:180-185`）；配套 `repo_map`（纯目录树；`src/tools/repo-map.ts:144` 自述「看文件树用 repo_map；看结构关系（imports/calls、爆炸半径）用 repo_graph」） |
| sirius | 仓内**无**，靠仓外 Codemap MCP | `AGENTS.md:186-202` 工具面 `find_symbol/get_symbol_detail/get_call_chain/get_dependencies/get_type_hierarchy/get_graph_stats/query_cypher`；配置 `.codemaker/mcps.json:3-8`（**被 gitignore**，二进制在仓外）；`.codemaker/codemap/meta.json:12` 有 `merkle_root`（增量）。`AGENTS.md:188` 甚至强制「always use codemap … instead of Grep/Read」 |
| claudecode | 仅 `LSPTool` | `src/tools/LSPTool/LSPTool.ts:127`（9 操作，含 `incomingCalls/outgoingCalls`）；**位置驱动**——`workspaceSymbol` 的 query 写死空串（同文件 `:475`）；索引全委托插件提供的 LSP server（`src/services/lsp/config.ts:11`）；默认关（`src/tools.ts:224`）+ `shouldDefer` |
| opencode | 仅 `LspTool` | `packages/opencode/src/tool/lsp.ts:11-37`（9 操作，`workspaceSymbol` **有** query 参数）；无自建索引（`src/lsp/lsp.ts` 只有进程池） |
| sirius-base | 仅 4 操作 LSP + 文件级 embedding 检索 | `packages/sdk/src/lsp/tool.ts:35`（4 操作）；`src/tool/codesearch.ts:19`「embedding + cosine」、chunk = 整文件截断 2000 字符、无落盘无增量 |
| **codex / dsh** | **完全没有** | codex 全仓 0 命中（只有 shell 跑 rg + 路径模糊搜索）；dsh 只有按光标位置的 `lsp`（`packages/lsp/tool-lsp/src/index.ts:110-118`）+ **会话** FTS5 索引（`packages/session-query/session-query-sqlite/src/schema.ts:1`）——索的不是代码 |

**两个「像功能但不是」的陷阱（记档，防误判）**：claudecode 与 opencode 工作区里都有 `.codegraph/codegraph.db`
（opencode 那个 160MB），但**源码零处引用** ⇒ 是外部 CodeGraph 工具落的数据，不是这两家的能力
（真正的实现在仓外：`~/.local/codemap/codemap`、`~/.codemaker/pi-agent/extensions/codemap-mcp.ts`）。

**拿来 / 不拿**：
- **拿**：三模式语义（`graph`/`impact`/`flow`）；确定性 + **可丢弃** + **content-hash 增量**（与 `spec/derived-index.md` 完全一致）；
  `repo_map`（目录树）与结构图**分工**；**置信度诚实标注**（Tianshu 给 calls 边标 `inferred`/`ambiguous`——它无类型解析，只能同名匹配）。
- **不拿**：① tree-sitter/wasm——本仓是**单语言 TS**，且**仓里已在用真编译器 API**（`scripts/api-surface.ts:24,46,61,68`
  `ts.createProgram` + `checker.getExportsOfModule`），比 tree-sitter 准（跟 tsconfig paths/跨包别名）且**不引新依赖**；
  ② LSP 路线——位置驱动、要配 server，而我们要「按模块/符号直接取」。

## 决策

### 1. 分层：**索引器（dev/可选）与查询工具（core）分离**（对齐 Tianshu 的 indexer/tool 分层）

**为什么必须分离**：抽符号要 `typescript`，而它在根 `package.json` 里是 **devDependency**
（`dependencies` 为**空**——本仓刻意零运行时依赖）；若把索引器塞进 `packages/core`，等于给发布物加几十 MB 依赖。

- **索引器**：`scripts/code-graph.ts`（CLI：`node scripts/code-graph.ts [--root=.] [--out=<路径>]`），
  用 `typescript` 编译器 API 抽「导出符号 + import 边」，写 `.daluo/index/code-graph.json`。
  在 `typescript` 不可用时**明确报错**（不静默降级，不做「正则假装 AST」）。
- **查询工具**：`repo_graph`（`packages/core/src/agent/tools/repo-graph.ts`，运行时**零新依赖**）——
  只读索引。索引缺失/陈旧 → 返回**可行动的错误**（含重建命令），而不是空结果。
- **陈旧判定**：索引里记每个文件的 `hash`（内容 sha256 前 16 位）与 `lines`；工具只做**记录比对**，不做解析。

### 2. 索引 schema（JSON，**可丢弃**）

**`version` 兼作「解析器输出语义版本」——语义一变必须 bump**（v2：`symbol.kind` 增加 `reexport`）。
为什么：增量按 content-hash 复用条目；若解析器改了输出语义而**文件没变 ⇒ 不会重解析 ⇒ 旧语义条目被复用**，
索引**静默陈旧**（验收实测踩到：reexport 改动后索引仍报旧 kind，`flow` 把再导出点当定义）。
复用前提因此是「版本一致 **且** 指纹一致」。

```
{ version: 2, root: <绝对路径>, parser: 'tsc', generatedAt: <ISO>,
  files: { "<repo 相对路径>": { hash, lines,
    symbols: [{ name, kind, line }],  // kind: function|class|interface|type|const|enum|other|**reexport**
    imports: [{ spec, resolved?, kind, confidence }]  // kind: static|dynamic|require; confidence: resolved|ambiguous
  } } }
```

- 只收**导出**符号（agent 要「模块对外是什么」）；内部符号不进索引（体积与噪声）。
- **再导出的两种形式都标 `reexport`**：`export { x } from './y'`（一步式）与 `import { x } from './y'` +
  `export { x }`（**两步式**，无 moduleSpecifier 的 export 声明——其本地名在本文件有对应 import 即判再导出）。
  漏掉两步式会把 barrel 的再导出点当定义点，正是该 kind 要修的问题。
- `resolved` 仅当能解析到仓内文件；外部包/无法解析 ⇒ 无 `resolved` 且 `confidence:'ambiguous'`。
  说明符解析对 `.js` 结尾加试 `.ts` 候选（NodeNext 编译风格 `import './y.js'` 指向产物路径，真源是
  `y.ts` / `y/index.ts`）——不加则这类说明符永远解析不到。
- **增量**：`hash` 未变的文件**直接复用**上一版条目（不重新解析）；整索引可删可重建，重建结果**逐字节等价**（除 `generatedAt`）。
  复用必须**浅拷贝元素**（symbols/imports 逐项拷）：自洽性降级会原地 mutate import 对象，共享引用会把
  调用方持有的 prev 一并污染。旧索引**损坏**（`JSON.parse` 失败）**视同无索引**：全量重建——
  读侧的「损坏」报错恰恰引导用户重跑索引器，重跑本身必须能自愈。
- **读侧同校验版本**：`repo_graph` 载入索引后校验 `version === CURRENT_INDEX_VERSION`，不匹配 →
  可行动的错误（提示重跑 `node scripts/code-graph.ts` 重建）。只靠写侧 bump 防线会被读侧架空——
  盘上留着旧版本索引时必须拒绝消费，而不是静默按旧语义解释。

### 3. 工具面：`repo_graph`（四查询，按真用点取，不做全集）

| query | 入参 | 出参 | 用点 |
|---|---|---|---|
| `stats` | — | 文件数 / 符号数 / 边数 / 按包分布 | 规划「按模块分片」 |
| `module` | `path` | 该模块的导出符号（`file:line`）+ 内部依赖 + 行数 | 写章节页时取「这模块对外是什么」 |
| `who-imports` | `path` | 直接依赖它的仓内文件（影响面） | 评估改动影响 / 引「谁在用它」 |
| `flow` | `symbol` | 从符号出发沿 import 边可达的模块与符号（双向、有界） | 追一条链路（如 `foldSession → ?`） |

- **只读工具**（`readOnly: true`，无 `pathScoped`/`fileAccess`）——它不碰文件系统以外的东西，也不改索引；
  声明 `capability: 'code-graph'`，用于按在场条件注入指引（见下文决策 5）。
- 输出**紧凑文本**（喂 LLM 用），每条引用都给 `文件:行号`，**闸可验**。

### 4. 与「按模块产出」的接法（站点场景）

章节页已按模块分好 ⇒ **每章 = 该模块的 `repo_graph { module }` 切片 + 只读该模块源码**：
工作集小、可并行（`workflow` 是 DAG、`subagent` 已有）、**引用从「grep 拼」变成「查表」**。
总览页退化为**地图**（用 `stats` + 各模块一行），不再需要读全仓。

### 5. 指引层：让 agent **知道**有这工具，并在大项目里**先建图再查**（2026-09-15 用户裁定）

**为什么工具在场还不够**：本仓在 plan 模式上已经证过一次——纯提示词三轮零效果、机制才见效；
反过来同样成立：**新工具若没人告诉它「什么时候用、先做什么」，模型仍会退回 grep / 逐文件读**。
（对照：本轮自审任务里它确实调了 5 次 `repo_graph`——但**那不是本节的证据**：事后按 commit 重建 bundle 量过，
那次真跑用的产物是 **690926 字节 = `82cdc53` 那版源码**，其中 `CODE_GRAPH_PROMPT` **不存在**
（同一构建流程下：`82cdc53`=690926 / 带图指引=694034 / 再加多工件指引=694989）。所以「用图」来自**任务书**要求，
**指引层本身在真跑里尚未被检验过**——它的首次真跑验收是编排任务书那次 fan-out（见 §Testing）。）

三处一起写清（`CODE_GRAPH_PROMPT`，**按 `capability: 'code-graph'` 在场才注入**，不在场不提免误导）：

1. **大项目先建图、再动手**：仓库大，或任务涉及跨模块结构（「这模块对外是什么」「改这里波及谁」
   「这条链路怎么走」）时，**优先**用 `${BASH}` 跑一次 `node scripts/code-graph.ts` 建索引
   （增量、可丢弃、不进仓库），随后用 `${REPO_GRAPH}` 取结构——**明确禁止**「一上来就逐文件读 / 用 grep 拼结构」
   （那正是把工作集撑爆、把引用拼错的来源）。
2. **四个查询各用在什么问题上**：`module`（导出符号 + `文件:行号` + 依赖）/ `who-imports`（影响面）/
   `flow`（沿 import 边追踪，有界）/ `stats`（规模与按包分布，用于**按模块分片**）。
3. **诚实边界写进提示**：它**给位置、不给正文**（`文件:行号` 可直接引用，但代码正文仍要读原文核对，
   不许凭符号名想象）；只索引导出符号；`export {x} from` 记 `reexport`（不是定义处）；解析不到的 import 标 `ambiguous`；
   索引缺失/损坏时按工具的报错重建（工具的错误文案是可行动的）。

另在**工具选择偏好**（`renderToolPreference`）加一行：搞清结构用 `${REPO_GRAPH}`，不要用 `${GREP}` 拼。

**Testing 判据**：工具在场 → 指引与偏好行都出现；不在场 → 都不出现（不误导）；
**装配级**断言「注册了 `repo_graph` 的 run，**首个请求体**的 system 里就带这条指引」——防「工具加了但指引没接线」。
**真跑判据**（指引层唯一算数的那种，单测只能证接线）：快照里**索引缺席**时，它是否**自己**跑一次
`node scripts/code-graph.ts` 再查（而不是退回逐文件读 / 报错就算）。此判据**尚未取到**——
第 1 章那次真跑的索引是外层预先建好的、且产物不含指引（见上节实测），故不构成证据。

### 6. 红线合规

派生索引**不当真相**、**不进事件日志**、**不进常驻上下文**（按需查询）——三处对齐 `spec/derived-index.md`
与 CLAUDE.md 三原则①。索引文件落在 `.daluo/index/`（与派生索引既有落点一致）。

## Testing 判据

1. **确定性**：同一输入（同 root/同文件内容）→ 索引除 `generatedAt` 外**深比较相等**。
2. **增量**：`prev` 中 `hash` 未变的文件**不被重新解析**（注入假 parser 计数即可判定）；变了的才解析。
3. **四查询**：`stats`/`module`/`who-imports`/`flow` 各有用例；`flow` 有界（防环）。
4. **诚实标注**：无法解析的 import ⇒ `confidence:'ambiguous'`，不许假装 resolved。
5. **工具契约**：`readOnly: true`；索引缺失/陈旧 → `kind:'error'` 且文案含重建命令（不是空结果）。
6. **真跑验收**：在**本仓自身**上建索引 → `repo_graph { module: 'packages/core/src/session/fold.ts' }`
   给出的导出符号与 `file:line` **逐条回源码核对为真**；并用它产出一章（对照：此前靠 grep 拼）。

## Out of Scope

- **调用图精确解析**（需要类型推断/跨文件语义分析）：v1 只做 **import 边**；同文件内的符号引用可选记，跨文件调用标 `ambiguous`。
- **多语言**：只做 TS（本仓单语言）；tree-sitter 方案明确不引（见「不拿」）。
- **常驻注入上下文**（Tianshu 的 `codebase-index` 那种）：本仓已有动态 context 块机制，是否要注入留作独立决策。
- **产品 CLI `daluo index`（把索引器随发布物交付）**：v1 索引器在仓内 `scripts/`（需根 `typescript` devDep）——
  发布物形态另议（要么让 `typescript` 成为可选 peer，要么随包分发预建索引）。**这是缺口，不是遗漏**（记档）。
- **符号级语义检索/embedding**（sirius `codesearch` / Tianshu `semantic_search`）：与结构图正交，另议。

## 演进

- 2026-10-14（**扫描根的假绿修复**）：`collectFiles` 原先写死 `ROOTS = ['packages', 'scripts']`（理由：
  对齐站点闸的引用宇宙）。对着**别人的仓**这就不再是「收窄」而是「静默漏根」——给 ZCode（内核在
  `apps/zcode-cli/packages/*`）建图时**漏掉 `apps/` 下约 2670 个 .ts**，于是「图里搜不到 ⇒ 上游没有」这类
  证据**假绿**（本仓最忌讳的一类错）。修法：**缺省扫整个 `--root`**（跳过 `node_modules`/`dist`/`.daluo`/
  点目录/`.d.ts` 不变），要限定引用宇宙时用新参数 `--roots=packages,scripts` **显式**收窄；`collectFiles`
  与 `buildIndexFromFs` 都接了可选的 `roots`。判据：新增 2 条（`apps/`+`web/` 必须被收到 = **先红**；
  显式 `roots` 只扫子树）。实测：ZCode **4804 → 7480 文件**（+2676）、本仓 **669 → 676**（+7 个根级
  `vitest*.config.ts` / `fixtures/plugins/*.ts`，此前被漏）。
- 2026-10-14（**`.tsx` 也算实现**）：同一次审计发现的第二处漏面 —— `collectFiles` 只收 `.ts` ⇒ 对
  **opencode** 整块漏掉 **561 个 `.tsx`**（含 `packages/tui/src` 27k 行）；`resolveSpec` 的候选表也只有
  `.ts`（`./w.js` 这种 NodeNext 说明符永远命不中 `.tsx` 真源）。修法：收集面收 `.ts` **与** `.tsx`
  （`.d.ts` 仍排除），解析面候选补 `x.tsx` / `x/index.tsx`（原始与 `.js` 去尾两条路都补）。判据 +3
  （收集面 **先红** + 两条解析）。实测 opencode **2344 → 2905 文件**（**+561**，与 tsx 数一致）。
- 2026-09-15：本文件建立（六家调研 + 站内两次真跑的缺口证据 + 分层与 schema 决策）。
- 2026-09-15（**索引器落地**）：`scripts/code-graph.ts` 用 TS 编译器 API 抽导出符号 + 四种 import 边
  （static / 动态 `import()` / `require()` / `import type`），按源码位置排序（索引 diff 稳定），落盘在
  `buildIndexFromFs` 内（**首版把写盘留在 `main()`，导致任何直接调用路径第二遍读不到 prev、增量形同虚设——
  被测试抓到后改**）。本仓实测：**302 文件 / 1165 导出符号 / 1761 条 import 边（1131 条解析到仓内）**；
  首遍 302ms、**第二遍 0 解析 / 302 复用 30ms**（content-hash 增量生效）。索引落 `.daluo/index/`（**派生、不提交**）。
- 2026-09-15（**验收真跑，抓到三处缺陷**）：在本仓自身建索引（304 文件 / 1169 导出符号 / 1774 条边，
  1138 条解析到仓内；首遍 327ms → 复跑 0 解析 / 304 复用 33ms）并跑四查询 + 逐条核对行号（`module` 的
  9 个导出符号 **9/9 属实**）。三处缺陷：
  1. **`who-imports` 重复计数**：同一文件多条语句指向同一模块（`export {X} from` + `export type {Y} from`）
     被算成多个依赖方 ⇒ 影响面虚报（实测 16 → 去重后 13）。修：按 (path, spec) 去重。
  2. **把「再导出」当「定义」**：`export { foldSession } from './fold.ts'` 被记为符号且 `flow` 视其为 def
     ⇒ 链路起点指向 `index.ts`（错的）。修：kind 增 `reexport`，`flow` **只从真定义出发**。
  3. **增量跨语义变更静默陈旧**（最隐蔽）：修了 ②之后重跑，`flow` **仍然**报旧 kind——因为只有 4 个文件被
     重解析、其余 300 个按 hash 复用了**旧语义**的条目。修：`version` 兼作解析语义版本并纳入复用前提（bump 到 v2）。
  成本对比（同一模块）：`fold.ts` 353 行 → `module` 查询返回 11 行（≈179 tokens）。
- 2026-09-15（**查询工具落地**）：`repo_graph`（`agent/tools/repo-graph.ts`）——**只读**（`readOnly: true`）、
  **运行时零依赖**（只读索引，不做解析），装配处**始终注册**（`assembly.ts`）。四查询均给紧凑文本、
  引用带 `文件:行号`（闸可验）。**错误必须可行动**：索引缺失 → 报「先在仓库根运行 `node scripts/code-graph.ts`」；
  索引损坏 → 报「重跑重建」；路径不在索引 → 提示「核对为仓库相对路径」——**都不许静默当空**。
  测试 +12（含「缺失/损坏/未知 query/叶节点/符号不存在」等分支）；四处变异中**一处暴露了弱断言**：
  「索引缺失」用例首版只断言文案含 `code-graph.ts`，而「损坏」分支也有它 ⇒ 假装有索引的变异照样绿，
  已改为断言**只在缺失分支出现**的措辞（`不存在` + `先在仓库根运行`）。
- 2026-09-15（**读写两侧加固**）：① 旧索引损坏（`JSON.parse` 失败）视同无索引、全量重建（读侧报错正是
  引导重跑索引器，重跑必须自愈）；② `repo_graph` 读侧校验 `version`（写侧 bump 的防线不再被读侧架空，
  过期 → 可行动错误而非静默消费）；③ 两步式再导出（`import {x}` + `export {x}`）同样标 `reexport`
  （barrel 场景 flow 不再把再导出点当定义点）；④ 增量复用改为浅拷贝元素（自洽性降级的原地 mutate
  会污染调用方持有的 prev）；⑤ 说明符解析 `.js` → `.ts` 候选（NodeNext）；⑥ stats 基准行的 `commit=`
  标签更正为 `生成时间=`——那是 ISO 时间戳，不是 commit。
- 2026-10-14（**陈旧检测**，`G2-66`）：索引是**快照**（`generatedAt` 那一刻），文件在它之后被改/被删，
  答案就是**旧的**——而旧结构最坏的形态是**静默**：模型照着它动手。加一条**按答案点到的文件**做的比对：
  每条查询把自己点到的路径交给 `陈旧提醒()`，逐个 `readFileSync` + `fileHash` 与索引里的 `hash` 比对
  （**同一口径**：索引里存的就是内容 hash，增量失效用的也是它），不符或读不到就在答案**顶上**加一句
  「⚠️ 代码图已过期：…个文件与索引对不上（改过/已删）——先 `node scripts/code-graph.ts` 重建」。
  **为什么不比全量**：整仓 300+ 文件的读 + 哈希，为一次查询付这个代价不值；而答案错不错只取决于它点到的
  那几个文件。**为什么在顶上**：模型先看到的应该是「这条别照做」。**`stats` 不做**：它不点文件，只报规模与
  `生成时间`（让人自己判断）。**残余（如实记）**：**新增文件**不在这次检查里（索引是快照，新文件压根不在
  条目里）——要看见新增得重建；同一条查询的不同调用各比一次（没做缓存：代价是几个小文件的读 + 哈希）。
- 2026-10-14（**索引盲区进输出**，`G1-44`）：索引里每条 import 边都带 `confidence`
  （`resolved` / `ambiguous`），但它**零消费方** —— 于是「解析不到仓内文件」（外部包、路径解析失败）
  从不进输出，而 `deps` 列表与 `who-imports` 的「叶节点」结论会被读成「它就是没有依赖」。
  **派生索引是快照，有盲区不丢人；静默的盲区才丢人。** 落法（最小、且有真消费方）：
  `queryStats` 报 `unresolved`（按 `confidence` 算，**不再**在渲染侧另 filter 一遍 `resolved !== undefined`
  —— 同一口径一处算），`stats` 输出在非零时补一句「**未解析 N 条**（外部包或解析不到的相对路径 ⇒ 索引
  **盲区**：查不到不等于没有依赖）」；`queryModule` 多返回 `unresolved: string[]`（说明符原文、去重保序），
  `module` 输出在非零时多一行「未解析（索引外，N）：…」。**零条不印那一句**（不刷屏是既有纪律）。
  判据 **+5**：`code-graph.test.ts`（`stats.unresolved` 计数、`module.unresolved` 明细去重 —— 另铺一个
  「一条内部依赖 + 三条解析不到（含重复说明符）」的索引）+ 新 `repo-graph-output.test.ts` **4 条**
  （真跑工具看模型拿到的那几行：`stats` 报数并写明「不等于」、无盲区不刷屏、`module` 列出三条原文、
  无盲区不出现那一行）。**变异 3/3 真红**：计数不按 `confidence` 算 / `stats` 不报盲区 / `module` 不列明细。
  **仍未做（如实记）**：符号级 `flow`（calls 边 + 桥上限）与「按需要重排」的排序乘子仍不做 ——
  触发条件见 `TODO.md` 的 `G1-44` 注（先把 `confidence` 的消费方补上，再谈排序乘子）。
