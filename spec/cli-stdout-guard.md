# CLI 非交互 stdout 的卫生守卫（`G9-06`）

> 状态：**accepted（2026-10-08）**。roadmap 工作流⑦「产品壳与集成」首批 `G9-06`。
> 完成判据（roadmap ⑦）：**能被脚本、CI、IDE、SDK 稳定消费** + **非交互路径不把 UI 噪声混进 stdout**。
> 上一片（`G9-02`，`spec/cli-structured-output.md`）已经把**自家**的 stdout 收干净了：结构化两档下
> `日志:` 与模型增量都改走 stderr，stdout 只剩两种 JSON 行。**本片管的是「不是自家代码写的那些行」。**

## Problem Statement

`G9-02` 之后，`daluo run --output-format json|stream-json` 的 stdout 承诺是「**只有 JSON**」。
但这个承诺目前**只能靠人肉守**——它成立与否取决于「这个进程里没有别的代码往 stdout 写字」，
而这恰恰**不是 `run.ts` 能控制的事**：

- 依赖库 / polyfill / 中间件在加载或运行期打一行日志（`console.log` 落到 `process.stdout`）；
- 本仓自己的**扩展点**（插件、用户仓库里的 `daluo.plugins.ts` 一类）里的任意代码；
- 以及**将来**某次改动里新加的一个 `console.log`——它不会让任何判据变红，只会让下游解析器
  在某天突然开始收到一行 `[info] connected`。

**后果不是"多了一行"，而是下游解析器整条流报废**：NDJSON 的消费方式就是「逐行 `JSON.parse`」，
一行非 JSON 会让最朴素的那个循环当场抛错，而错的位置离真正的元凶（某个依赖库）隔着整个进程。
上游把这称为「**让 SDK 客户端的逐行解析永不被依赖库的日志打断**」（出处 1）。

**本仓实测的现状**（这就是为什么要守卫，也界定了它拦谁）：

- `run.ts` 在结构化档下的 stdout 写入点**只有两处**（`run.ts:284` 的事件行、`run.ts:305` 的 `result` 行），
  **两处都是 JSON**；
- 全仓 `packages/core/src` 与 `packages/server/src` 里 `console.log` **0 命中**
  （`grep -rnE "console\.log" packages/core/src packages/server/src --include="*.ts"` ⇒ 空）。

⇒ 也就是说：**「脏行」不可能来自本仓现在的代码，只能来自外部**。本片要做的不是"把某处改干净"
（没有那样的地方可改），而是**在 stdout 这个出口上加一道兜底**，让「只有 JSON」从**约定**变成**性质**。

## 参考语义（逐条带出处）

上游教材见 `.scratch/agent-gap-research/`（本仓入库的调研文档）：

| # | 出处 | 事实 |
|---|---|---|
| 1 | `G-cc-codex-opencode.md:172`（§3#8「细节做到位」样本） | **NDJSON 输出卫生守卫** —— 兜住 `process.stdout.write`：**按行缓冲**，能 `JSON.parse` 的转发，不能的**转到 stderr 并打 `[stdout-guard]`**，让 SDK 客户端的逐行解析永不被依赖库的日志打断 |
| 2 | `G-cc-codex-opencode.md:152`（§2「daluo 没有的机制」第 35 条） | 同一机制的另一处记载：**包 `process.stdout.write`**，非 JSON 行分流到 stderr 并打 `[stdout-guard]`，**防止依赖库的 `console.log` 打断 SDK 客户端解析**；源文件 `claudecode/src/utils/streamJsonStdoutGuard.ts:8-45` |
| 3 | `J-master-inventory.md:486` | 条目原文（`G9-06`）：**非交互 NDJSON 的输出卫生守卫（包住 stdout，非 JSON 行分流 stderr 并打标记）**；勘察记「无」 |
| 4 | `J-master-inventory.md:701`（`P1-75`） | 同一主题的更大范围：**非交互输出工程化（NDJSON 卫生守卫、失败不输出半成品 JSON、退出码规范、程序化凭据）** ——「CI 可预测性的基础」。**本片只取其中的守卫那一件**（退出码 = `G9-03` 已落；失败不留半成品 = `G9-02` §5 已落） |
| 5 | `C-competitors.md:833` | 9 家横向：结构化输出是**共同骨架**（`7/9` 已有）—— 结构化输出一旦成为普遍能力，「流能不能被稳定消费」就跟着成为公共契约 |
| 6 | `C-competitors.md:952` | Cursor 的**失败承诺**（`G9-02` §5 已取）：失败即非零码 + 错误写 stderr + **不发出任何格式良好的 JSON** —— 与本片同源：**stdout 上的每一个字节都要么是契约内的数据，要么不该在那** |

