# 真实工具集 v1（bash / read / write）

> 状态：**accepted（已实现，typecheck 0 错 + 工具单测 11 用例全绿）**。让 agent 能真实做事的最小工具集（tech-stack 定案：最小集起步，按需长）。
> **工具放 core 内 `packages/core/src/agent/tools/`，与核心同仓同版、不独立发版**——发版考量：工具与核心当前强耦合（Tool 接口/契约/循环互相拉扯），独立包发版协调成本 > 收益；等接口稳定、确有第三方自写工具/产品选装工具集需求时再评估拆包（届时 Tool 接口已在 core 稳定，拆是顺手）。
> 真实执行不沙箱（用户拍板 v1）——本地个人用凭 env key 授权；沙箱/权限经 before/tool 决策点后续接。

## Problem Statement

AgentRunner 目前只会纯文本对话——LLM 说要"读文件"但没有真工具去读。需要真实工具（bash 子进程 / read / write 文件系统），让 agent 能改变现实。tech-stack 定案最小集：bash/read/write。

## Solution

core 内 `agent/tools/`：Tool 接口 + 三个真实工具。工具执行真实子进程/文件系统，失败返回结构化 error（不 throw——工具错误是结果的一部分，回给 LLM 让它决定）。

### 领域语言

**Tool**：一个可被 LLM 调用的具名能力，声明式描述（name + description + JSON schema 参数），执行器真实做事。
_Avoid_: 把工具参数校验放执行器里（用 schema 声明，LLM 按 schema 生成）。

## User Stories

1. 作为 agent，我想调 `read_file(path)` 读文件内容，以便看到代码再决策。
2. 作为 agent，我想调 `write_file(path, content)` 写文件，以便产出代码/文本。
3. 作为 agent，我想调 `bash(command)` 跑命令（读 stdout/stderr/exit code），以便执行/验证。
4. 作为核心，我想每个工具带 JSON schema 参数声明，以便喂给 LLM 的 tools 参数。
5. 作为核心，我想工具失败返回结构化结果而非 throw，以便 LLM 能看错误继续（工具错误是输入不是崩溃）。

## Implementation Decisions

### 1. Tool 接口（core 内，`agent/tool.ts`）

```ts
export interface Tool {
  name: string
  description: string
  /** 参数 JSON schema（OpenAI tools 格式 parameters 部分，喂 LLM 用）。 */
  parameters: Record<string, unknown>
  /** 执行；成功 {kind:'success',output}，失败 {kind:'error',message}。 */
  run(input: Record<string, unknown>): Promise<ToolOutcome>
}

/** 工具执行结果（区别于 schema.ts 的 ToolResult——那是 tool/result 事件类型，命名避开歧义）。 */
export type ToolOutcome =
  | { kind: 'success'; output: unknown }
  | { kind: 'error'; message: string }
```

- Tool 接口在 core（tool-dispatch step 要调用/注册工具）——**核心定义抽象，不反向依赖实现**。
- **文件状态门（演进，spec/refactor-plan 回炉2 地基 + `agent/file-gate.ts`）**：dispatch 层统一文件门（readSet + fileState run 态）——
  **read 去重**（同 offset/limit + 文件未变 + 非 dirty → 返回「内容未变」stub 引用上文，对齐上游 file_unchanged）；
  **write_file 覆盖已存在文件须先 read_file**（新文件直接写）；**edit/write 防陈旧**（读后 mtime 变 → 拒，对齐上游 code3/7）。
  我方 write/edit 成功更新 stamp + dirty（去重失效、链式 edit 可续）。工具 run 不再自判 read-first（门在 dispatch）。
- **「必须是普通文件」判据（2026-09-14 加，有实测复现）**：门里对**已存在**的路径要求 `stat().isFile()`，
  目录 / **FIFO** / 设备等特殊文件一律 `deny`（read/write/edit 三态都拒）。
  **为什么**：`fs/promises` 的 read/write **不认 AbortSignal**，对 FIFO 这类特殊文件会**永久阻塞**——
  读（无写端）与写（无读端）都实测阻塞，`readFile`/`writeFile` 3–4s 探针均未返回（`spec/compat-guards.md` §3）。
  在 `Tool.timeoutMs`（dispatch 级截止）就位后，阻塞不会拖死**主循环**，但仍有两处代价：
  ①要等满 30s 才报错（用户等一个本可立刻判定的错）；②那次悬空读**拖住进程退出**
  （真跑实测：探针脚本不显式 `process.exit` 就永不退出）——故在门前**快速拒绝**，超时只作未知形态的兜底。
  新文件（不存在）不受影响：write 仍可直接创建。
