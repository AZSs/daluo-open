# result-budget.md 的演进记录（2026-11 从 `spec/result-budget.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

## 演进：工件的**完整性校验**（2026-10-14，`G2-34` 第四格 + `G2-36`）


**缺口**：溢出产物（`.daluo/tool-results/<toolCallId>.txt`）被**外部改写 / 磁盘截断 / 手滑覆盖**时，
`read_file` 读到的是一份「看起来正常的另一份内容」——**没有任何一层知道**（读到不同的字节，却当成原文用）。
上游把这条叫 `ArtifactCorruptionError`，并要求读侧明说「重读源头」。

**落法**：

- **落盘时记指纹**（`工具结果落盘的两处在同一处收口`）：产物旁边写一份侧车
  `<id>.txt.meta.json` = `{ sha256, bytes, lines }`（`fileHash` = sha256 前 16 位，与增量失效同一口径）；
- **读侧比一次**（`read_file`）：侧车在 ⇒ 拿**整份文件**（读侧本来就整读，再切片）算指纹比对，不符就返回
  **「工件损坏：… 与落盘时记下的指纹对不上（记的是 X，现在是 Y）——别拿它当依据：重跑产生它的那条工具命令
  （或改用源头文件）再读」**；
- **切片读也验**：校验读的是整份文件、**不随 `offset/limit` 跳过**（大产物只能切片读，那正是最需要验的一档；
  判据里有一条专钉它）；
- **没有侧车就不验**（老产物 / 普通文件）：这条判据只在**有指纹**的地方生效，不假装能验天下所有文件；
- **指纹侧车跟着主件走**（`spec/session-gc.md` 那一侧同步改）：孤儿产物被 `daluo gc` 收时侧车**一起收**；
  半截产物（侧车在、主件不在）单独收 —— 否则 `shapeOk` 会把侧车当「没形状的垃圾」**拒删**并每轮报一次。

**这不是安全机制**（如实记）：指纹与文件都在本地，不做防篡改承诺 —— 它挡的是**意外损坏**，
不是「有人故意改了再改回指纹」（那需要签名与密钥，本仓没有也不打算有）。

## 演进（2026-10-31）：中段截断按 **Unicode 码点**边界（P2 小加固，上游 kimi `eb1205c40`）


**缺陷**：`truncateMiddle` / `truncateMiddleParts` 用 UTF-16 下标切 head/tail，一个代理对
（`😀` 占 2 个 UTF-16 单元）会被劈成两个**孤立 surrogate**——落进日志/终端就是乱码；
`inlineElide` 的「原文规模」按 UTF-16 数、省略量却按保留部分算，两侧口径还不一致。

**落法**：切分改在**码点数组**上（`Array.from`），省略量与 `inlineElide` 的「原文共 N 字符」
同为码点口径（保证尾注里「保留 + 省略 = 原文」算得平）；`text.length <= limit` 的**快路径保留**
（UTF-16 都不超限 ⇒ 码点更不超），但**码点 ≤ limit 而 UTF-16 超限**时原样返回——不假截断。
本仓 `session/title.ts`（按码点累加）、`terminal/session.ts`（按字节边界）早已是这条纪律，
本次把最后一块（工具结果/预览）补齐。

**判据**（`core/test/agent/tool-result-budget.test.ts`，新增「中段截断按码点边界（2026-10-31）」3 条）：
① 400 个 `😀` + limit 100 ⇒ 头 50 + 尾 50 码点、无孤立 surrogate、省略量 300；
② 6 个 `😀`（12 UTF-16）limit 10 ⇒ 原样返回；③ `inlineElide` 的规模/省略量同为码点，ASCII 行为逐字不变。
改动前该 3 条**全红**；变异（把切分改回 UTF-16 下标）⇒ 3 条全红后还原。

## 演进（2026-11-16，issue #42）：单结果预算的全局上限可配

**缺陷**：`effectiveResultLimit` 把 `50_000` **写死**在分支里（`Math.min(声明, DEFAULT_MAX_RESULT_SIZE_CHARS)`），
用户没有任何旋钮。对小上下文窗口的模型、或者想让它早点落盘的长会话，50k 太宽——一轮里塞进几个 50k
结果就把窗口吃掉大半，而唯一的手段是改源码。

**落法**：
- `resultLimitFromEnv(env)`（`agent/tool-result-budget.ts`）= 读 `DALUO_TOOL_RESULT_MAX_CHARS`；
  缺省/空串 → `DEFAULT_MAX_RESULT_SIZE_CHARS`；**坏值 fail loud**（口径同 `agent/budget.ts` 的
  `sessionBudgetFromEnv`：静默退回 50_000 会让「我明明设了 8000」变成查不出的悬案）。
