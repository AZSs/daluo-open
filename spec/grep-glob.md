# grep / glob 工具 v1（A1b 代码定位）

> 状态：**accepted（已实现，typecheck 0 错 + grep/glob 4 用例全绿 + 真实冒烟通过）**。roadmap 阶段 A A1b——让 agent 能**自主探索未知代码库**定位代码（grep 搜内容 / glob 按名找文件）。决策来自 wayfinder ticket 03。
> 实现：**ripgrep 子进程优先**（对齐 sirius-base/dsh 锚点）——快、regex/glob 强；**rg 缺席时内置纯 Node 遍历兜底**（2026-09-20 翻面，见下文「rg 缺席兜底」），工具不再因环境缺 rg 而整条瘫掉。

## Problem Statement

现有 read_file/edit 需知道**具体文件路径**——但 agent 面对未知代码库不知道改哪。需要定位工具：grep（按内容找）让 agent 找到含某函数/模式的代码，glob（按文件模式）找文件清单。锚点：不是简单文件搜——是 agent 在未知结构代码库定位相关代码（多文件、模式匹配、结果可消费）。

## Solution

ripgrep 子进程：
- **grep(pattern, path?, include?)**：内容搜索，`rg --json` 解析 match → `{path, lineNumber, line}[]`（结构化，agent 据此 read_file）。
- **glob(pattern, path?)**：文件名模式搜索，`rg --files -g pattern` → 文件路径列表。
- 显式忽略 node_modules/.git（rg 默认只尊重 .gitignore，裸目录 node_modules 不忽略——实测确认）。

### 决策记录（wayfinder ticket 03）

- **用 ripgrep**（对齐 sirius-base/dsh）：性能 + regex 强。代价：rg 非系统默认（homebrew 装）。
  ~~未装 → error result「需安装 ripgrep」~~ **已翻面（2026-09-20）**：未装 → 内置纯 Node 兜底（见下节）。
- 结果上限（对齐参考）：grep 250 match / glob 100 文件——防大代码库刷屏。
- 参考锚点：sirius-base grep 返回结构化 {path,lineNumber,line}（非纯文本）——agent 能据此 read_file 精确行。

## User Stories

1. 作为 agent，我想 grep(pattern) 搜内容找到含某函数的文件+行号，以便定位要改的代码。
2. 作为 agent，我想 glob('**/*.ts') 找文件清单，以便了解代码库结构。
3. 作为核心，我想搜索忽略 node_modules/.git，以便不搜依赖噪音。
4. 作为 agent，我想搜索结果结构化（path+line），以便直接 read_file 精确行。

## Implementation Decisions

### 1. grep 工具

```ts
// tools/grep.ts
export const grepTool: Tool = {
  name: 'grep',
  parameters: {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: '搜索正则（ripgrep regex 语法）' },
      path: { type: 'string', description: '搜索目录/文件（默认 cwd）' },
      include: { type: 'string', description: '仅搜匹配此 glob 的文件，如 *.ts' },
    },
    required: ['pattern'],
  },
  run: async (input) => { /* rg --json -n pattern path → 解析 match */ }
}
```

- `rg --json -n <pattern> <path>`——**path 缺省 = process.cwd()**（agent 跑在哪搜哪）；policy 限 path 在 cwd（逃逸拒）。装配方如需固定搜索根后续可注入（工具纯函数保持）。
- 解析 JSON：`type:"match"` 行 → `{path: data.path.text, lineNumber: data.line_number, line: data.lines.text.trim()}`。
- 忽略：`--glob '!node_modules/**' --glob '!.git/**'`。
- 上限 250 match（超出截断 + 提示）。
- 结果格式 `{ matches: [{path, lineNumber, line}], total }`（结构化，成功 result）。
- ~~rg 不存在 → error「需安装 ripgrep（brew install ripgrep）」。~~ **已翻面（2026-09-20）**：rg 不存在 → 走内置兜底，不再报错。
- 超时（如 15s）kill。

### 2b. rg 缺席兜底（2026-09-20 翻面）

**起因**（spec/web-ui.md 决策 69 第 6 条）：客户走查实拍——没装 rg 的机器上 agent 一个 glob 就撞
「需安装 ripgrep（brew install ripgrep）」。这话不该出现在产品里：它是把**环境账**甩给客户，
而且 agent 原本能自己把活干完。