- **结果预算声明（演进，spec/result-budget.md）**：`Tool` 增可选 `maxResultSizeChars`（字符）——dispatch 层统一字符预算（A 级单结果 + B 级每批聚合），超限额落盘 `tool-results/` + persisted-output stub（模型可 read 续读完整）；缺省 50k、声明更小取 min、**Infinity = 永不落盘**（read，自身语义护栏限尺寸）。执行旋钮，不喂 LLM。工具不再各自截断（bash capOutput 贴片已移除）。
- 三工具实现同放 `core/src/agent/tools/`，同仓同版。

### 2. 三工具（`core/src/agent/tools/`）

- `read_file(path)`：fs.readFile utf8。EACCES/ENOENT → error result。
- `write_file(path, content)`：fs.writeFile（mkdir 父目录 recursive）。
- `bash(command, { cwd?, sandbox? })`：child_process.execFile('/bin/bash', ['-c', command])，capture stdout/stderr/exit。超时（默认 120s，上限 600s）kill。**sandbox 可选**：给定 workspace（+ macOS）→ sandbox-exec 黑名单隔离（见 spec/sandbox.md）。

### 3. 执行方式

- bash 用 execFile('/bin/bash', ['-c', cmd]) 非 shell 字符串拼接（防注入 self；sandbox 给定则经 sandbox-exec）。
- sandbox 经 input 注入（装配方/策略层填，非 LLM 在 parameters 里发）——dispatch 校验用 passthrough 保留该键。
- 失败（fs 错误 / **表外**非零 exit / 超时 / spawn 失败）→ `{ kind:'error', message }`，**不 throw**。
  表内命令的「否定退出码」不算失败（见 Further Notes「退出码不是布尔」）。

### 4. 目录（core 内，非独立包——见头部发版说明）

```
packages/core/src/agent/tool.ts          # Tool 接口
packages/core/src/agent/tools/read-file.ts
packages/core/src/agent/tools/write-file.ts
packages/core/src/agent/tools/bash.ts
packages/core/src/agent/tools/index.ts    # 导出 daluoTools 数组
```

## Testing Decisions

- **测什么**：三工具的真实行为（真实临时文件/子进程），不 mock。
- **好测试的样子**：①read_file 读存在的文件返回内容；②read_file 读不存在文件 → error result（不 throw）；③write_file 写文件后可读到；④write_file 自动建父目录；⑤bash echo 返回 stdout；⑥bash 非零 exit → error result 带 code；⑦bash 超时 → error；⑧bash `grep` 无匹配（exit 1）→ **成功**结果 + `exitSemantics`（G2-20）。
- **在哪测**：`packages/core/test/agent/tools/*.test.ts`（mkdtemp 临时目录，真实 fs/exec）。
- **seam 确认**：只测 Tool.run 公共接口 + schema 声明存在。

## Out of Scope

- 沙箱/路径白名单/权限（before/tool 决策点后续接）。
- 更多工具（search/grep/web——按需长）。
- LLM 集成 / tool 循环（tool-loop spec）。
- 独立工具包/发版（接口稳定后再评估）。

## Further Notes