- `effectiveResultLimit(declared, globalLimit = DEFAULT)`：第二参是**上限**，语义仍是 `min(声明, 全局)`；
  `Infinity` 例外保持（read 永不落盘）。
- 透传：`budgetTurn(results, dir, { maxResultChars })` → `applySingleBudget` / `applyBatchAggregate`。
- 接线：`tool-dispatch` 的 `run` 在**任何工具执行之前**解析一次（本批共用），只读进程环境
  （同 `DALUO_SNAPSHOT_DIR`：这是预算参数，不该由仓库内容决定）。旋钮已在 `scripts/config-registry.ts` 登记。

**判据**（`core/test/agent/tool-result-budget.test.ts`，「单结果预算的全局上限旋钮」4 条）：
① 缺省/空串 → 50_000，`'8000'` → 8000；`'abc' / '0' / '-1' / '1.5' / '8k'` 各自抛错且报错含旋钮名
（锚独有半句：通用 `invalid` 会让别的旋钮的报错也满足这条）；② `effectiveResultLimit` 第二参是最小值而非覆盖
（声明 2_000 仍优先、`Infinity` 原样）；③ **端到端**（真 runner + 真 bash）：`env=8000` 时一条 20_000 字符
输出变 `<persisted-output>` stub 且原文完整落在产物文件里；④ **阴性对照**：同一条命令在缺省 50_000 下
**不**变 stub（否则「8000 下变 stub」可能只是「20k 本来就超 50k」）。

变异三处、各自真红：dispatch 不透传上限 → 端到端红；`run` 里写死 `50000` → 端到端红；
坏值分支改 `return DEFAULT` 静默兜底 → 坏值那条红。

## 演进（2026-11-16，issue #44）：调小上限**不等于**省钱（实测评测读数）

**这条不是缺陷，是一个会稳定误导读数的旋钮语义**：`DALUO_TOOL_RESULT_MAX_CHARS`（#42 落地）调小之后，
被截断的结果落盘并给 stub 预览，模型看到路径后**转头用 `read_file` 去读整份**——
而 `read_file` 按设计走 `Infinity` 例外（`effectiveResultLimit` 的 read 分支，不进预算）。
结果是：上下文里又出现整份内容，截断只增加了往返，常驻体积没降。

**补偿路径（四步，实测看到的就是这条）**：① 2k 截断 → `tool/result` 只给 2k 预览 + 落盘路径；
② 模型下一轮 `read_file` 该路径（带 offset/limit 分段）；③ read 不受结果预算约束；
④ 整份内容重新进入上下文 ⇒ 调用数不降、往返变多。

**外部评测平台（Assay）实测**：SWE-bench Lite `astropy__astropy-12907` × 3 次/组，
daluo 0.2.1 + deepseek-flash，同 benchmark hash / 同模型 / 同 seed 组：

| 组 | 上限 | agent 时长（均值） | prompt tokens（均值） | 工具调用（均值） | stub 次数 |
|---|---|---:|---:|---:|---:|
| 基线 | 缺省 50k | 590s | 1,478,666 | 42 | 0 |
| 中档 | 8k | 487s | 635,313 | 26.7 | 0–1（几乎没触发） |
| 激进 | **2k** | **888s（+51%）** | 1,434,818（−3%，噪声内） | 43.3 | 2–3 |

2k 组确实触发了（`tool/result` 里出现 `Preview (head+tail of 2000 chars; the middle is omitted)`），
但 token 没降、时长涨了一半；三组 score 都是 1.0（3/3 resolved）⇒ 不是「变差」，是**白花钱**。

**据此定的口径**（写进旋钮注释与登记表，两处都写，因为读这两处的人不同）：
- 保守区间：**一般不要低于 8000**；更低时先确认模型会不会去读持久化文件（小窗口模型 + 大量
  `read_file` 的组合最容易踩）。
- 真想降常驻体积，该动的是**调用次数**而不是单条上限——同批实测：收紧验证者轮次预算
  （`DALUO_VERIFY_MAX_TURNS` 那一族）得到 **−41% 时长 / −57% token**，量级远大于这里。
- 本 spec 不因为这条改任何机制：`Infinity`（read 例外）、A/B 两级预算、落盘 stub 全部保持原样。
  如实记一个边界：**「上限调到 8k」那组看着也便宜，但 stub 几乎没触发**——它省下来的不是截断，
  而是别的噪声，别把它当成「调小有效」的证据。