**形态**：`hasRg()` 探针为假 ⇒ 两个工具各自走**纯 Node 兜底**（同进程、不 spawn）：
- **遍历**：`readdir(withFileTypes)` 自栈遍历；任意层级的 `node_modules`/`.git` 跳过（与 rg 路径的显式忽略同）；
  **symlink 不跟**（防逃逸出搜索根——路径门管根、遍历管内）；15s  deadline 与 rg 路径同一个预算。
- **glob**：rg 语义子集——模式不含 `/` 时匹配**basename**；含 `/` 时匹配**相对搜索根的完整路径**（`/` 前导锚定剥掉）；
  `**/` = 零或多层目录（`**/*.ts` 能中根的 `a.ts`）、`*` = 段内任意、`?` = 段内单字符、`{a,b}` 多选一、`[...]` 字符类直通；
  exclude 同语义、排除优先。排序 mtime 降序、上限 100——与 rg 路径输出形状逐字一致（相对路径、POSIX 斜杠）。
- **grep**：逐文件 utf8 读入按行匹配；**二进制嗅探**（前 8000 字符含 NUL 跳过）、单文件 >8MB 跳过；
  head_limit/截断提示/total 语义与 rg 路径同；matches 仍过 `sortByMtimeNewest`。
  **正则方言翻面**：兜底用 JS `RegExp`（rg 是 Rust regex）——绝大多数模式兼容；编译失败给明文 error
  （「内置兜底用 JS RegExp 方言」），不装假。
- **已知分叉（如实记账，不藏）**：兜底**不读 .gitignore**（rg 路径由 rg 代为尊重）——`dist/` 这类被忽略目录
  在兜底路径里会出现；`node_modules`/`.git` 两条显式忽略两边一致。symlink 内的文件兜底路径**看不见**。
- **沙箱关系**：rg 路径注入沙箱时包进 OS 只读围栏；兜底是同进程只读遍历，**不 spawn 任何东西**，
  路径门（pathScoped）在决策层已把搜索根闸在允许根内，遍历自身不跟 symlink——读面不比 rg 路径大。
- **测试面**：`setRgProbe` 注入探针（与 sandbox 的 setSandboxProbe 同款），有 rg 的机器也能确定性打兜底路径；
  无 rg 的机器（如开发本机）整组 13 条用例直接走兜底变绿——「rg 缺失」从环境账里划掉。

### 2. glob 工具

```ts
// tools/glob.ts
export const globTool: Tool = {
  name: 'glob',
  parameters: {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: 'glob 模式，如 **/*.ts' },
      path: { type: 'string', description: '搜索根（默认 cwd）' },
      exclude: { type: 'array', items: { type: 'string' }, description: '排除模式（可多项），等价 rg --glob !pattern' },
    },
    required: ['pattern'],
  },
  run: async (input) => { /* rg --files -g pattern path → 文件列表 */ }
}
```

- `rg --files -g <pattern> <path>` + 忽略 node_modules/.git（`--glob '!node_modules/**'`）。
- 上限 100 文件。
- 结果 `{ files: string[] }`（相对 path）。
- `exclude`（2026-09-13 加）：**证据驱动的补参，不是照抄参照**——真实会话日志（`node scripts/tool-usage.ts`）显示模型 4 次绕开 glob、去 bash 手搓 `rg --files --sort=modified --hidden --glob **/* --glob !**/node_modules/**` 并全部失败（改动前的 glob 只收**单个** pattern，排除项无法表达）。实现上照抄 rg 风格：已带 `!` 前缀不重复加，空串忽略（模型可能照抄 rg 写法）；`exclude` 缺省行为不变。**变异验证**：不把 exclude 传给 rg → 2 条用例转红。

### 3. daluoTools 注册 + policy/sandbox

grep/glob 进 daluoTools。policy：搜索范围须在 cwd 内（path 逃逸拒——复用 isWithinCwd）；sandbox：grep/glob 是只读，sandbox 禁写不影响（读允许）。

## Testing Decisions