- 工具错误是**输入不是崩溃**：error result 回 LLM 让它决策（重试/换法/告诉用户）。
- 风险声明（v1）：bash 真实执行无沙箱——本地个人用，env key 即授权边界。
- **发版决策记录**：工具与核心强耦合期同 core 同版；拆独立 `@daluo/tools` 推迟到 Tool 接口稳定、确有独立消费方时。
- **参数校验收敛（已落地）**：tool-loop 接入后已收敛——删三工具 run 内 typeof 缺参校验，dispatch 层（tool-dispatch）执行前用 `tool-schema.ts` 的 `parametersToZod` 从 tool.parameters（唯一来源，喂 LLM + 校验同源）生成 zod 校验器，缺参/错型 → error result「参数校验失败」回 LLM。`parametersToZod` 支持数值约束（JSON schema minimum/maximum，如 bash timeoutMs minimum:100 会 enforce，自审补）。工具 run 假设 input 已校验。Tool 接口不增 schema 字段（无 tools.md 双写）。
- **退出码不是布尔（演进 2026-09-21，G2-20）**：`grep`/`egrep`/`fgrep`/`rg`/`git grep` 的 1 = **无匹配**、
  `diff`/`git diff` 的 1 = **有差异**、`test`/`[`/`[[`（bash 扩展）的 1 = **条件为假**——这些是「答案是否定」，
  不是故障。**工具 description 里点名的程序必须都在表内**（描述是模型可见面，说假话与漏判同样有害）——
  有判据直接扫描述文本对照表。
  新的 `agent/command-semantics.ts` 持有这张表 + 判定 `interpretNonZeroExit(command, code)`；
  bash 命中否定时返回 **`kind:'success'`**：正文是**人话文本**（stdout/stderr + 一行
  `[exit 1：无匹配（grep 退出码 1：…）]`），语义另走**事件级** `tool/result.exitSemantics = {code, label}`
  ——后者**不过结果预算**，故超限被换成 stub 时判定仍成立（见 `spec/session-event.md` 的演进节；
  曾把语义挂在正文形状上，被预算冲掉 ⇒ 假通过，自审抓出后改）。
  表外一律照旧算失败，**killed（超时/被杀）优先于语义表**——超时不是「否定答案」。
  **`find` 有意不在表里**：它的 1 是**歧义码**（「部分目录不可访问」与「`-exec … +` 子命令失败」共用；
  实测 `find . -exec false {} +` → `$?=1`）——对模型断言「不是失败」会是假话，对验证门还会放过
  `find … -exec npm test {} +` 这类真失败。歧义码的代价（顶多重试一次）远小于把真失败说成「不是失败」。
  **保守边界**：①只看**末段**程序，且**末段被 `&&` 短路时不判否定**——`A && B` 里 A 失败则 B 根本不跑，
  `$?` 是 A 的，于是「`npm run build && grep -q x f` 的 1」可能来自 build 真失败；按末段说成「无匹配、
  不是失败」＝对模型说反话（真跑：`false && grep -q zzz /etc/hosts` → `$?=1`）。
  反向同样不认：`grep x f && npm test` 的 1 可能是测试真失败。**`;` 与 `||` 不歧义**（无条件顺序执行 /
  左边成功则整体为 0），照常判定；
  ②**末段成功 ≠ 整条管道成功**（`npx vitest run | tail -5` 失败也返回 0，会被当验证证据）——这是已知盲区，
  要治得上 `set -o pipefail`，本版不治、如实记在这里；③程序名走**透明 wrapper 剥离**
  （`env`/`command`/`nice`/`nohup`/`time`/`timeout`/`stdbuf`/`ionice` + `git` 全局选项如 `--no-pager`/`-C`），
  **不剥 `sudo`**（它的 1 是权限失败，剥了会把「没权限」说成「无匹配」）、不剥 `xargs`/`sh -c`/`busybox`。
  **这不是权限门**（policy 的命令门继续用 `bash-rules.ts` 的保守分词器）；分段是启发式
  （claudecode 原注释亦写明不得用于安全判断）。
  **消费方**：①完成门（`spec/a2-plan-goal.md` A2b）——否定退出码**既不算验证失败也不算验证通过**
  （否则一条没找到任何东西的 `grep` 会假通过）；②后台任务（`spec/bash-background.md`）——前台修好的
  语义在后台同款，否则同一个 `grep` 前台成功、后台报「失败」；③团队义务核验
  （`agent/team/service.ts` 的 `unmetObligations`：声明义务须「跑过且 exitCode=0」）——**有意不接**
  否定语义：义务问的是「通过没通过」，一条没找到任何东西的 `grep -q` 永远不构成通过。此处不改。
  **为什么做表**：此前只有「killed (timeout)」一类粗判，模型把「无匹配」当工具故障而重试
  （`C§1.2`、`C§11.2`）；本仓 `tools/grep-glob.ts:82` 早有同款语义，只是没长成命令类工具共用的判定。
  **参考实现**：claudecode `tools/BashTool/commandSemantics.ts:1-40`（数值口径一致；我们多登记
  `egrep`/`fgrep`/`git grep`、多一层「第三种态」，`find` 反而**不登记**，理由见上）。