## Solution

### 1. 射程与激活条件

| 项 | 决定 |
|---|---|
| 什么时候装 | **只在结构化档**（`json` / `stream-json`）。`text` 档**零行为变化**（人读输出照旧写 stdout） |
| 装在哪 | `run.ts` 解析出 `structured` 之后**立刻**（`run.ts:216` 的 `isStructuredFormat` 判定处） |
| 包住谁 | **只有** `process.stdout.write`；**不碰** `process.stderr` |
| 什么时候卸 | `run.ts` 的 `finally` 里 `uninstall()`（还原成原函数） |
| 适用范围 | **只有 `daluo run`**。`ls`/`usage`/`chat`/`tui`/`serve`/`mcp` 等子命令不装（它们不是"stdout 只有 JSON"的面） |

守卫**不改变** `text` 档、不改变 stderr、不改变退出码——它是**一层的、单出口的**改造。

### 2. 逐行判定（口径逐字对齐出处 1）

```
pending += chunk
切出所有完整行（以 '\n' 分界），余下留 pending
对每一行：
  能 JSON.parse 成【对象】 ⇒ 原样透传（连换行逐字写回真 stdout）
  否则                      ⇒ 写 stderr：`[stdout-guard] <该行原文>\n`
```

三条口径要说清：

- **「对象」比上游更严一格**：出处 1 只说「能 `JSON.parse`」，那么裸 `42`、`"hi"`、`[1,2]` 也算"能 parse"。
  本仓的合法行**只可能是对象**（事件对象 / `result` 对象，见 `cli-structured-output.md` §3），
  所以判据收成「**对象且非数组**」= `typeof v === 'object' && v !== null && !Array.isArray(v)`
  （`null` 与数组的 `typeof` 都是 `'object'`，**两个都要显式排掉**——只写前两个条件会把数组放行）。
  ⇒ 比上游严，且**对本仓只会更安全**（误伤的只会是"本来就不该出现在 stdout 的标量"）。
- **空行算非 JSON**（`''` parse 不了）⇒ 照上游「不能 parse 就转」处理，转向 stderr。
  本仓自家两条行都是紧凑 JSON + `\n`，**从不产生空行** ⇒ 这条只对外部噪声生效。
- **不分片假设**：`pending` 缓冲让「一次写半行、下次写另一半」也能正确判定——
  这正是出处 1「按行缓冲」的意思，不是可选项。

### 3. 标记与去向

- 前缀常量 `[stdout-guard]`（与出处 1/2 逐字相同），便于下游/日志检索时**一眼看出被改过道**。
- 去向 **stderr**：被分流的行**不丢**（人仍能看到），只是离开 stdout —— 「改道」不是「丢弃」。
- 写法：`[stdout-guard] ` + 该行原文 + `\n`（**保留原文**，带 `\r` 或前导空格都原样，便于定位元凶）。

### 4. `flush()` / `uninstall()`

- `flush()`：把 `pending` 里未成行的尾巴按**一行**处理（同样判定、同样分流），**幂等**（清空后再调是空操作）。
- `uninstall()`：`flush()` + 把 `process.stdout.write` 还原为**安装时保存的那个函数**。
- 为什么需要 `flush`：进程退出时 `pending` 里可能压着半行（外部代码写了半行就退）。不 flush 会**静默吞掉**，
  那是本仓最忌讳的一类失败。