- **测什么**：grep/glob 真实搜索（临时代码库）+ 忽略行为。
- **好测试的样子**：①grep 找到含 pattern 的文件+行号（结构化）；②grep 无命中 → 空结果；③grep 忽略 node_modules；④glob 找文件匹配；⑤glob 忽略 node_modules/.git；⑥rg 不存在 → error（skipIf 有 rg 的平台跑——本机有）。
- **在哪测**：`packages/core/test/agent/tools/grep-glob.test.ts`（真实临时代码库 + rg）。
- **seam 确认**：测 grepTool/globTool.run；真实 rg 子进程。

## Out of Scope

- 代码理解/LSP（语法感知搜索——C3 roadmap）。
- 复杂 regex 方言完整兼容（rg regex 为锚点，自研转换不做）。
- 异步流式搜索（结果一次回）。

## Further Notes

- **rg 依赖**：首个外部二进制依赖。工具运行依赖已装 rg（本机有 15.1.0）；未装报清晰 error。
- **sandbox 定案**：grep/glob 的 rg 子进程**不额外 sandbox**——rg 只读文件，policy 已限 path 范围；bash sandbox 禁写不影响读。统一 sandbox 隔离留 C4（跨平台沙箱扩展）。
- **结构化结果**：grep 返回 {path,lineNumber,line}——A1c 闭环时 agent 靠它 read_file 精确行 + edit。read-first 门不适用于 grep（只读不写）。
- **实现定案**：①rg 无命中 exit code 1（合法非错误）→ 容忍返回空结果；②忽略用 `!**/node_modules/**` 递归（绝对 path 下 `!node_modules/**` 不生效）；③glob 结果统一转相对 searchPath（rg 绝对 path 时输出绝对）。
- 对齐参考锚点：sirius-base grep 结构化匹配 + glob 结果上限，均采纳。

## 回炉2 演进（accepted，commit 见 TODO）

- **grep**：加 `head_limit` 参数（默认 250，`0`=不截断，模型可控——对齐上游 Grep head_limit）；截断时结果带 `truncated:true` + `notice` 提示收窄。固定加 `--hidden`。结果按**文件 mtime 降序（最新在前）**排序（同文件保行序；stat 失败文件排后）。
- **glob**：结果超 100 → `truncated:true` + `notice` 提示（对齐上游 maxResults 100 截断文案）；按 mtime 排序并取**最新在前**（daluo 取向便于 agent 关注最近改动；上游 Glob 原生 `--sort=modified` 为升序——取向差异记录，非语义复刻）。
- 保持 daluo 结构化返回（matches/files）不搬上游 text 输出——grep→edit 流程依赖结构化。

## 演进：搜索边界参数（2026-10-14，`G2-51`）

> 这一节已迁出（2026-11）：正文见 `grep-glob-history.md`（同名小节）。

## 演进：兜底路径的字符集解码（2026-10-21，`P1-01` 的 grep 那半）

> 这一节已迁出（2026-11）：正文见 `grep-glob-history.md`（同名小节）。

## 补：rg 在场时的零结果补扫（2026-10-21，同一条 `P1-01`）

**为什么还要补**：上一节只修了「rg 缺席」的兜底 —— 而 **rg 在场才是常态**（本仓开发机都装了）。
实测钉死了缺口：

```
$ rg '中文' .                    # GBK 的 HTML，正文是 D6 D0 CE C4
rg exit=1                        # ← 静默 0 条
$ rg --encoding gbk '中文' .
./page.html:1:…<body>中文        # ← 加编码才命中
```

模型拿到的是**干净空结果**，会据此断言「仓库里没有这个词」。这比乱码更坏：乱码至少看得出不对。

**落法**：`rg` 分支零结果时用兜底路径补扫一遍。三条收窄口径都是为了不拖慢常用路径：

| 口径 | 理由 |
|---|---|
| 只在**零结果**时补 | 有命中说明 rg 搜得到，没必要 |
| 只在**模式含非 ASCII** 时补 | GBK 兼容 ASCII ⇒ 纯 ASCII 模式本来就能命中；而「零结果 + 纯 ASCII」是探索期最高频的调用，每次都补会多几百 ms |
| 只扫**非合法 UTF-8** 的文件（`nodeGrep` 的 `onlyNonUtf8`） | UTF-8 文件 rg 已逐字节搜过，重读纯属白读 |