## 演进：`cat` 看过也算「读过」（2026-10-14，`G2-10`）

**缺口**：read-first 门只认 `read_file` —— 模型用 `bash cat` 看过内容之后，`write_file` 仍被拒
（「需先 read_file」），于是它只好再 read 一遍：**同一份内容进上下文两次**（token 白烧，还容易被看成
「工具在刁难人」）。上游那条的原文是「含『哪些 Bash 查看命令算读过文件』」——就是这件事。

**落法**：dispatch 在**结果预算之后**（那时才知道最终形态）补一次记账，**三个条件都成立**才算：

1. 命令是「**整份查看一个文件**」——只认最朴素那一种：单段、无管道/重定向/连接符/变量/命令替换，
   程序是 `cat`，恰好一个非选项参数（`整份查看的文件()`）。`head`/`tail`/`sed -n`/`grep` 都是**局部视图**，
   一律不算 —— 凭 20 行预览就整份覆盖正是这道门要挡的；
2. 那次调用**成功**；
3. 结果**完整到达模型**（没被换 `<persisted-output>` stub、也没有内联省略标记）。**截断的查看不算「看过整份」**。

记账 = `readSet.add(绝对路径)` + `recordFileState({ op: 'read', viaShell: true })`：

- 满足 write/edit 的 read-first ✓；**防陈旧照旧**（mtime 比得上，不会被这条放宽）；
- **`viaShell` 的戳不参与 read 去重** —— 一次 `read_file` 不该因为「之前 cat 过」而被换成「内容未变」的 stub
  （那是把 shell 输出当成 read_file 的窗口；判据里有一条专钉它）。

**残余（如实记）**：只认 `cat` 且只有一个参数。别的查看形态（`bat`、`less`、`gd`、`sed -n '1,200p'`）
**不算** —— 宁可让模型多读一次，也不把「局部视图」当成整份（这一侧的错误方向是**盲覆盖**，比多读一次贵得多）。

---

# 演进（2026-10-14 第 93 批）：读文件按声明解码（`G2-02`）

**缺口**：`read_file` 固定 `readFile(path, 'utf8')` —— 一个 GBK / UTF-16 文件（或一个
`<meta charset>` 说得很清楚的 HTML）到了模型手里就是**一片乱码，而工具什么都不说**
（静默 mojibake 比报错更坏：模型会拿乱码当正文推理）。

**口径与 `net/charset.ts`（`G2-05` 响应字符集）**完全一致 —— 一处实现，两处消费：

| 三条口径 | 在读文件这里的落法 |
|---|---|
| **只认声明** | ①BOM（UTF-8 / UTF-16LE / UTF-16BE，由 `解码文本` 认）；②**文件自己写的** `<meta charset>` / `http-equiv`（`嗅探HTML字符集`）—— 只在 meta 有意义的扩展名上嗅（`.html/.htm/.xhtml/.svg/.xml/.xsl/.rss/.atom`），别的文件一律不猜 |
| **不认识就如实说** | 声明本机解码器不认识 ⇒ 按 UTF-8 解 **并在正文最前面带一行 `[编码] …`**（放最前面：尾部按预算截断吃不掉它）；没声明又不是合法 UTF-8 ⇒ 同样带一行「不是合法 UTF-8，可能是乱码」 |
| **不猜** | 不做「试 GBK／试 Big5」（猜错同样是乱码，猜对了也说不清依据） |

