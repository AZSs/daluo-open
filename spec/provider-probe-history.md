# provider-probe.md 的演进记录（2026-11 从 `spec/provider-probe.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

## 演进


- **2026-09-28 立案并落（`G7-10`）**：勘察实测出三件事——①「测试连接」只探 `GET {baseUrl}/models`
  （`client.ts:295-322`，活消费方 `server.ts` 的 `/provider/test`）⇒ **「列得出模型」≠「这把 key 能出话」**
  （网关可以公开列模型而 key 无额度；型号名写错也照样列得出来）；②全仓 `src/` 里 `iVBORw0KGgo` /
  `data:image/png;base64` **0 命中**（只有测试里一个 1×1 的桩）⇒「这个模型能不能看图」只能靠猜；
  ③`/v1?` 路径指引 **0 命中** ⇒ baseUrl 写错只拿到裸 404。收口：core 新增纯编排探针
  `packages/core/src/llm/probe.ts`（清单 → `max_tokens: 8` 最小补全 → 可选视觉真测），
  `POST /provider/test` 升级为**三步报告**（响应**破坏性变更**），设置页改为**分解显示**且每个模型行
  多一个「视觉真测」入口。
- **内置图逐字取参考那张**（`天枢 Tianshu-harness/src/api/provider-probe.ts`），并**独立解码复算**过才敢用：
  79 字节 PNG / IHDR `16×16` / 位深 8 / 色彩类型 2（真彩）/ 非隔行；解压后 784 字节 = `(16×3+1)×16` ✓；
  像素集合恰为 `{(255,0,0)}` ⇒ 确为**纯红**（不是「照抄一串 base64 然后假装它是红图」）。
- **两处与参考刻意不同/相反的口径已正面登记**（见 §边界）：非 SSE 200 **算成功**（本仓既有容错路径
  `client.ts:386-423` 本来就有判据钉着）、404 人话**不进** `error-classify.ts`（闭集只收有机器消费方的）。
- **判据**：`core/test/llm/probe.test.ts` **13 条**（先红 `Test Files 1 failed (1)` / `Tests no tests`
  → 实现后 13/13 绿）+ `ui.test.ts` 把那条 **4 份逐字重复**用例收成 1 份并按新报告形状重写 + 加 2 条接线判据
  （**65 → 64 条**，实测）+ `ui-dsh-metrics.test.ts` 结构断言改成四段分解（170/170 绿）。
- **变异 10 条（kill matrix 实测，脚本 `.scratch/g7-10-2026-09-28/kill-matrix.mjs`）**：
  **M8 首版存活** —— 把路由的 `ok = modelsOk && completionOk` 退回 `modelsOk` 后**一条都不红**（成功用例里
  两半都真，判据区分不出来）⇒ 补「只有一半成 ⇒ 不通」判据后 M8 才真红；其余 9 条首轮即真红。
  这条教训写进 Testing Decisions 了：**合取式判定必须覆盖「A 真 B 假」那一格**。
- **邻近面 16 文件 184 条全绿**；五个静态闸（typecheck / erasable / completeness / templates / site）rc 全 0；
  全量 `12 failed | 3519 passed | 8 skipped (3539)` —— 与 HEAD 基线（`0105ded`，worktree 对照）逐文件比过：
  **7 条 seatbelt 嵌套环境项**（`sandbox-availability` / `sandbox-c4` / `tools/sandbox`，签名
  `7 failed | 25 passed | 1 skipped`）+ **`server.test.ts` 那条 404 前置 race** 基线同红同断言（非本片回归）；
  另 5 处（`exit-code-e2e` / `page.test.ts` / `sse-parked-abort` / `turn-heartbeat-wiring` /
  `verify-budget-e2e`）**单跑全绿**（5 文件 17 条）⇒ 负载抖动与撞 broker，非回归。交付时已逐条点明。
- **零位移**：`server.ts` **12 insertions(+) / 12 deletions(−)**（import 1/1 + 活块 11/11，文件行数一字不变）
  —— 它有 **53 处 `file:line` 引用**，动一行就废一片。
- **顺带实测出的两处缺陷**（不在本片射程，登记待另开一片）：`server.ts:2382` 起有一段 `/provider/test`
  **死代码**（路由 `path: '/provider'` 按段精确匹配 ⇒ 永不执行；且**与活块逐字相同**）；
  `ui.test.ts` 那条用例在 `7485850` 之后**4 份逐字重复**（无覆盖丢失，已核实）。

### 2026-10-21 补：本地运行时**已经接得上**，凭据 keyring 仍缺（`P1-26` 取证）

条目原话是「无法接本地运行时，凭据只有明文文件」（G#34；C§8.7）。取证后前半**不成立**：

- 提供方条目的 `baseUrl` 是**自由填**的字符串（`ProviderEntry.baseUrl`），LLM 客户端用**裸 `fetch`**
  发请求——SSRF 闸（`net/ssrf.ts` 的 `localhost` / 私网禁令）只挂在 **`web_fetch`** 这一条路上
  （`net/fetch.ts` → `fetchPublicText`），**不管 LLM 出站**。所以 `baseUrl: http://localhost:11434/v1`
  （Ollama 的 OpenAI 兼容面）与 `http://localhost:1234/v1`（LM Studio）**手填即可用**。
  这条分界是对的：SSRF 防的是「模型让工具去访问内网」，而 baseUrl 是**用户亲手写的配置**，
  不是模型可控的 URL。
- 前半剩下的真缺口只是**发现**（自动探测本机常见端口并列表），那是 UX 增量而非能力缺口；
  本项目没有「自动发现本地模型」的需求信号，**不做**。重估条件：真出现「用户反复问怎么接本地模型」
  的现场，再在设置页加一个探测按钮（探测结果仍要人确认才落配置）。

后半（**凭据只落明文**）是事实，但风险面要写准：文件已经是 `0600`（实测 `-rw-------`），
风险是**同用户下的其它进程**与**备份/云同步**。keyring（macOS `security` / Linux `secret-tool`）
能关掉这两条，代价是：无头环境（CI、SSH 无 session）取不到 ⇒ 必须保留明文降级，
于是「凭据到底存在哪」变成两态、迁移与诊断都多一条分支。
**当前不做**：0600 已挡住最主要的「别的用户读」，而 keyring 的收益依赖「同用户进程互不设防」
这个本仓并不成立的前提（同用户进程本来就能读 `~/.config/daluo/config.json` 之外的太多东西）。
**重估条件**：真出现「配置目录被纳入同步/备份」的实测（例如用户把 dotfiles 仓指向它），
或出现「多用户共享主机」的部署形态 —— 那时 keyring 从「可选优化」变成「必须」。