**判据**（`grep-glob.test.ts` 新增 2 条，**不用** `setRgProbe(false)` —— 要的就是 rg 那条路）：
① GBK 的 HTML 里搜 `中文` ⇒ `total=1` 且行内含中文；
② 同时放一个 UTF-8 中文文件与一个 GBK 文件 ⇒ `total=1`（**恰好一条**）且 `notice` 缺席 ——
   补扫若被无条件触发会变 2 条，这条就是那个破绽的分辨力来源。

**变异**：把补扫条件改成 `if (false)` ⇒ ① 红（`total` 0≠1）、② 仍绿 ⇒ 证明 ① 真打的是 rg 路径，
不是被 else 分支的兜底蒙混过去。恢复后绿。

**边界（如实记）**：补扫走的是 `nodeGrep`，**不读 `.gitignore`** ⇒ 命中里可能含 rg 本会忽略的文件。
只在补扫**真有命中**时才通过 `notice` 说明这一点（无命中不加，避免给高频空结果刷噪音）。

## 演进：三种输出模式 + 上下文行 + 跨行匹配（2026-11-26，`U-05`）

**缺口（对标 `claudecode` 的 `Grep` 量出来的）**：此前只会给「命中行」。而日常更常问的是另外三个：

| 问题 | 此前怎么做 | 现在 |
|---|---|---|
| 哪些文件里有 | 只能靠 `head_limit` 截到不刷屏，再自己从 `path` 去重 | `output_mode: 'files_with_matches'` |
| 每个文件几处 | 自己数 `matches` 里同 path 的条数（条数一多就会点错） | `output_mode: 'count'` |
| 命中前后长什么样 | `read_file` 再按行号**猜**（多一次往返，还可能猜偏） | `context` / `context_before` / `context_after` |
| 模式跨行（一个函数签名断成两行） | 搜不到 ⇒ 模型以为仓库里没有 | `multiline: true` |

**参考项目的真实水平**（2026-11-26 读源码核过）：

- `claudecode` 的 `Grep`：`output_mode`（content / files_with_matches / count）+ `-A`/`-B`/`-C`/`context` + `-n` + `type` + `head_limit` + `offset` + `multiline` —— **三种模式都有**；
- `deepseek-harness` 的 `grep`：只有 `pattern` / `path` / `include` —— 比我们**更窄**；
- `codex`：**没有 grep 工具**（它走 `shell` + `apply_patch`）。

⇒ 补完这三样 + `offset` 之后，搜索面的**功能集合**与 `claudecode` 的 `Grep` 相比：

| 参数 | 我们 | CC |
|---|---|---|
| `output_mode`（content / files_with_matches / count） | ✅ | ✅ |
| 上下文 `context` / `context_before` / `context_after` | ✅ | ✅（`-A`/`-B`/`-C`/`context`） |
| `multiline` | ✅ | ✅ |
| `offset`（分页） | ✅ | ✅ |
| `head_limit` | ✅ | ✅ |
| 文件过滤 `include` | ✅ | ✅（叫 `glob`） |
| `respect_git_ignore` / `max_matches_per_file` | ✅ | ❌ |
| `rg` 缺席时的兜底（含**非 UTF-8 补扫**） | ✅ | ❌（只走 rg） |
| `type`（rg 的 `--type`，如 `ts` / `rust`） | ❌ **没做** | ✅ |

**所以准确的说法是「功能面大体对齐、个别项还差，另有两项我们更宽」**，不是「同级」——
第一版我在这里写「与 CC 同级」，第二轮审查当场指出它与本表自相矛盾（`type` 就没做）。

`type` 为什么不现在做：它只对 `rg` 那条路有意义（兜底那条要做「扩展名 ↔ 类型名」映射表，
而那张表必然不全 ⇒ 又变成「有无 rg 给出不同答案」）。触发条件：真的出现「同一个仓里多种语言、
`sinclude` 的 glob 表达不便」的实际需求时，再连同兜底的类型表一起做。

### 决策

