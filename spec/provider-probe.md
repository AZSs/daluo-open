# 接入前探测（provider-probe）

> 状态：**accepted（本片落地）**。来源条目：`TODO.md` 的 `G7-10`（`E§1.2(api/provider-probe.ts:26-70)`、`E§2#7`）。
> 上游参考：天枢 `src/api/provider-probe.ts`（下文逐条带 `file:line`；**参考注释里的话都自己复算过**）。

## Problem Statement

daluo 的「写配置前先探测」只有**一半**，而且这半是薄的 —— 实测（不是读注释）：

| 现状 | 位置 | 后果 |
|---|---|---|
| 「探测」= 只探 `GET {baseUrl}/models` | `packages/core/src/llm/client.ts:295-322`（`listModels`）；`/provider/test` 的实现在 `packages/server/src/server.ts:2536-2565`（另有三处消费方：`/models` 目录 `:904`、`/session-model` 成员资格 `:1836`、探针 `probe.ts:130`——**前两处不是探测**，它们只消费清单，失败各自降级） | **「列得出模型」≠「这把 key 能出话」**：网关/聚合站可以公开列模型而 key 无额度/未开通；型号名写错也照样列得出来（清单可能几百条）。用户点「测试连接」拿到「通」，保存后第一次真跑才发现不通 |
| 无最小补全 | 本片之前，请求体里的 `max_tokens` 全仓 0 命中（`G7-03` 刚补上能力位，尚无此消费方） | 上面的「≠」没有被任何探测回答 |
| 无视觉**真测** | 全仓 `src/` 里 `iVBORw0KGgo` / `data:image/png;base64` **0 命中**（只有测试里有个 1×1 的桩） | ⚠️ 更正一处我自己的错觉：本仓**有**视觉能力位（`packages/core/src/session/user-config.ts:35,65` 的 `vision?: boolean` → `LlmClient.supportsVision`（`client.ts:220`）→ CLI 编成 `DALUO_LLM_VISION_MODELS`，`packages/cli/src/user-config.ts:118`）。但那是**产品请求带不带图**的**声明**（fail-closed，`env.ts:36-51`）；「这个型号**真**读得懂图吗」只有**真打一次**才知道 ⇒ **声明写错**（勾了不会看图、或没勾其实会看）要到真用图时才暴露，且两种错法都烧钱 |
| 404 无路径人话 | `packages/core/src/llm/error-classify.ts:143`：404 落 `fatal`，无任何指引 | `baseUrl` 少写 `/v1` 是接入期最常见的错，用户只拿到一个状态码 |

**同一片顺手实测出来的两处缺陷**（都不是本片引入的，详见 §边界）：

- `packages/server/src/server.ts:2382` 起有一段 `/provider/test` 的**死代码**（复制品）。
- `packages/server/test/ui.test.ts` 里「★ 测连通」那条用例被**逐字复制了 4 份**。

## 参考语义（天枢 `src/api/provider-probe.ts`）

`probeProvider()` 在**任何东西写进配置之前**验证候选端点，三步（`provider-probe.ts:406-452`）：

1. `GET /models` → 型号清单；**超时/404 降级、不致命**（`:220-251`，错误进 `errors[]`）。
2. **一次最小补全**（`:296-352`）：`max_tokens: 8` + `"hi"` + `stream: true` ⇒ 证明「这条线真能出话」。
   三种观察：
   - **非 SSE 200** ⇒ 报告「it may not support streaming, or the base URL is wrong (missing "/v1"?)」(`:326-333`)；
   - 线协议里出现 `reasoning_content` ⇒ `hints.reasoningSplit`（`:334-335`）；
   - 401/403/404 + 配额关键词分级成人话（`classifyHttpError`，`:124-136`：quota/`FreeTierOnly`/`arrearage` 认成「key 有效但额度耗尽」）。
3. **视觉档真测**（`:300-305` + `:337-344`）：携带内置 **16×16 纯红方块 PNG**（`:26`）与真值文案（`:27`），
   问一句「描述这张图」；**回答文本与真值一并回报给人眼核对，不做字符串自动判分**（`:22-25` 的注释直接写明这条态度）。

