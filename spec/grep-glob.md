# grep / glob 工具 v1（A1b 代码定位）

> 状态：**accepted（已实现，typecheck 0 错 + grep/glob 4 用例全绿 + 真实冒烟通过）**。roadmap 阶段 A A1b——让 agent 能**自主探索未知代码库**定位代码（grep 搜内容 / glob 按名找文件）。决策来自 wayfinder ticket 03。
> 实现：**ripgrep 子进程**（对齐 sirius-base/dsh 锚点）——快、regex/glob 强；rg 非系统默认依赖（homebrew），工具运行依赖已装 rg。

## Problem Statement

现有 read_file/edit 需知道**具体文件路径**——但 agent 面对未知代码库不知道改哪。需要定位工具：grep（按内容找）让 agent 找到含某函数/模式的代码，glob（按文件模式）找文件清单。锚点：不是简单文件搜——是 agent 在未知结构代码库定位相关代码（多文件、模式匹配、结果可消费）。

## Solution

ripgrep 子进程：
- **grep(pattern, path?, include?)**：内容搜索，`rg --json` 解析 match → `{path, lineNumber, line}[]`（结构化，agent 据此 read_file）。
- **glob(pattern, path?)**：文件名模式搜索，`rg --files -g pattern` → 文件路径列表。
- 显式忽略 node_modules/.git（rg 默认只尊重 .gitignore，裸目录 node_modules 不忽略——实测确认）。

### 决策记录（wayfinder ticket 03）

- **用 ripgrep**（对齐 sirius-base/dsh）：性能 + regex 强。代价：rg 非系统默认（homebrew 装），工具运行依赖。未装 → error result「需安装 ripgrep」。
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
- rg 不存在 → error「需安装 ripgrep（brew install ripgrep）」。
- 超时（如 15s）kill。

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