1. **缺省仍是 `content`**（零回归）：不传新参数时输出与改动前逐字一致——「加了能力」不能顺手改掉老形状。
2. **非法 `output_mode` fail loud**（不静默退回 `content`）：否则模型以为拿到了那一种，然后按错的形状读结果。
3. **`context` 是「前后同宽」的别名**：单独的 `context_before` / `context_after` **覆盖**它（更具体的赢）。
4. **只在 `content` 下生效的参数，用在别的模式上要出声**（`notice`），不静默忽略——
   模型给了 `count` + `context` 多半是想要「带上下文的计数」，那不存在，它该知道这层。
5. **两条实现路径都要支持**：`rg` 那条（解析 `--json` 的 `begin`/`match`/`context` 事件流）与
   内置兜底那条（按行数组直接切）。只实现一条是最容易漏的形态。

### 判据

`packages/core/test/agent/tools/grep-glob.test.ts` 的 `grep 输出模式与上下文（U-05）`（AC-1..AC-7）
与 `grep 新参数走内置兜底（AC-8）`：缺省零回归、去重文件列表、每文件计数、上下文内容真对、
`context` 别名、文件边界不吃越界上下文、跨行命中、非法值 fail loud、非 content 模式给旁注、
兜底路径同样支持三种模式与上下文。

**变异可红（逐个改坏后还原）**：非法值静默退回 · rg 不传 `-B/-A` · rg 不传 `-U` ·
兜底不传上下文 · 模式旁注清空 · `files_with_matches` 与 `count` 形状互换。

### 第二轮对抗审查（Claude Code 真跑探针）挖出的五个缺陷 + 修法

第一版实现「自己觉得对了」，让 Claude Code 以「敌对用户」身份**真跑探针**后，五条全被推翻：

| # | 缺陷 | 现场 | 修法 |
|---|---|---|---|
| ① | `-` 开头的模式被当 **rg 选项**（选项注入） | `pattern: '--files'` **静默 0**；`--verbose` 直接报 `unrecognized flag` | 模式一律走 `-e <pattern>`（`-e` 之后下一个 argv 必定是模式） |
| ② | `count` / `files_with_matches` 的数字是**截断后**的 | 一个文件真有 300 处，`count` 报 **49**（`head_limit` 把它切了）⇒ 拿它评影响面会被骗 | 两种模式**提前分流**，直接走 rg 的 `-l` / `-c`；`head_limit` 只截「列出几个文件」；`total` / `files` 是全量的，notice 里说清 |
| ③ | **相邻命中**丢 `before` | `hit A` / `mid` / `hit B`，B 的 `before` 是空 | rg 对同一段上下文只发**一次** `context` 事件 ⇒ 改成「按行号把事件攒起来，再给每条命中算窗口」，`mid` 同时进 A 的 `after` 与 B 的 `before` |
| ④ | `multiline` 在**兜底路径**被静默忽略 | rg 缺席时 `alpha\nbeta` 命中 0，且无任何提示 | 兜底用 `s`（dotAll）在**整篇文本**上搜、偏移换回行号；并把「忽略 multiline」那句假旁注删掉（`-l`/`-c` 下 `-U` 同样有效） |
| ⑤ | 兜底路径搜**单个文件**恒 0 命中 | `path=<某个文件>` ⇒ `total: 0`（用户读成「文件里没这个词」） | `nodeGrep` 先 `stat` 搜索根，是文件就直接当叶子，不走 `walkFiles` |

**判据**：`AC-9`..`AC-13`（`-` 开头模式、count 全量数字、files 全量总数、相邻命中 before、
兜底 multiline、聚合模式不误报「忽略」、兜底单文件）。

**变异可红（逐个改坏后还原）**：pattern 不走 `-e` · 聚合模式回到「先收命中再数」·
相邻命中回到指针法 · 兜底忽略 multiline · 兜底不支持单文件根 · multiline 旁注写回「忽略」。

### 第二轮审查（Claude Code 真跑探针）又挖出四条

第一轮修完「相邻命中丢 `before`」之后，**修法换了个形态又错**——第二轮逐条推翻：

