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

**缺口**：上游那条要三个边界参数（`respect_git_ignore` / `max_matches_per_file` / `total_max_matches`），
本仓此前**阈值全写死在实现里** ⇒ 模型想「连被 gitignore 的一起搜」或「每个文件只给我一条」都做不到
（`head_limit` 是唯一已经暴露的那个）。

**落法**（三个参数各自映射到 rg 的原生开关，**缺省零回归**）：

| 参数 | 映射 | 缺省 |
|---|---|---|
| `total_max_matches` | 本仓叫 **`head_limit`**（既有，模型可控，0 = 不截断） | 250 |
| `respect_git_ignore` | `true` ⇒ rg 默认；`false` ⇒ 加 `--no-ignore` | `true` |
| `max_matches_per_file` | `--max-count N`（rg 的**每文件**上限） | 不限 |

**兜底路径（rg 缺席）也认这些参数**：`max_matches_per_file` 在 `nodeGrep` 的逐行循环里数（判据用
`setRgProbe(() => false)` 确定性打那条路）。**如实记一条边界**：`respect_git_ignore` 在兜底路径上**做不到** ——
纯 Node 遍历**没有 gitignore 引擎**（它本来就只跳过 `node_modules`/`.git`），所以兜底结果可能比 rg 多；
这条写在这里，不让它成为「以为配了就准」的错觉。

**判据**（`core/test/agent/tools/grep-glob.test.ts` 4 条新增）：`respect_git_ignore:false` ⇒ 连被忽略的也搜到
（**rg 只在 git 仓里套用 `.gitignore`** —— 实测；所以判据先 `git init`，git 不可用时退化成只验「显式关掉搜得到」
那一半）／缺省 ⇒ git 仓里那文件看不见／`max_matches_per_file:1` ⇒ 同一文件只出一条／**兜底路径同样认它**。
既有 `head_limit` 三条判据继续绿。**变异 4/4 真红**（忽略 `respect_git_ignore` / 永远 `--no-ignore` /
忽略 `max_matches_per_file` / 兜底不认每文件上限）。

**另一条相关裁定（`G2-31`）**：发现层工具**早就不过 shell**（`grep-glob.ts` 用 `execFile('rg', …)` 直起；
要沙箱时包 `sandboxLaunch` 的 inner 形态）—— 那一半**已满足**；条目里的另一半是「**打包** ripgrep」，
本仓**不打包**（零依赖取向 + 已有纯 Node 兜底），触发条件写进 `TODO.md` 那条。

## 演进：兜底路径的字符集解码（2026-10-21，`P1-01` 的 grep 那半）

**缺口**：`read_file` 早在 `G2-02` 就改成「按字节读 + 按文件里的声明解码」（`net/charset.ts`），
但 `grep` 的**内置遍历兜底**仍是 `readFile(..., 'utf8')`。后果比乱码更隐蔽：一个 GBK 的 HTML
或带 BOM 的 UTF-16 文件里，`中文` 这条 pattern **一条都匹配不上**，而工具返回的是**干净的空结果** ——
模型会据此认定「这个仓库里没有这个词」，然后基于空集推理。`rg` 那条路自带 BOM 处理，对 GBK 同样无言
（它只认 UTF-8 族），所以两条路都得先有口径。

**落法**：
- `文件字符集声明(path, 字节)` 从 `agent/tools/read-file.ts` **上移**到 `net/charset.ts` 并导出
  —— 两处各写一份必然分裂成「read 认得、grep 认不得」（这正是本条缺口的成因）。
- 兜底路径改成 `readFile(路径)` + `解码文本(字节, 文件字符集声明(r, 字节))`，口径与 `read_file` 逐字同源：
  **只认声明**（BOM / HTML 的 `<meta charset>`）、**不认识就按 utf8 解**（grep 无正文可附注，故不标注，
  但「不猜」这条没变）。
- 二进制嗅探（NUL）继续在**字节**上判，带 BOM 的 UTF-16 例外 —— 与 `read_file` 的护栏 3 同款：
  那种文件整篇是 `0x00`，而 BOM 是文件自己说的「我是文本」。

**判据**（`core/test/agent/tools/grep-glob.test.ts` 3 条新增，都走 `setRgProbe(() => false)` 确定性打兜底）：
① GBK 的 HTML（`<meta charset="gbk">` + `D6 D0 CE C4`）里搜 `中文` ⇒ `total=1` 且行内含中文；
② 带 BOM 的 UTF-16LE 文件里搜 `中文目标` ⇒ `total=1` 且**行号正确（第 2 行）**；
③ 真二进制仍被跳过（放宽解码不等于把二进制当文本）。

**变异 3/3 真红**（解码改回 `字节.toString('utf8')` 一条就足以让 ①② 同时红，③ 保持绿 ——
这次只做了这一种变异，因为它正是被修掉的那个写法本身）。

**边界（同一天补齐，见下节）**：`rg` 那条路一开始**没有改** —— 它自己的编码处理（BOM 感知）在，
但 GBK 这类「要显式 `--encoding` 才认」的编码仍然搜不到。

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