### 5. 与「流 ≡ 日志」的关系（`G9-02` 的不变式不被本片打破）

事件行与 `result` 行都是 **JSON 对象** ⇒ 走「原样透传」分支 ⇒ **逐字不变**（含每行的 `$sha256`）。
⇒ `cli-structured-output.md` §3 的核心不变式在本片**依旧成立**，且 e2e 里那条「事件行与日志逐行 `toEqual`」
就是它的回归判据（本片**不动**那条断言，让它继续守着）。

## 边界（如实记，不静默）

1. **不是安全边界**：守卫与它要拦的代码**同进程**，后者能直接 `import { writeSync } from 'node:fs'` 或
   提前保存原函数绕过它。它要解的是「**无意的**噪声」，不是「**有意的**破坏」——「防依赖库的 `console.log`」
   这七个字就是它的全部射程。
2. **`chunk` 非字符串**（`Buffer`/`Uint8Array`）：按 `utf8` 转成字符串再判定。多字节字符**被切裂**时
   转出来可能是替换字符 ⇒ 判定可能把一行合法 JSON 误判成非 JSON（概率极低：本仓自家的行是字符串写入；
   外部"写 Buffer 且切在多字节中间"更罕见）。**如实记，不假装没有。**
3. **`trust` / 首次凭证引导早于守卫安装**（`run.ts:119-140` 在所有命令分支之前，而 `--output-format` 的解析在
   `run` 分支里）⇒ 那一小段**不在射程**。实测理由：这两步只写 stderr（`console.error` + readline 走 stderr），
   且交互式路径（TTY）与「CI 里用结构化输出」基本不重叠。**代价明确、收益也明确**（不为此把参数解析提前，
   那会连带改掉 usage 报错的时机）。
4. **只对 `daluo run` 生效**（见 §1「适用范围」）。
5. **不改写合法行的内容**：透传是**逐字**的（不 `trim`、不重排、不补字段）。守卫不做任何"美化"。
6. **不校验语义**：只判「是不是 JSON 对象」，**不**校验 schema、**不**校验 `$sha256`、**不**校验事件类型。
   那是下游的事（本仓自己的 `EventLog.restore` 才有校验和口径）。
7. **不做"非 TTY 才装"的开关**：无论 stdout 是不是 TTY 都装（CI 是管道、IDE 是管道，正是主要用户）。
8. **不拦 `process.stderr.write`**：stderr 是人读面，随便写。

## Testing Decisions

**在哪测**：

- `packages/cli/test/stdout-guard.test.ts` —— **真实现**：拿真 `PassThrough` 流当 stdout / stderr，
  调真的 `installStdoutGuard`，断言分流行为（不 mock 被测量）。
- `packages/cli/test/stdout-guard-e2e.test.ts` —— **真子进程**：起真 `daluo run`（复用
  `structured-output-e2e.test.ts` 的 harness 形态：`spawnSync` + **分开**收 stdout/stderr + `fixtures/mock-llm.mjs`），
  用 `NODE_OPTIONS` 预载一个**噪声 fixture**（`packages/cli/test/fixtures/stdout-noise.cjs`）模拟"某个依赖库在运行期打日志"。
- fixture 的触发时机**不能靠固定 sleep**（守卫的安装时刻取决于几个 `await import` 的耗时，不确定）
  ⇒ 改成**轮询「`process.stdout.write` 是否已被接管」**：一旦被替换就立刻用 `console.log` 打一行噪声
  （此时它必然过守卫），另设一个保底定时器给**没装守卫**的那一档（`text`）用。

**判据（★ = 最关键）**：

- ★ **一行非 JSON 被改道**（单测）：喂 `{"a":1}\n` + `依赖库日志\n` ⇒ stdout 只收到 `{"a":1}\n`；
  stderr 恰好收到 `[stdout-guard] 依赖库日志\n`。