| # | 缺陷 | 现场 | 修法 |
|---|---|---|---|
| ① | 上下文窗口按「出现在前/后」取，**不看行号距离** | 三条相邻命中（3/4/5 行）全都拿到第 2 行的 `before`（距离 2 > context=1） | 窗口按 `行号距离 <= context` 过滤；两条路同一语义 |
| ② | 兜底路径把**命中行**当上下文塞进 `before`/`after` | 与 rg 那条路结果不一致（`hit4` 的 `before` 是 `['hit3']`） | 兜底先算全部命中行，切窗口时 `break`（命中行不算上下文） |
| ③ | 兜底 `multiline` 只给了 `s` 标志 | `^beta` 在 rg 命中、兜底恒 0（`^`/`$` 需要 `m`）；`line` 只取首行；`after` 从**首行**之后算（把匹配自己的后半段当上下文）；`max_matches_per_file` 在多行分支被漏掉 | 改成 `ms` 双标志；`line` 取整段 `m[0]`；`after` 从**结束行**之后算；补 `maxPerFile` |
| ④ | 兜底搜单个文件**带 `include`** 仍 0 | 单文件根的相对路径是空串 ⇒ `include: '*.txt'` 把它整条滤掉（同参走 rg 是 2） | 候选表统一成 `{绝对, 相对}` 对：相对名取 `basename`，绝对路径用来读 |

另外补了一个参数与一条口径：
- **`offset`**（分页）：content 跳过前 N 条命中、聚合模式跳过前 N 个文件。
  它和 `head_limit` 的**顺序**是坑（先截再跳 ⇒ 第二页永远空）⇒ 收集上限 = `head_limit + offset`。
- **`max_matches_per_file` 在聚合模式下不生效**（它靠 `rg --max-count` 实现，会把计数截小）⇒ 给 `notice`，不静默。

**判据**：`AC-14`（距离窗口）×`AC-15`（**两条路径逐字段对拍**）×`AC-16`（兜底 multiline 的 `m` 标志与
`after` 起点）×`AC-17`（单文件 + `include`）×`AC-18`（`offset` 翻页、聚合模式的旁注）。

**变异可红（逐个改坏后还原）**：窗口不看距离 · 兜底把命中行当上下文 · 兜底丢 `m` ·
兜底单文件不按 basename 过 include · `offset` 不计入收集上限 · 聚合模式静默吞掉 `max_matches_per_file`。

### 第三轮审查（Claude Code 真跑）又挖出六条 + 两处判据空洞

| # | 缺陷 | 现场 | 修法 |
|---|---|---|---|
| ① | 上下文窗口在**兜底**路径遇命中行就 `break`（窗口被截断） | `context=2` 三连命中时 rg 给 `['l2']`、兜底给 `[]` | 改成 `continue`（命中行只是「不算上下文」，不是「窗口到此为止」） |
| ② | 兜底 `split('\n')` 的**末尾空串**被当一行 | `context_after` 越过末行时吐出 `['b','']` | 去掉末尾那一项 |
| ③ | rg 路径 `after` 用**起始行**算距离 | 跨行匹配 + `context_after` 时 rg 给 `[]`、兜底给 `['gamma']` | 两条路都按「匹配**结束行**」算（吃掉行尾换行时少算一行） |
| ④ | 兜底多行分支**不排除上一段匹配的行** | 前一段的 `B1` 混进第二段的 `before` | 先算本文件全部多行命中行，再统一切窗口 |
| ⑤ | 聚合模式**谎报截断** | `offset=1`、没设 `head_limit` ⇒ `truncated: true` + 「只列出 24/25 个文件」（其实是第二页） | 截断按「跳过之后还剩多少」判；分页不是截断 |
| ⑥ | 聚合模式**丢了非 UTF-8 补扫** | 同一个 GBK 文件：`content` 能搜到、`count` 说 0 | 聚合分支补上同一条纪律（零结果 + 非 ASCII ⇒ 按文件声明补扫） |
| ⑦ | 显式单文件 + `include`：两条路不一致 | 同参 rg 给 3 条、兜底给 0 条 | 统一成「显式文件不套 `include`」（rg 的 `--glob` 本就只作用于目录遍历） |
| ⑧ | 相邻两段 `multiline` 命中：rg 合并成一个事件（`submatches:2`） | `content` 报 1、`count` 报 2（同一查询两个答案） | 按 `submatches` 展开成多条；`line` 的契约统一为「**起始行内容**」（不是整段块、也不是片段） |
| ⑨ | 兜底搜不存在的路径 ⇒ `success` + 0 命中 | 模型读成「仓库里没这个词」 | 与 rg 一样 fail loud（`搜索路径不存在`） |
| ⑩ | CRLF + `$` + `multiline`：JS 的 `m` 把 `\r` 当行终止符、rg 不认 | rg 0 条 / 兜底 1 条 | rg 侧加 `--crlf`（`$` 也在 `\r\n` 之前命中）；兜底不做归一——试过归一，但那条改动**不可观测**（`trim` 早把 `\r` 吃掉）⇒ 删掉，不留死代码 |