型号选取（`:424-432`）：建议型号在清单里 ⇒ 用它；否则按别名表的视觉档标记挑；再否则取 `models[0]`。
整套探测**可跳过**（`--no-probe` / UI skip）：它花用户的 token，所以没有一步是强制的（`:12-13`）。

## Solution（daluo 口径）

**1. 探针是一段纯函数式的编排，不新开网络面。**
`probeProvider(llm: LlmClient, options) → Promise<ProviderProbeReport>`，只走 `LlmClient` 的公开面
（`withConfig` / `listModels` / `completeStream`）——**理由照抄本仓既有态度**：`client.ts:289-290`
「目录与调用走同一条路，不给 UI 单开一条网络面」。超时用 `AbortController` + `signal`，不新增 fetch 接缝
（测试沿用既有的「构造 `LlmClient` 时注入假 fetch」范式，见 `packages/server/test/provider-models.test.ts:40-42`）。

**落在哪**：`packages/core/src/llm/probe.ts`，经 `packages/core/src/internal.ts` 的 `export * from './llm/probe.ts'`
对 `server` 可见。**刻意不进 `@daluo/core` 公开面**（内部接缝；不进 `internal.ts` 的公开面快照 ⇒ 不触
`api-surface.test.ts`）。连带导出三个常量（`VISION_PROBE_IMAGE_DATA_URI` / `VISION_PROBE_GROUND_TRUTH` /
`VISION_PROBE_PROMPT`）——消费方（页面）与判据**共用同一个真源**，避免「文档里一张图、代码里另一张」。
命名走本仓既有域前缀先例（`DiagnosticsProbeOptions` ⇒ `ProviderProbeOptions` / `ProviderProbeReport`），
不用泛名 `ProbeOptions`——`internal.ts` 是 `export *` 桶，泛名会撞。

**2. 报告只收有消费方的字段**（本地唯一消费方 = `POST /provider/test` + 设置页）：

```ts
interface ProviderProbeReport {
  models: string[]        // 清单（失败为空数组）
  modelsOk: boolean       // 清单这一步成不成
  completionOk: boolean   // 最小补全成不成 —— 「这把 key 真能出话」的答案
  probedModel?: string    // 实际探的型号（选取见下）
  latencyMs?: number      // 首字延迟
  visionTested?: boolean  // 内置图是否真带上了
  visionAnswer?: string   // 仅**成功**时携带：失败不展示模型输出（参考 :448-449 同款）
  visionGroundTruth?: string
  errors: string[]        // 逐条人话；全成功时为空
}
```

**3. 型号选取**：`options.model` > 清单第一个；都没有 ⇒ **跳过补全并如实报原因**
（参考 `:433-436` 同款）。

**`vision` 为什么仍由调用方显式给**——这里更正一处我最初写错的判断。本仓**不是**没有视觉能力位：
`models[].vision` / 提供方级 `vision`（`user-config.ts:35,65`）经 `LlmClient.supportsVision`（`client.ts:220`）
驱动**产品请求**要不要带图（fail-closed：没声明就不发图）。但两者**用途不同**：

| | 能力位（已有） | 探测的 `vision`（本片） |
|---|---|---|
| 回答 | 「产品请求**该不该**带图」 | 「这个型号**到底**读不读得懂图」 |
| 性质 | 用户的**声明**（权限级，写错就静默跑偏） | 一次**实测**（结论来自上游的答复） |
| 错了会怎样 | fail-closed 只是不发图（安全但可能白丢能力）/ 勾错就烧钱 | 把声明与实测摆在一起，让人看见 |

所以探测**故意不查 `supportsVision`**：查了就变成「声明说什么就测什么」，恰恰测不出声明写错这件事。
**已声明为视觉档的型号不该被探测跳过——那正是最该验的**。（`G7-19`「模型能力卡」是把能力**推出来**，
是另一个方向；本片不碰。）

**4. 视觉真测的内置图逐字取参考实现的那张**（`provider-probe.ts:26`）。**本片独立解码复算过**：

```
79 字节 PNG · IHDR 16×16 · bit_depth 8 · color_type 2（真彩 RGB）· 非隔行
解压后 784 字节 = (16×3+1)×16 ✓ · 全部像素值集合 = {(255,0,0)} ⇒ 确为纯红
```