- ★ **合法 JSON 行逐字透传**：`{"a":1}\n` 原样（**含** `\n`）出现在 stdout，**一个字节都不多不少**。
- ★ **分片缓冲**：把 `{"a":` 与 `1}\n` 分两次 write ⇒ 仍判定为一行合法 JSON（不误伤）。
- ★ **尾巴 flush**：write `半行`（无换行）后 `flush()` ⇒ 它出现在 stderr 且带标记（不静默吞）。
- ★ **`uninstall()` 还原**：还原后 write 直接到 stdout（不再判定），且**幂等**（`flush` 再调是空操作）。
- ★ **e2e：结构化档 stdout 里没有噪声**（真子进程 + 注入噪声）：`--output-format json` ⇒ stdout **仍恰好一行**
  且 `startsWith('{')`、`JSON.parse` 成功；噪声行出现在 **stderr** 且**带 `[stdout-guard]` 标记**。
- ★ **e2e：`stream-json` 下「流 ≡ 日志」不被打破**：注入噪声后，事件行与 `.daluo/sessions/*.jsonl`
  仍**逐行 `toEqual`**、末行是 `result`（= `G9-02` 那条不变式的回归）。
- ★ **e2e 阴性对照（`text` 档）：噪声**留在 stdout**（守卫确实是结构化档专属）**：同一 fixture、不带
  `--output-format` ⇒ stdout 里**有**那行噪声、且**没有** `[stdout-guard]` 标记。
  这条同时证明前半条的"拦截"不是"本来就没有那行"（**判据要能区分**）。
- 单测再补：数组/标量/空行都被判非 JSON；`\r\n` 行尾不误伤。

**为什么必须真子进程**：`G9-02` 那片已经证明过一次——`--output-format` 的全部价值在「进程 stdout 长什么样」上。
本片同理：**守卫被真的装上、真的改了 stdout 的路由**这件事，只有在真进程里才看得到
（而"自家那两处写入本来就是 JSON"恰恰说明：**单测若只测"合法行透传"，永远绿**）。

## Out of Scope

- **不是安全边界**（见 §边界 1）：不做"防绕过"（同进程内防不住）。
- **不做非 JSON 行的"丢弃/静默"开关**：改道到 stderr 是唯一处置。
- `daluo mcp` 的 stdio 协议面（它**必须**只写协议行，是另一个更强的约束——要守卫另立）。
- `chat` / `tui` / `serve` 的 stdout（人机交互面 / HTTP 面）。
- 失败不留半成品 JSON、退出码规范 —— 已由 `G9-02` §5 与 `G9-03` 落地（出处 4 的另外两件）。

## 演进

### 2026-10-08：`G9-06` 非交互 NDJSON 输出卫生守卫

**问题**：`G9-02` 之后 stdout 的「只有 JSON」是**约定**而非**性质**——它依赖"这个进程里没有别的代码写
stdout"，而这不受 `run.ts` 控制。实测：自家写入点只有两处且都是 JSON、`core`/`server` 里 `console.log`
**0 命中** ⇒ 脏行**只可能来自外部**（依赖库 / 插件 / 未来的遗漏）。

**做法**：新增 `packages/cli/src/stdout-guard.ts`（纯面 + 安装面）：① `installStdoutGuard({stdout, stderr})`
把 `process.stdout.write` 换成「按 `\n` 缓冲 → 逐行判定 → JSON 对象透传 / 其余转 stderr 并打 `[stdout-guard]`」，
返回 `{ flush, uninstall }`；② `run.ts` 在 `structured` 档安装（`isStructuredFormat` 判定处）、`finally` 卸载。
判据分两层：单测打真实现（真流），e2e 用真子进程 + `NODE_OPTIONS` 预载的噪声 fixture 打"真的改了 stdout 的路由"，
并配 `text` 档**阴性对照**。

**不动的东西**：`text` 档逐字不变；stderr 不碰；`G9-02` 的「流 ≡ 日志」不变式照旧（JSON 行走透传分支，
**逐字**，含 `$sha256`）——e2e 里那条 `toEqual` 断言继续守着它。

**边界如实记**：见 §边界 8 条。其中两条是"知道有代价但选择接受"：`trust`/凭证引导那一小段不在射程（§边界 3）、
`Buffer` 切裂多字节时可能误判（§边界 2）。