**判据空洞（本轮补上）**：聚合模式的 `-e`、兜底聚合的 `head_limit`、兜底 `multiline` 的 dotAll（`s`）
此前**改坏都不红**；现在各有判据（`AC-21`）。
并新增 `AC-19`/`AC-22` 两组**逐字段对拍**（同一夹具跑 rg 与兜底，`output` 必须全等）——
单条判据只钉一个点，对拍能钉住「有无 rg 给不同答案」这一整类形态。

**变异可红（逐个改坏后还原）**：兜底遇命中行 `break` · 末尾空串不 pop · `after` 用起始行 ·
多行命中行只算当前段 · 聚合 offset 谎报截断 · 聚合不补扫非 UTF-8 · 显式文件套 include ·
不展开 submatches · `line` 用整段 · 兜底搜索根不存在返回空 · rg 不开 `--crlf` ·
聚合模式不走 `-e` · 兜底聚合按 head_limit 收 · 兜底丢 `s`。

## 演进：`glob` 对抗性测试（2026-11-27，`U-14`）

`grep` 测过三轮，但 `glob` 的**匹配语义与输出面**是独立的（7 次真调用）。这一轮挖出 2 条，
都属于「模型会据此得出错误结论」那一类：

**① 错误消息是裸的 rg 命令行（含它没写过的默认排除）。**
第一版让 `execFile` 的原始 error 上抛 ⇒ 模型看到
`Command failed: rg --files --sort=modified --hidden --glob [ --glob !**/node_modules/** …`
—— 里面既有**工具自己加的**默认排除（模型从没写过），也看不出是「pattern 非法」「路径不存在」
还是「没权限」。这与 `bash` 的 `exit code: ENOENT` 同一类：**消息让人误判，比报错本身更坏**。
**修法**：`分类搜索失败()` 按 `stderr` 文本与 errno 分成四类，各给出路
（模式写错并给可抄的例子 / 路径不存在并点出那个路径 / 没权限并给替代 / 超时并建议缩小范围）。

**② 默认排除把结果清空时一声不响。**
`node_modules` / `.git` 是**工具自己**加的排除（`runRg` 的 `ignore`）。模型问「这个目录里有什么」
拿到空数组 ⇒ 读成「那里没有文件」，而文件都在。
**修法**：空结果时若 pattern **自己点名了**被排除目录，再跑一次（`不排除默认`）数出被挡了多少，
用 `notice` 说破。两个约束是实测出来的：
- **只用一个 include glob**：rg 的多个 `--glob` 是**或**关系，把它和目录 glob 一起给会变成
  「那个目录里所有文件都算命中」（第一版就这么假阳性过）；
- **`**/` 前缀必须有**：绝对搜索根下 `node_modules/**` 不匹配（与 `runRg` 里 `ignore` 同一条理由）。

**判据**：`grep-glob.test.ts` 新增 `[AC-31]` 5 条（路径不存在 / 非法模式 / 点名排除目录要说破 /
真无匹配**不许**假阳性 / 有命中零噪音）。**变异 4 处实跑变红**。

**顺带一条工程教训**：这轮我**两次**踩同一个坑 —— 在 `/** … */` 注释里写 `**/` 会**提前闭合注释**
（`**/` 含 `*/`），编译直接报一行莫名其妙的错。仓里 `check:templates` 抓的是模板字面量里的反引号，
注释里这个序列没有闸盯着；写 glob 例子时改成行注释或绕开该序列。

**未修（如实记）**：符号链接**不可见**（rg 缺省不跟随；而 `edit` 会 `realpath` 跟随 ——
两边口径不一致，模型能改的文件在 `glob` 里找不到）。