真值文案随报告回给页面（`:27` 的「一张 16×16 像素的纯红色正方形图片」），**做的是「人眼核对」这件事本身**，
不是自动判分：模型答「一片红色」与答「看不清」在字符串上没法可靠区分，判分器只会变成噪音源。

**5. 诊断：阶段名 + provider 的原话 + 仅 404 的路径人话；不引入分类维度。**
报告里每条错 = 阶段名（`列模型失败` / `最小补全失败`）+ **provider 的原话**（`LlmHttpError.message` 自带状态码与
响应体前 200 字）+ （仅当 `LlmHttpError` 且 `status === 404`）「路径可能不对：`baseUrl` 是不是少了 `/v1`?」；
自己到点的那步说「超时（Xms 到点）」，与外来 abort 可区分（**自己的截止时间不许被说成「被打断」**）。
**不调用 `classifyLlmError`、分类表一个类都不加**：那张表的类别是给**机器**消费方（重试 / 等多久 / 换模型）
与终端 hint 用的（`error-classify.ts:4-9` 的闭集口径），而设置页要回答的是「哪一步失败、上游原话是什么、
是不是路径写错了」——**原话本身就回答了「为什么不通」**（这条态度是本仓既有判据的原话，见 `client.ts:303-305`）。
也不重复 `cli/src/errors.ts` 的 hint 文案：受众不同（终端那侧指向 env 变量名与 `daluo config`，
设置页这侧指向表单字段），共享的只是「不吞原话」这条态度。

**6. 消费方一：`POST /provider/test` 升级。**
响应从 `{ok, models: number, ms, baseUrl, error?}` 换成报告（`ok = modelsOk && completionOk`）+ `baseUrl` / `ms`。
**破坏性变更，不留兼容字段**（本仓允许，且这里有据可依：`ok` 语义变严正是本片的目的 ——
「列得出模型但出不了话」以前算「通」，那正是要修的错）。三条既有纪律原样保留：
**不通也回 200**（「通不通」是结果不是 HTTP 错误）、**provider 的原话原样转出**、非法 `baseUrl` 先 400、
无 cookie 401（`spec/web-ui.md:1132-1135` + `ui.test.ts` 既有断言）。

**7. 消费方二：设置页**（`packages/server/src/ui/page.js`）：
- 「测试连接」结果按报告**分解**显示（`清单 N 个 · 补全通/不通 + 型号 · 视觉：「模型原话」/ 真值「…」 · Xms`，
  失败时追加 `原话：…`），不再压成一句「通/不通」——`ok=false` 时人也得知道**是哪一步**不通过；
- **每模型行加一个「视觉真测」行内动作**（`pvModelRow`，`page.js:3892-3973`）——型号**显式**来自那一行
  （`{ model: m.name, vision: true }`），**草稿（未保存）也能测**。body 的另外半随提供方状态走：
  已保存的条目发 `{id, model, vision}`（服务端用**存着的那把 key**——表单里那把是空串，代表「不改动」），
  草稿发 `{baseUrl, apiKey?, model, vision}`。这样「给哪个型号做视觉真测」由**点哪一行**决定，不靠猜、不靠排序；
- 行内动作带一个空名守卫（`先给这个模型起个名再测`）：型号名是这一行的**身份**，空名测了也不知道测的是谁。

**8. 不加 `skipCompletion` 开关。** 参考有 `--no-probe` / UI skip，因为它的探测会挂在自动引导路径上；
daluo 这一片唯一的入口是**用户显式点的按钮** ⇒ 没有「自动探测」需要跳过（选项没有消费方就是装饰）。

## 边界（如实记）

- **「非 SSE 200」的口径与参考相反，这里正面登记。** 参考把它当**诊断信号**（`:326-333` 判失败并给 `/v1` 指引）；
  daluo 把它当**既有容错路径**：`client.ts:386-423` 明确「有的上游/网关不认 `stream`，照样回 200 + 普通 JSON」，
  于是**退回按非流式解析**让用户照样拿到回复 —— 而且这条**有判据钉着**（2026-09-19 由「全空就抛错」兜底照出来的）。
  照抄参考会让同一现象在本仓出现**两种口径**（探测说「这就是缺 /v1」，传输层说「这很正常」）。
  ⇒ 本片**不判失败**：非 SSE 200 的补全**算成功**，`/v1` 指引只挂在 **404** 上（那才是路径错的真信号）。
  代价如实记：网关「既不认 stream 又确实不是这个路径」的复合错，本片只给一个结论（补全成功）。