**顺带修一处误拒**：二进制护栏（`null byte`）原本在**解码后的字符串**上判，而带 BOM 的 UTF-16
文本整篇都是 `0x00` ⇒ 正常文件会被当成二进制拒掉。改成在**字节**上判 + 「BOM 说是 UTF-16」的例外。
**不带 BOM 的 UTF-16** 仍然当二进制拒（本仓不猜编码），但错误消息里**指出那条出路**
（转成 UTF-8 或补一个 BOM）—— 「拒绝」也要给具体出口。

**判据**（`packages/core/test/agent/tools/read-encoding.test.ts` 8 条）：UTF-8 零回归（不加任何编码行）/
UTF-8 BOM 不混进正文 / UTF-16LE BOM 正确解码 / HTML 的 meta 生效 / 声明不认识 ⇒ 如实说 /
没声明且非合法 UTF-8 ⇒ 如实标注 / 二进制照拒且指路 / **不带 BOM 的 UTF-16 ⇒ 拒且指路**。

**变异 3/4 真红 + 1 条等价**（如实记）：回到固定 `utf8`、解码不干净却不告诉模型、不嗅 meta **都真红**；
「二进制护栏回到按**字符串**判」是**等价变异** —— 解出来的字符串里只有 BOM 型 UTF-16 会没有 NUL，
而那一档已经由「UTF-16 例外」单独接住，两条判法在其余情形上结果一致（改坏它一条判据都不红）。

---

# 演进（2026-10-14 第 96 批）：读面的非文本 —— 图片走视觉管道、PDF 明确报不支持（`G2-23` / `G2-04`）

**缺口**：图片与 PDF 以前**撞同一句**「文件是二进制（含 null byte）」—— 模型拿到它只能放弃或瞎试。

## 一、图片：不是「不支持」，而是**交给视觉那条管道**（`G2-23`）

`read_file` 现在按扩展名认四种图（`.png` / `.jpg` / `.jpeg` / `.gif` / `.webp`）并把它们登记进
**`tool/result.images`** —— 这条路本来就是为这件事存在的（MCP 截图工具走的就是它），
`read_file` 只是补上了「本机文件」这个源头：

- 登记的是**引用**（`path` 就是那份文件本身，不复制、不 base64），真正读盘攒 data URL 的是
  `planToolImages`（按「模型声明不声明视觉」决定发不发，判据早已钉住那条管道）；
- 正文里**如实说清**这件事：模型没声明视觉时那张图**不会被发出去**，请求里会带一条说明
  （「配 `DALUO_LLM_VISION=1` 后重试」）；
- **超上限不缩图**（缩图要引图像库）：明确报「图片过大」并给一条能跑的命令（`sips` / `convert`）；
- **不做 OCR**（正文里直说）：要文字先转文本。

## 二、PDF：**不解析**，但**指路**（`G2-04`）

PDF 是二进制 + 压缩流 + 排版指令，硬解出来的是「一堆碎片化的行」—— 喂给模型**比不给更坏**
（它会拿碎片当正文推理）。所以 `read_file` 对 `.pdf` 明确报「不解析 PDF」并给出可执行出口
（`pdftotext <file.pdf> - | head -200` / `mutool draw -F txt`），转出来的文本再读。

同一口径铺到 **`web_fetch` 的非文本响应**：以前只有一句「仅文本类」，现在按**是什么**给各自的出口
—— PDF ⇒ 先下载再转文本；图片 ⇒ 下载到磁盘再 `read_file`（那条路会把它当图像附件）；
别的 ⇒ 看文本形态或下载后用能处理它的工具转。

**判据**（`packages/core/test/agent/tools/read-attachments.test.ts` 7 条）：图片带附件且 `path` 是本体 /
四种图各认 / 不认的格式仍走二进制那条路（含 `strings` 出口）/ 过大报错且给缩图命令 /
`.pdf` 点名不解析并给转文本出口 / web_fetch 的三类响应各给各自的出口。
**变异 5/5 真红**（不认图片 / 认了不给附件 / 过大照给 / 去掉 PDF 分支 / web_fetch 回到一句「仅文本类」）。

**notebook 那半（如实记）**：`.ipynb` 本来就是 **JSON 文本** —— `read_file` 现在就能读；
「按 cell 编辑」是**结构化编辑**的事，归 `G2-30`（那条还开着），本片不越过它。