- **404 的人话不进 `error-classify.ts`**：理由见 Solution 5（该表的闭集是机器消费方）。
- **`reasoningSplit` hint 不做**：本仓 `reasoning_content` 是**线协议字段**，进了 `onDelta` 但不进事件日志
  （`client.ts:61` 的注释：「非会话真相」）⇒ 没有消费方。重启条件：`G7-19` 模型能力卡落地、界面真的要展示
  「这条线会另发思维链」时。
- **清单失败不致命**（降级、不抛）：一个 provider 取不到清单，不该让「有没有 key / 能不能出话」这个答案也丢掉
  ——这正是参考 `:6` 的「degrade, not fail」。
- **`server.ts:2382` 的死代码**：那段 `/provider/test` 内联处置块位于**路由声明 `path: '/provider'`（`server.ts:2347`）**
  的 `run` 里，而路由匹配是**按段精确匹配**（`routes.ts:126-149`：段数必须相同；`/provider` 1 段、`/provider/test` 2 段
  ⇒ 那段永远不会执行）。判定依据是**读路由表实现 + 审计脚本**（`/tmp/audit-dup.mjs`，全文件扫「路由 path vs 内联
  `url.pathname` 守卫」），且**活块与死块逐字相同**（改写脚本 `/tmp/edit-server-g710.mjs` 交叉验证过）。
  **本片不删它**：`server.ts` 全仓有 **53 处 `file:line` 引用**（含 `spec/run-registry.md:144` 引 `:2570`、
  `spec/web-errors.md:34` 引四处 405），删掉 `2381-2410` 这 30 行会让其后**所有**引用位移 ⇒ 本片改走
  **零位移**编辑（`git diff --stat` = `12 insertions(+), 12 deletions(-)`，文件行数一字不变）。
  死代码清理**另开一片**（连同下面审计出的另外 4 处一起做，那时再做一次全仓行号回填）。
  审计同批还查出另外 4 处同类死块（`/sessions/rename`、`/sessions/archive`、`/sessions/delete` 之间的互相复制），
  **不在本片射程**（属会话操作那组路由）⇒ 登记在归档与交付说明里，不动。
- **`ui.test.ts` 那条 4 份重复用例**：`7485850`（「提供方从单条连接升级为列表」）引入，改前是 **1 条**、改后 **4 条逐字相同**。
  已用「改动前后 `it('…')` 标题集合差」核实**没有覆盖丢失**（差集里那 2 条只是**改名**：
  `★ 提供方连接：/provider read 永不回密钥…` → `★ 提供方列表：增/改/删/设为当前…`、`★ 热替换（决策 43）` → `（决策 43/44）`，
  两条新标题都在盘上）。本片必须改这条用例的断言（响应形状变了）⇒ **顺手把 4 份收成 1 份**（按新报告形状重写），
  再加 2 条**接线**判据（①通/型号优先级/视觉真测 ②已保存条目的型号选取）⇒ 该文件 **65 条 → 64 条**、
  `★ 测连通` 标题 **4 → 3**（都是实测数出来的：`grep -cE "^[[:space:]]+it\("` + 实跑读数）。
  去重靠**带断言的脚本**（`/tmp/edit-uitest-g710.mjs`：先核「那 36 行块在区间里恰好出现 4 次」
  且「整段在文件里唯一」再改）——重复块没法用唯一锚点定位，手数会错。

## Testing Decisions

`packages/core/test/llm/probe.test.ts`（探针本体，走真 `LlmClient` + 注入的假 fetch，抓 `JSON.parse(init.body)` 看请求体）：

- ★ 最小补全真的发 `max_tokens: 8` + `"hi"` + `stream: true`（**`G7-03` 的 `maxTokens` 在这里被真消费**）
- ★ 视觉真测：`vision: true` 时请求体里带**那张 16×16 纯红 PNG**（data URI 逐字比对）与描述指令
- ★ 没给 `vision` 时**不许**带图（阴性对照：不猜型号是不是视觉档）
- ★ 非 SSE 200 ⇒ **算成功**（钉住 §边界 那条与参考相反的口径，防止后来者「顺手照抄参考」改回去）
- ★ 404 ⇒ 报告里有人话路径指引；401 ⇒ 转出 provider 原话（不美化）
- ★ 清单失败降级：`modelsOk=false` 但补全照样跑、`completionOk` 独立成立
- ★ 没型号 ⇒ 跳过补全 + 如实报原因（不静默）
- ★ 失败不带 `visionAnswer`（不给「没成功也算看到了」留口子）

`packages/server/test/ui.test.ts`（**路由接线**——探针本体由上面那个文件钉，这里只证明接线没走偏）：

- ★ 不通：`ok:false` + `modelsOk:false`，`errors[]` 里**照转 provider 原话**（`invalid api key` / `401`），
  且「清单失败」与「没型号可探」各成一条（≥2，不合并、不吞）；非法 `baseUrl` → 400、无 cookie → 401（原样保留）
- ★ **清单 + 一次最小补全都成了才算「通」**（钉住 `ok = modelsOk && completionOk`——只列得出模型不算通）；
  型号优先级在**服务端**成立（点名盖过清单第一个）；真发出去的体带 `max_tokens: 8` + `"hi"`
- ★ `vision: true` 透传：请求体带内置图（`data:image/png;base64,`）、`max_tokens` 放宽到 100，
  报告回真值（含 `16×16`）供人眼核对
- ★ **已保存条目的型号选取**（这才是设置页的真实路径：`pvTest` 对已保存行发 `{id}` ⇒ 服务端去存储里解析）：
  **声明的**型号 > **首个启用**的（跳过 `enabled:false` 那条）> 点名的盖过前者；
  且打的是这条提供方自己的地址、用的是**存着的那把 key**（表单里那把是空串 = 「不改动」——
  把它当成「没有」就会让探测失败而配置其实是对的）
- 桩刻意回**非 SSE 的 200** ⇒ 顺带在路由层再钉一次「既有容错路径算成功」
- ★ **「只有一半成」= 不通**（清单成了、补全没成 ⇒ `ok:false`）：这条是**变异逼出来的**。
  首版判据只测「两半都成」（`ok:true`）与「清单就失败」（`ok:false`）⇒ 变异 M8 把 `ok` 退回
  `report.modelsOk` 后**存活（0 红）**——成功用例里两半都真，区分不出来。补上这条后 M8 才真红。
  教训：**`A && B` 这类合取，判据必须覆盖「A 真 B 假」那一格**，否则等于没钉。

`packages/server/test/ui-dsh-metrics.test.ts`：结构断言从「通/不通一句文案」改成**分解显示**的四段
（清单几个 / 补全哪个型号 / 视觉原话 vs 真值 / 原话照转）+ 每模型行有视觉真测入口（`{ model: m.name, vision: true }`）。

## Out of Scope

- **能力位与探测的联动**（`G7-19`「模型能力卡 + 从工具调用序列反推任务类型 + 路由指标」，现状：无）：
  本片 `vision` 由调用方显式给，**且故意不读 `supportsVision`**（理由见 Solution 3——读了就变成
  「声明说什么就测什么」，恰恰测不出声明写错）。重启条件：能力**推导**（不是用户声明）落地后，
  可让探测把「用户声明 / 实测结论 / 推导结论」三者并排摆出来。
- **并发一致性打分（conformance scorecard）**（`G7-11`，与 `G7-10` 同源 `E§1.2`/`E§2#7`）：本片只做「探通不探通」，
  不做「多家行为对齐打分」。
- **DashScope 原生模型清单形态 + 端点自报规格元数据物化**（参考 `:144-213`、`:459-477`）：daluo 无
  `modelInfos` 的消费方（`compactBudgetForModel` 读的是**用户声明**的窗口）。重启条件：`G7-19`/`G7-24`（模型目录元数据）。
- **CLI 交互式探测**（`ensureCredentials()` 保存前先测）：本片消费方是设置页；CLI 那侧要动 TTY 流程与引导判据，
  另开一片。重启条件：用户报「CLI 配完才发现不通」。
- **`G7-21`/`G7-22` 的定价与成本**：与本片无关（那是 token 计量那条线）。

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
