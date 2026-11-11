# llm-transport.md 的演进记录（2026-11 从 `spec/llm-transport.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

## 演进：`DALUO_LLM_CONTEXT_WINDOW_TOKENS`——上下文窗口由客户声明（2026-09-15 用户裁定）


**为什么放在 provider 配置里**：上下文窗口是**模型/提供商的属性**（换 provider / 换模型就变），
所以它和三键（BASE_URL / API_KEY / MODEL）是同一类东西，应当**在配置提供商时一起声明**，
而不是由产品猜一个值。可选旋钮模式沿用 `DALUO_LLM_TIMEOUT_MS`（同样的 zod 可选字段 + `.transform`）。

- 未声明：`LlmConfig` **不含** `contextWindowTokens` 键（保持 v1 三键契约，既有 `toEqual` 不破）；
  消费方（压缩预算）自行回落到保守兜底（见 `spec/compaction.md`）。
- 非法（0 / 非数字）：zod **fail loud**（沿用三键口径）。
- 存储链：与三键同链（`process.env > 用户配置 > 项目 .env`）；`daluo config` 会问它（可留空）。

**动机（真跑事故，详见 `spec/compaction.md` 活锁改判节）**：旧产品默认窗口 64k 使压缩触发阈值只有 31k，
一个「读本仓源码写长文档」的任务每轮都压缩、91% 的读取是重复读，200 轮跑满预算而写文件 0 次。

## 演进3：提示词前缀缓存（KV cache）——「前缀字节稳定 + 增量追加」（2026-09-21）


> **显式断点（2026-10-14，`G1-03`）**：上面那张实测表里，`claude-opus-4-6` 是**唯一 0 命中**的一家，
> 原因写在表下 —— *「Anthropic 的 0 不是不支持，是没人打断点」*。本片把断点做出来：
>
> - **只在要断点的路线上挂**（`DALUO_LLM_CACHE_BREAKPOINTS=1`，**缺省关**）：DeepSeek / OpenAI 系是自动前缀缓存，
>   对它们插 `cache_control` **没有收益**（spec 原话「别把断点式当通用解」）；在 `G7-01`/`G7-02`（路由能力声明矩阵）
>   落地前，声明只有「用户显式开」这一种形态。
> - **只挂一个、且挂在最后一条有正文的 user/assistant 消息上**（KV 理由）：断点语义是「**到此为止**整段前缀可缓存」，
>   放在增长点的尾部 ⇒ 下一轮的长前缀命中上一轮写下的那一段；**放多个**只会增加写放大与失效面，没有额外读收益。
>   **尾巴是 `tool` 消息时往回找**：`tool` role 的 content 在 OpenAI 形状里是纯字符串，改成内容块数组是**不合法请求**。
> - **低于最小可缓存前缀（1024 token）不挂**（挂了只是白挂字段）；本仓静态 system + 工具面通常远超它。
> - **它只是线上形状**：装饰只作用于**发出去的那一份**，**不进指纹、不进日志、不进 fold**（否则每轮指纹都变，
>   断裂归因会天天报假阳）。判据直接钉「日志里一个 `cache_control` 都没有」。
> - **边界（如实记，实测形态）**：标记随尾部移动 ⇒ **上一轮被标记的那条消息会从内容块数组退回字符串**。
>   Anthropic 把 `"s"` 与 `[{type:text,text:"s"}]` 视为**同一内容**（断点字段不进缓存键），故前缀语义不变；
>   **但若某个网关按原始 JSON 哈希**，这条就会破坏前缀。**触发条件**：实测命中率下降且归因指向那条消息。
>   本仓的 E2E 判据按「**去掉标记 + 单文本块归一成字符串**」后比前缀（判据本身也把这个假设写在注释里）。
> - 判据：`core/test/llm/cache-breakpoint.test.ts` 5 条 + `core/test/agent/cache-breakpoint-e2e.test.ts` 3 条
>   （开 ⇒ 恰好一个 + 日志里零个 / 关 ⇒ 零个 / 移动的标记不弄坏前缀）。

**为什么单独立一节**：这件事**只有一条杠杆**——provider 的前缀缓存按**逐 token 前缀**匹配，
于是「省不省」几乎全由**客户端怎么组织请求**决定，而它此前在 daluo **没有任何判据**（架构上是对的，
但没人钉住 ⇒ 任何「就地改历史」的改动都能悄悄把它弄坏）。上游把它做成成文规则 + 活体判据
（dsh `core/agent-loop/README.md:158-160` 的 KV Cache 规则、`tests/request-cache.e2e.ts` 拿真 key 断言
「第一条之后每次请求 `cacheReadTokens > 0`」；codex 走另一条路，见下）。

**本仓实测**（2026-09-21，被测网关 `/v1` → `deepseek-v4-flash`；探针脚本见 TODO）：

| 场景 | prompt | cached |
|---|---|---|
| **前缀中间改一个词** | 769 | **0**（就地改前缀 = 全失效） |
| daluo 真跑一次工具往返（第 2 轮） | 15055 | **14848**（98.6%） |
| 同前缀 + 尾部追加，前缀 **7.2k token** | 7252 | **7040**（97.1%） |
| 同前缀 + 尾部追加，前缀 **28.8k token** | 28852 | **28672**（99.4%） |
| 同前缀 + 尾部追加，前缀 **760 token** | 768 | 512（67%） |

**命中率随前缀规模收敛（这条要记住，别被短 prompt 骗）**：命中按**缓存块**对齐（512 = 64×8）
且**尾部本来就新**——这两项在短 prompt 上占比极高（760 token ⇒ 67%），
在真实会话规模上只是零头（7.2k ⇒ 97%；28.8k ⇒ 99.4%）。**「67%」不是 provider 弱，是 prompt 太短。**

**跨模型实测（2026-09-21，同一探针；前缀约 6–7k token ⇒ 已越过块对齐与最小可缓存长度）**：

| 模型 | ① 冷启动 | ② 同前缀+追加 | ③ 再追加 | 该家有没有前缀缓存 |
|---|---|---|---|---|
| `deepseek-v4-flash` | 0/6024 | **5888/6032（98%）** | 5888/6040（97%） | 有 |
| `deepseek-v4-pro` | 0/6077 | **6016/6085（99%）** | 6016/6093（99%） | 有 |
| `MiniMax-M3` | 128/5645 | **5644/5660（100%）** | 5659/5675（100%） | 有，很积极 |
| `gpt-5` | 0/7570 | **7552/7584（100%）** | 7552/7598（99%） | 有（自动、≥1024 对齐） |
| `glm-5.2` | 0/6268 | **0/6276** | **6144/6284（98%）** | **有**：② 还没命中、③ 命中 ⇒ **写入有预热延迟** |
| `kimi-k3` | 无字段 | **5888/6128（96%）** | 5888/6166（95%） | 有（首轮字段缺失，从第 2 轮起有） |
| `qwen3.6-max-preview` | 无字段 | 无字段 | 无字段 | **不可观测**（连字段都不给） |
| `claude-opus-4-6` | 0/10952 | **0** | **0** | **一条不命中**（11k 也不给 ⇒ Anthropic 要显式 `cache_control`，没人打） |

⇒ 三条推论：①**「别改前缀」这条纪律在支持缓存的各家上都能兑现**（DeepSeek 系 / MiniMax / gpt-5 / GLM / kimi）；
②**只有 qwen 是"不可观测"**（无字段）——**不是"不支持"，是我们看不到**；
③**Anthropic 的 0 不是"不支持"，是没人打断点**——把上文「显式断点」那条从文档说法变成**本链路实测**。
**记账更正（同日）**：本表第一版用的是 **760 token 的短前缀**，据此得出「GLM 有字段但零命中 ⇒ 纪律白搭」
与「kimi 不可观测」——**两条都错**（短前缀的块对齐假象 + kimi 当时 429 限流）；
长前缀重测后 GLM/kimi 都命中 96–98%。教训与上面那条同源：**报命中率必须同时报前缀规模**。
**因此「注入进日志」（`spec/system-prompt.md` 决策 7）的收益只在前三家兑现**，优先级按"主力用哪家"定；
本仓主力是 `deepseek-v4-flash` ⇒ 做。

⇒ 网关**透传** DeepSeek 的缓存指标（`prompt_tokens_details.cached_tokens` 与 `prompt_cache_hit_tokens`），
`cachedTokens` 这条观测面在真实链路上有信号（`cli/src/usage.ts` 已打 `cache N (%)`、网页侧画命中率）。

**规则（谁动了这几样，命中就断）**：
1. **静态 system 必须逐字节稳定**（会话内）。daluo 已有的纪律正是为它：`task`/`extraSystem` 移出 system
   （`58a19d7`）、`date` 走动态块（`spec/system-prompt.md` 决策 2/6）、**项目规范文件**放静态前缀
   （工作区内不变 ⇒ 相容；中途改文件会让缓存从 system 那一段起失效，`prompt/system` 事件会多落一笔）。
2. **工具 schema 是前缀的一部分**：变了就从那里起全部失效 ⇒ 任何"另发一次请求"的辅助调用
   （压缩摘要等）要**照传同一份 tools**，否则前缀从 tools 那段就断。
   **现在它也留痕了**（2026-09-21）：`prompt/system` 事件多两个**可选**字段 `tools`（这次真发出去的
   **工具名清单**，顺序=发送顺序）与 `toolsFingerprint`（schema 全文指纹），只有内容或指纹**变了**
   才追加一条（`agent/request-step.ts`；该事件本身的来源见 `spec/web-ui.md` 决策 49）。补两件事：
   ①**审计**——"为什么这轮它没调 X"从前查不出来（日志里没有当轮的工具面）；
   ②**归因**——schema 一变 cache-read 就该下降，现在日志里能把那次下降与它对上。
   记的是 **plan-kick 收窄之后**的最终那一套（那才是真发出去的）。
3. **动态 context 块的位置要稳定**：daluo 每次把它注入成**独立的 user 消息**、定位「最后一个 user 消息之前」
   （`context-block.ts`）——在一个 turn 的工具循环内位置不动 ⇒ 前缀可复用；
   **跨用户轮**它会前移（上一次那处不再有块）⇒ 从块的位置起断一次（这是设计的固有代价，非 bug）。
4. **历史只能追加**：消息由纯函数从 append-only 事件日志 fold 出来（`to-llm.ts`），
   **压缩是唯一的例外**——它按设计重写历史头（`compaction/summary` 替换旧消息），前缀就此重置。
5. **派生历史冻结**（2026-09-21 补）：`foldToLlmMessages` 的返回**整体冻结**（数组 + 每条消息 +
   `content` 数组与其中的块 + `tool_calls` 数组与各项），就地改历史**当场抛**——把「不该就地改」变成
   「改不了」（上游 dsh 同款：`2026-07-05-reconstructable-requests.zh.md`「通过投影变异已记录的历史是
   不可表达的（会抛异常）」）。类型也如实收窄成 `readonly ChatMessage[]`——而 `tsc` 立刻证明
   **现有调用方没有一个在就地改它**（都靠拷贝/展开）。判据：`prefix-cache.test.ts` 的冻结那条；
   **变异**（去掉外层冻结）⇒ 那条红。

**压缩摘要复用暖前缀**（`session/compact-prompt.ts` + `request-step`）：摘要的输入是**整份历史**，
是会话里最贵的一段，而压缩恰在最贵时触发。旧写法（另拼 system + 把历史拍平成文本）**必然 0 命中**；
现在改成「**与主请求逐字节相同的消息序列 + 尾部一条指令**」（上游 dsh 同款做法），
且调用前**先注入 context 块**（否则前缀在块的位置就断——这条是实测出来的，不是想出来的）。
工具 schema 照传、靠指令约束不调用；真调了 ⇒ 拿不到正文 ⇒ 回落 `ruleSummary`。

**三条路子的差别（别照搬）**：DeepSeek 是**自动前缀缓存**（唯一杠杆 = 前缀稳定 + 块粒度 ~64 token）；
Anthropic 是**显式 `cache_control` 断点**（要标点）；OpenAI 是**自动（≥1024 token）+ 可选
`prompt_cache_key`**，而 codex 另走一条：用 Responses API 的 `previous_response_id` 把前缀**交给服务端持有**
（客户端只发增量 ⇒ 不需要客户端的 append-only 纪律）。⇒ **别把「断点式」当通用解**：对 DeepSeek 这类
自动缓存，插断点不会带来收益，能做的只有前缀稳定（这条也与「通用适配对 DeepSeek 提升不大」的观察一致）。

**判据**：`core/test/agent/prefix-cache.test.ts` 4 条（①日志 append ⇒ 消息序列 append；
②工具循环第 2 次请求以第 1 次为前缀 + 正向对照块在场；③摘要请求同 system/真消息/同 tools；
④摘要以前一次主请求为前缀）+ **活体** `prefix-cache.smoke.test.ts`（真 key 断言工具往返第二轮
`cachedTokens > 0`；无 key 自动 skip，不进 pre-commit）。
**变异验证**：①把摘要恢复成「另拼一份 prompt」⇒ ③ 两条红；②压缩后不补回 context 块 ⇒ ③ 红
（这条一开始**没红**——暴露出「压缩后丢块」没人管，补了判据才算覆盖）。

### 请求不变式检查：从日志独立重建再比对（**缺省关**，2026-09-21）

上面的判据都有一处共同的盲区：它们**全都是「按同一份内存态再算一遍」**（比对基准与被比对象同源）——
对「**状态本身被就地改过**」这类失效不敏感。而「就地改历史」正是把前缀缓存悄悄弄坏的那一类改动
（本文件的实测：前缀中间改一个词 ⇒ 命中 0），`to-llm.ts` 的 `freezeMessage` 只挡住一部分形状
（它冻的是 `foldToLlmMessages` 的**输出**；fold 态本身没冻——本机实证 `state.messages[0].content = …` 改得成）。

**机制**（对齐 dsh `packages/core/agent-loop/src/invariant.ts`；原则见 dsh
`.agents/notes/implemented/architecture/2026-07-05-reconstructable-requests.zh.md`「模型可见 ⟺ 已持久引用」）：
每次请求在**即将发出去的那一刻**，`EventLog.restore(log.file)` 拿一份**全新日志**、纯投影
（`foldToLlmMessages` + `planToolImages`）重建一遍，与**真发出去的那一份**逐条 `JSON.stringify` 比。
独立重建的输入只有**文件路径**（API 刻意不收 `EventLog` 实例）⇒「按内存态再算一遍」这种退化在类型上
就写不出来。模块：`packages/core/src/agent/request-invariant.ts`（`rebuildMessagesFromLog` /
`requestInvariantViolation`（纯函数，返回第一处差异的一句话）/ `assertRequestRebuildable`）。

**决策 7 之后这条比对是严格的**：动态上下文块现在也是日志里的 `context/injected` 事件，折出来就在重建
结果里 ⇒ **不需要剥掉它**（这是决策 7 的收益之一）。反过来，这条严格比对本身就是「块真的进了日志」的
活体判据——把块剥掉再比，判据当场报差异。

**比对点与失败形态**：`request.messages.slice(1)`（去掉静态 system——它不在 fold 投影里，走 `prompt/system`
事件）对重建结果比。**fail loud**（抛错 + 「第 N 条不一致」+ 两侧内容 + 日志路径），不静默记一笔；
位置在 request step 的 `try` **之外** ⇒ `on/error` 决策点吞不掉它（对齐 dsh 那条「防短路监听器把检查
静音」的 `prepend`）。「请求不可从日志重建」是硬信号（模型看到过日志解释不了的内容），降级成告警就等于没测。

**开关：`RunInput.invariants` + `StepContext.invariants`，缺省关**（宿主 `DALUO_INVARIANTS=1` 开；
CLI 五入口 + server 每 run 一行接线，**与 `toolResultsDir` 同款**；子运行继承）。
**为什么不做成挂在 `before/request` 的插件**（dsh 是插件形状）：①该决策点是**同步** waterfall
（`hooks/decision-points.ts:80`，返回 `PendingRequest` 而非 Promise），而独立重建是**异步 IO**——插件在
这一层做不了；②插件拿不到日志路径（`PendingRequest` 只有 `messages`/`model`）。
**为什么必须 opt-in**：一次检查 = 一次全量 JSONL IO（restore + 全量重放）/ 每请求，属 dev/测试用的
诊断开关，不做产品缺省（dsh 那边同样是「被选用时才装」）。

**判据**：`core/test/agent/request-invariant.test.ts` 9 条（①纯函数 4：相等 ⇒ `undefined` / 改一条 ⇒
「第 N 条不一致」+ 两侧内容 / 少一条、多一条 ⇒ 「条数不一致」且指明哪侧多出；②端到端：mock LLM 真跑
一轮工具往返 + 块已进日志 ⇒ **每次请求在飞出去的那一刻**用记录下来的真消息调 `assertRequestRebuildable`
必须通过；③接线读的是**文件**：第 1 轮发出去之后把磁盘上那条 user 消息**等长**改掉（内存态不动、
dev/ino/size 不变所以 append 的身份校验照过）⇒ 开关打开时第 2 轮出发前当场报差异、关着时无人察觉；
④就地改 fold 态 ⇒ 旧判据（同一份状态再算一遍）看不见、独立重建报差异，以及变异对照两条）。
**变异验证**（三个变异体逐个真跑）：M-A 纯函数恒返回 `undefined` ⇒ 8 红/9；M-B 把接线换成「按活跃内存态
再算一遍」⇒ **加 ③ 之前全绿**（这条如实记：该形状仍能对上「插件改写 messages」那种分叉），补 ③ 后 1 红；
M-C 接线整段不调 ⇒ 2 红。
**活体复验**（真 key，`DALUO_INVARIANTS=1` 跑真实产品链路 `daluo run`）：3 次工具往返 / 4 次请求
**全部通过**（无一条因不可重建而抛），日志里 `context/injected` ×1 —— 即这条判据在真链路上也是绿的，
不是只在 mock 下成立。

**用量口径：保守 + 可见（2026-09-21）**。`BudgetState.tokens` 仍是**全价**累计（输入 + 输出）——
不因缓存命中就放宽预算（宁可早停，也不赌 provider 的计费口径；上游 dsh 是把 cached 从 input 里扣掉的，
**我们不跟**，并把这条差异记在这）。另**单独累计** `promptTokens` / `cachedTokens`，**只在撞预算时**
把命中率写进那条终止说明（provider 没报就不编、命中 0 也不加）。理由：用户看到「token 用超了」时，
得知道其中有多少其实是缓存命中——否则很容易误判成真烧了钱。
判据：`agent/budget.test.ts` 两条（有数据附命中率 / 没数据一个字都不加）。

**最低优先级：会话中途的 system 变化改成「追加 in-history」**（dsh 的 `systemPromptUpdate: 'in-history'`）。
理由三条（基于上面那张实测表 + 触发场景清点）：
1. **触发场景里没有一个真受益**：切模型 ⇒ provider 的缓存按模型分桶（换了就全没）；切工作区 ⇒
   文件与历史全变，复用无意义；**工具/schema 变化** ⇒ dsh 规则自己写明「从首个被改 token 起失效」，
   而 schema 在 messages 之前，追加救不了。
2. **唯一真受益的是「项目规范文件被改」**（system 变、历史不变）——但规范是**要被执行**的东西：
   留住旧 system 再追加一段「已更新」，等于让规则出现两个版本，模型可能照旧的做。
   **规则的新鲜度 > 这点缓存**。
3. 实测代价明确（改前缀 ⇒ 命中 0），但它**不常触发**（规范文件很少在会话中途改）。
⇒ 不引入这套机制（它换来的是「规则含糊」这种更贵的代价）。将来若真出现「system 频繁小改 + 历史很长」
的场景，再照 dsh 那条做。

**跨 provider 的可移植性：哪一层通用、哪一层按家（2026-09-21）**

一句话：dsh 那套能拿到高命中，**一半靠纪律（通用），一半靠 DeepSeek 的协议容忍度（不可移植）**——
而 **dsh 自己就是这么分层的**：`systemPromptUpdate` 挂在 **model info** 上（`llm/llm/src/types.ts`），
DeepSeek 适配器在自家 catalog 里声明它（`llm-deepseek/src/config.ts`，且只接受 `'in-history'` 这一个值），
序列化器按它分支（`llm-deepseek/.../messages/serialize.ts:58`）；而 `agent-loop/README.md:160` 的表述是
**只有当 call 声明了 in-history 时**才把变更追加在缓存历史之后——**没声明的路由退化成「就地替换 + 接受一次全失效」**。
⇒ 它不是「一套通用缓存设计」，而是「通用纪律 + 按模型能力声明 + 退化路径」三件套。
（另：`in-history` 依赖 DeepSeek「system 消息可出现在 messages 任意位置、以后者为准」这条容忍度，
`llm/llm/src/types.ts:379-383` 原文写着——**不是所有家都有的性质**。）

| 层 | 内容 | 可移植性 |
|---|---|---|
| **纪律** | 追加式推进 / 不逐轮临时注入 / header 与工具 schema 稳定 / 历史冻结 / 注入进日志 | **通用**：任何做前缀缓存的 provider 都吃这一套（Anthropic 也得前缀稳定，否则断点白打） |
| **协议** | DeepSeek：中途 system 消息被当**生效提示词**（in-history）；Anthropic：system 在**顶层字段**（messages 里表达不了）⇒ 只能打**显式 `cache_control` 断点**；OpenAI 系：自动匹配，而 codex 另走服务端状态（`previous_response_id`，见 `codex-rs/rollout-trace/.../conversation.rs`） | **不可移植**：把 in-history 抄到别家只会无效或报错 |
| **记账** | DeepSeek 把 cache 折进 `prompt_tokens`（适配器要扣）；Anthropic 缓存**写加价**、读便宜、还有 TTL/scope | **按家适配**（dsh 自己就写了折算适配器） |

**Anthropic 侧的真实工作量（claudecode 实读）**：`getCacheControl({querySource})` 打在 system 块与
**工具 schema** 上；有一条「**每请求恰好一个 message 级断点**」的位置纪律；而且他们专门写了
`src/services/api/promptCacheBreakDetection.ts`——拿**带断点的 system 块哈希**去**检测断点何时失效**。
⇒ 那边是「**主动标断点 + 盯它有没有被打断**」，不是「别改前缀就行」：工作量与失效模式都不同。

**daluo 的取法（三层，不是一套）**：①**学纪律层**（三家的唯一共同点，纯收益）；
②协议层做成**能力声明**（缓存类型 = 自动/显式、观测字段名、是否支持中途 system、写费/TTL），
**不建「通用断点机器」**——我们只跑 OpenAI 兼容面，没有可插的断点；③真接 Anthropic 那天再按它的规则
加断点与**失效检测**（`promptCacheBreakDetection` 当教材）。
**这一层不抄**：in-history 抄进来在别的 provider 上无效或报错——这也正是「通用适配层对 DeepSeek 提升有限、
自家那套换家就废」两种偏法的分界。

## 演进：usage 解析单一来源 + 真 provider 载荷实测（2026-09-14）


- **单一来源**：`parseUsage(raw)`（`llm/client.ts`）把 provider 原始载荷映射为本仓命名
  （`prompt_tokens`→`promptTokens`、`prompt_tokens_details.cached_tokens`→`cachedTokens`、
  `completion_tokens_details.reasoning_tokens`→`reasoningTokens`）；**非流式与流式都走它**——
  此前两处各写一份映射，加字段必然漏一处。
- **缺省不伪造**：`raw` 里既无 `prompt_tokens` 也无 `completion_tokens` → 返回 `undefined`
  （不写 `{0,0}`）；`cached_tokens`/`reasoning_tokens` 缺失 → 该字段不写。理由见 `spec/session-event.md` 演进节。
- **实测（真 endpoint，原始载荷）**：非流式在 `usage` 里带 `prompt_tokens_details.cached_tokens` 与
  `completion_tokens_details.reasoning_tokens`；**流式不带 `stream_options.include_usage` 也带 usage**
  （末块）。故 daluo **不主动加** `stream_options`——没有证据表明本 endpoint 需要，改请求形态属无据改动。
  **OpenAI 官方端点在流式下需要 `stream_options.include_usage` 才会回 usage**：若将来换 provider 后
  发现流式没账，读侧 `daluo usage` 会显示「N 轮无 usage 记录」（`requests` 与 `withUsage` 分开报正是为此），
  届时按现场证据再加——不提前猜。

## 演进3：思考模式的 `reasoning_content` 未回传 → 上游 400（2026-09-15 真跑实测；**2026-09-16 已修**）


站点编排那次真跑里，第二次 `verify_work` 调用**启动即失败**，回包是 hub 的上游错误（原文）：

```
HTTP 400 {"error":{"type":"upstream_error","code":"upstream_error",
 "message":"The `reasoning_content` in the thinking mode must be passed back to the API.",
 "request_id":"req_8536a098e5425da2", ...}}
```

- **事实**：该 provider 在**思考模式**下要求把助手轮的 `reasoning_content` 回传到后续请求；
  我们目前不回传（`to-llm.ts` 只映射 `role` / `content` / `tool_calls`）。
- **未核实**：为什么**同一 run 里另外两次同路径调用是成功的**，只有这一次 400——
  可能是「该轮 assistant 消息的 reasoning 非空」「provider 对多轮工具回环的分轮校验」或 hub 侧差异。
  要定位必须先取到**失败请求体 vs 成功请求体**的对照；**在拿到对照之前不改契约**（见 `CLAUDE.md` 红线：
  SessionEvent 契约是基座第一块石头，加字段要先改 spec + 测试）。
- **方向（未拍板）**：① 助手轮保留并回传 `reasoning_content`（需在 `message/assistant` 上加**可选**字段）；
  ② 对该 provider 关闭思考模式；③ 把「需回传 reasoning」做成 provider 配置项。

### 复核与修法（2026-09-16）

**先取对照**（原案要求的）：用真实 provider 试了 **8 种请求形状**——单轮/两轮工具回环、结尾是 `tool` /
追加 `user`、带正文的工具轮、`content` 为空串、流式、带与不带 `reasoning_content`——**全部成功，
今天的路由复现不出来**。错误类型是 hub 的 `upstream_error`（上游校验），所以「只在那一次出现」
最可能是**上游侧差异**，不是我们的请求形状。

**既然复现不了，就不假装复现**：按 provider 的**错误原文**实现一个假 provider 当**回归样本**——
它在「历史里最后一条带 `tool_calls` 的 assistant 缺 `reasoning_content`」时回 400 + 那句原文。
当前代码下这个样本**红**（与事故同一失败模式），修完**绿**（`packages/core/test/agent/thinking-roundtrip.test.ts`）。

**修法**：运行内保留上一轮（带工具调用那一轮）的 `reasoning_content`，构造下一个请求时把它挂回**最后一条**
带 `tool_calls` 的 assistant 消息（`to-llm.ts` 的纯函数 `attachReasoningToLastToolTurn`，在决策点之后挂——
plugin 可能整段重写消息）。三条边界写清楚：

- **落日志**（同日二次修订）：思维链作为 `message/assistant.content` 里的一个**新分片** `{type:'reasoning', text}`
  （联合类型**扩大而非破坏**）——Q1 因此改判，理由与代价见上面那段引用。落日志让**续跑**也能回传，
  也让 Web 端**刷新后仍能翻到**当时的思考。
- **回传只挂给带工具调用的助手轮**：`to-llm` 从日志里取该消息自己的 reasoning 分片，只挂到有 `tool_calls` 的那条上
  （provider 的要求就是那一条；纯文本轮挂上去没有依据，还白涨请求体）。`ChatMessage.reasoning_content` 仍是**线协议字段**。
- **两条边界**：①**不混进正文**（`to-llm` 的 text 映射不看 reasoning 分片）；②**不参与检索**
  （`search` 只认 `text` 块）、**不占轨迹格**（`trajectory` 显式跳过）。③**压缩会连带丢掉**（它随 messages 窗口一起走）。

**顺带更正同时段的一处误判**：Web 端「Think 块」那次我记了「真模型下没观察到推理块」——那是**我提问太简单**
（模型没进思考）+ 采样错过。用难一点的提问实测：**块出现、表头「思考中…」、73 字推理正文**
（且服务端确实在广播 `{"reasoning":…}` 帧：一次采样收到 75 帧 / 205 字）。
- **顺带更正一处误记**：这次失败落进 `tool/result` 时 `output` 是**对象** `{error: "…"}`，我一开始当
  「形态不一致」记下——查过是**既有设计**：`tool-dispatch.ts:254` 把非成功结果统一写成 `{error: message}`，
  而 schema 里 `tool/result.output` 就是 `z.unknown()`（`session/event/schema.ts:85`）。不是异常，撤回该疑问。

## 演进：**上游把错误放在 200 的流里**（2026-09-19 用户实测「回复呢」驱动）


**现场**：本地 codemaker（`http://127.0.0.1:15721`）对不支持的模型回 **HTTP 200**，错误藏在 SSE 帧里：

```
data: {"error":{"code":"upstream_http_error","message":"{…model is not supported…}"}}
```

改前流式解析只看 `choices[].delta` 与 `usage`，`error` 帧**不命中任何分支** ⇒ 文本停在空串
⇒ `finishStream` 正常返回 ⇒ 会话里落一条 `content:[{type:'text',text:''}]` 的 assistant 消息
⇒ 页面白屏、**无任何报错**（用户问「回复呢」）。同一端点**非流式**那条路会回真 400、错误如实报出——
所以这是**流式独有的**静默失败。

**两处修**（都在 `packages/core/src/llm/client.ts`，只动流式）：

1. **识别流内错误帧**：`streamErrorOf(chunk)` 认两种形状（`{error:{code,message}}` 与 `{error:"…"}`），
   命中即抛 `LlmStreamError`（新类，`retry.ts`）——带上游原话与 `code`，且**明确不可重试**
   （「模型不支持」这种事实重试无用，别空转）。
2. **兜底：一个有效帧都没收到 ⇒ 不当作「模型什么都没说」**：文本、思维链、工具调用、`finish_reason`、
   `usage` **五样全空**才算「什么都没收到」，抛错。这条覆盖**其它没被认出的异常形状**
   （网关的 `{"detail":…}`、`{"status":"error"}`…）——它们同样会一路静默到空回复。
   阴性对照：只回思维链、没有正文是**合法**的，照常返回。

**改前/改后对照**（真 codemaker，同一个不支持的模型）：改前 `{"reply":""}` + 日志落空 assistant；
改后 `{"error":"LLM 流内错误：{…Model is 「 deepseek-chat 」…}"}`，**日志里不再有空 assistant**。

**判据**（`packages/core/test/llm/streaming.test.ts` 新增 5 条）：200 + `{error:{code,message}}` ⇒ 抛
`LlmStreamError` 且带原话与 code、且不可重试；字符串形状的 `error` 也认；空流兜底抛错；
阴性对照（只有思维链 ⇒ 照常返回）；`streamErrorOf` 四形状 + 五个阴性样本。
**变异（各 exit=1）**：①`streamErrorOf` 改成恒 `null` ⇒ 2 条红；②兜底条件改成 `if (false)` ⇒ 1 条红。

### 同片多修的两处（都是被既有判据逼出来的）

1. **`stream:true` 被忽略 ⇒ 退回按非流式解析**：有的网关不认 `stream`，照样回 200 + 普通 JSON。
   改前一律当 SSE 读 ⇒ 无帧 ⇒ 静默空回复（本仓的假 provider 就长这样，而那条判据只断言 200、
   不查内容，所以一直"绿"——是「全空就抛错」那条兜底把它照出来的）。
   现在头说是 SSE 就增量读、头没说就**先看体像不像 SSE**（有没有 `data:` 行）：像就**用同一个解析器**
   吃整段、不像才按 JSON 解析。**第一版只认头**，把一批「没设 SSE 头、体却是 SSE」的桩全判成非 SSE，
   4 条既有判据当场翻红——所以判据落在「体」上。
   两条入口共用**同一份帧处理**（抽了 `吃`），不复制第二份（复制出来的必然漂移）。
2. **idle watchdog 必须是权威**：`reader.cancel()` 会把挂起中的 `read()` 以 `{done:true}` 解掉，
   于是 `Promise.race([read, idle])` 有时让「流正常结束」赢过超时——那条路改前**静默返回空**
   （判据"侥幸绿"），被兜底照出来后现形。现在用旗子钉死：超时触发后即使 read 先落地也抛 `LlmTimeoutError`。
   **同片修正的一处桩**：那条 idle 判据原本手搓 `{ok,status,body}` 假 Response（**没有 `headers`**），
   读 `content-type` 当场崩——桩要模仿它替代的那个 API，不能只补今天恰好用到的字段。

## 演进：缓存断裂归因（2026-09-21，G1-04）


> **「真发出去的那一份」补齐（2026-10-23，`G1-04` 自审 M1/M4）。** 三处静默，都属「记的不是真发出去的东西」：
>
> ① **指纹取的是派发前那份**：`request-step` 在 `before/request` 决策点**之前**算指纹、且 model 用
> `llm.model`（构造时的），而派发后插件可以改 `messages`/`model`、transport 还会因 capacity（429/529）
> 逐模型 fallback 重发 ⇒ 「声明的」不等于「发出去的」，归因据此点名就归错了对象。
> 现在：指纹在**派发之后**算，读 `request.messages` / `request.model`。同一处还暴露了更硬的缺陷 ——
> 请求体拼的还是派发**前**的 `chatMessages`，于是插件改 `model` 生效、改 `messages` **静默丢弃**
> （两处代码长得一样，半生效最难发现）。现在请求体、协议自证、断点估算统一用 `request.messages`。
>
> ② **基线写太早**：旧顺序在请求**发出前**就把指纹写进基线 ⇒ 插件抛错 / abort / overflow 重试那一轮
> 也成了「上一次」，下一轮跟一个**没发出去**（或没回来）的请求比。现在基线只在**拿到响应之后**提交，
> 且指纹与实测命中由**一次提交**同步更新（`commitPromptFingerprint`）——两个维度同源，
> 都只来自「上一次拿到实测 usage 的请求」。合成一个入口的理由是顺序依赖：拆成两个写入口时，
> 「先记命中」会因基线不存在而静默丢掉首轮的数，「先记指纹」就是上面那个错。
>
> ③ **模型身份按声明值记**：fallback 换模型后，`message/assistant.model`、成本计价、归因三处都还按
> `request.model` ⇒ 日志里的模型身份错、钱按另一个模型的单价算（贵→便宜时**多记**，便宜→贵时**少记**，
> 账面上看不出来）。现在唯一真源是 transport 回的 `LlmResponse.servedModel`，三处共用 `实际模型`。
>
> 顺带清掉一个死字段：`CacheBreakReport.appendOnly` 生产零消费（`findings.length === 0` 已表达同一信息）。
>
> 判据：core +4（★插件改 messages ⇒ 请求体里是改后那份且归因点名 `history-rewritten` / ★capacity 换模型
> ⇒ 归因点名 `model` 维 + 日志模型身份写 `m2` / ★没拿到响应的一轮不写基线 / ★首轮提交就带命中）+
> 成本 +1（★fallback 到另一模型按**实际模型**单价算，差 200 倍）；
> **变异 5/5 真红**（指纹取回派发前那份 ⇒ 1 红；请求前也写基线 ⇒ 1 红；模型身份写回声明值 ⇒ 1 红；
> 计价改回声明模型 ⇒ 1 红；请求体用回 `chatMessages` ⇒ 1 红）。

> **触发口径改了（2026-10-14，`G1-54`/`G1-55`/`G1-56`）：先量，后解释。**
>
> **旧口径的错**：本片原来在**发请求前**、纯按指纹差异就写断裂事件 —— 于是「前缀确实改了、但缓存照样全命中」
> （改的那点落在新的 1024 分块里，或服务端按内容匹配）会被记成断裂，命中率诊断里多出一条**不是故障的故障**。
>
> **现在的口径**：① **触发**只认 provider 真回的两个数 —— `measuredCacheBreak(prevCacheRead, cacheRead)`：
> `drop ≥ 2000` **且** `cacheRead < prevCacheRead × 0.95` 才算断裂（对齐 claudecode
> `promptCacheBreakDetection.ts:484-495`）；任一侧没有 `cachedTokens` ⇒ **判不了就不报**（不猜）；上一轮本来就没命中
> （冷启动）也不算「断了」。② **指纹只当解释**：发送前算好「相对上一轮差在哪」并**攒在进程内**，真降了才随事件写出去
> —— 所以 `findings` **可以是空数组**，而那正是最该被看见的一种（**没有客户端改动却掉命中**）。
> ③ **时效维**（`G1-55`）：事件带 `sinceLastAssistantMs`（从日志末条 assistant 的 `ts` 推，不加新状态），读侧
> 在「无客户端改动」时按三档说人话（>1h / >5min / <5min，后两档指向服务端缓存过期）。
> ④ **自造的下降不算故障**（`G1-56`）：压缩 / 回收紧随其后 ⇒ 事件标 `expected` + `expectedReason`，
> `breaksTotal` **只数非预期的**，另有 `expectedDrops` 单列（`daluo usage` 多一行说明它去哪了）——
> 上游的 `notifyCacheDeletion` / `notifyCompaction` 在这里等价于「读一眼日志里本来就有的
> `compaction/summary` / `compaction/reclaim`」（原则①：不为它新增状态）。
>
> 判据：core 22 条（含「改了但没降 ⇒ 不报」「没改却真降 ⇒ 照报 + 带时效」「预期下降被认出」）、
> CLI 14 条（实测降幅进渲染行 + 自造下降单列）；**变异 2/2 真红**（把触发换回指纹制 ⇒ 两条新判据红；
> 去掉预期识别 ⇒ 识别判据红）。

**缺口**：本仓有命中率数字（`spec/cache-observability.md` 的稳态命中率、短前缀/缺账判定），
但**答不出「这次为什么没命中」**——上一轮 `TODO.md` 那份「87% → 98%」的实测是**人工探针**，不是产品内建归因。

**修法**：`agent/cache-break.ts`——每次请求算一份**逐字段指纹**（`PromptFingerprint`：
`systemHash` / `toolsHash` / `toolNames` / **每工具的 schema 指纹** / `model` / `messageCount`），
与上一次请求的指纹 diff，把断裂点逐条记成 `prompt/cache-break` **事件**。

| 字段 | 什么时候算断 | 为什么这一栏 |
|---|---|---|
| `system` | 静态 system 正文变 | 它在 token 流最前部，一变全失效 |
| `tools` | 工具**增删**（名字变了） | 工具 schema 紧跟 system，同样在流前部 |
| `tool-schema` | 名字没变、某个 schema 变了 | **主判据**：参考实现的生产数据显示工具断裂 77% 属于这一类（`promptCacheBreakDetection.ts:30-70`）——所以 per-tool 指纹不是锦上添花 |
| `tools`（顺序） | 工具清单**顺序对调** | 顺序也是前缀的一部分（schema 在 token 流里的先后变了 ⇒ 从那里起全失效） |
| `model` | 切模型 | 换模型 = 换缓存域 |
| `history-rewritten` | 条数**减少** · 或**头变了**（`headHash`） · 或条数相同而整体指纹变了 | 唯一的形态是压缩。**只判「减少」不够**（自审 S1）：投影恒收敛到 `keepMessages+1` 条，相邻两次请求各自都压缩时条数**相同**却整条换掉——旧规则给 `findings: []`、一个字都不写，归因恰在最该出现的场景里静默 |

**位置**：在 `request-step` 里**压缩之后、决策点派发之后、发请求之前**算——只读「就要发出去的那一份」
（见本文档开头 2026-10-23 那条：派发**前**算会记错一份），且压缩本身就是一次 `history-rewritten`，
正是要归因的事之一。

**为什么是事件而不是另写一份 `.diff` 文件**（参考实现写文件，是因为它没有会话日志）：
本仓的「落盘」就是 append-only 事件日志（原则①：真相只有一份）。写文件的代价是日志外的第二份派生物
（要清理、要与日志对齐、只有离线工具能用），而**复盘要的原文本来就在日志里**——事件的 `prevSystemSeq`
一个指针即可取回前后两份 `prompt/system`。本事件带 **`ignorable: true`**（纯遥测，不进 fold）。

**归因本身不改变请求**：指纹是**只读快照**，`chatMessages`/`tools`/`systemContent` 一个字都不动
（判据：发出去的 `tools` 与声明逐字相同、system 与日志里记的那一份同源）。

**代价如实说**：基线（上一次指纹）是**进程内运行态**（原则①豁免），因为日志里有 system 正文与工具面**整体**
指纹、但**没有每个工具 schema**——跨进程只能说出「工具面变了」、说不出是哪个工具。
故重启进程后第一次请求**只建基线、不归因**；表有上限（`MAX_TRACKED_SESSIONS = 10`，子代理撒开时不无界增长）。

**指纹的粒度**（自审 M2/M3 修正）：每个工具的指纹是**三段** `name/entry:description:parameters`——
①拆开才说得出「是**哪个工具的哪一半**变了」（参考实现的原话就是「点名哪个工具的 description 变了」，
笼统一句「schema 变了」不可行动）；②**未具名条目**（原始 schema 形状）把整条塞进第一半，且用合成键 `#<i>`——
否则两条原始 schema 都叫 `#0`、哈希一样 ⇒「工具面变了却逐条零差异」（静默）；③`toolsHash` 由**有序**的
`名字=逐工具指纹` 派生（不是整数组 `JSON.stringify`）：顺序对调也算变，且与逐工具指纹同源。
形状两套都认（`{function:{description,parameters}}` 与平铺 `{description,parameters}`）。
每条指纹 = 一次投影整体序列化 + 每工具三次小序列化（实测 30 工具 ≈ 0.19 ms —— 相对秒级 LLM 调用可忽略）。

**已知断裂来源**（复盘时**别当异常**）：①**计划模式 kick 轮**：kick 收窄工具面、次轮恢复 ⇒ 每次计划轮
必然产生 2 条 `tools` 断裂（设计使然）；②压缩 ⇒ `history-rewritten`；③静态 system 随装配变化 ⇒ `system`。

**读侧**：`describeCacheBreak` 必须**留住数字**（`历史被重写（40 → 3 条）` / `模型变了（a → b）`）；
`formatCacheBreaks` 只回放最近 N 条但**要报总数**（`最近 3/5 条`）——不报总数会被读成「只断过这几条」。
复盘指引**按字段分流**：`system` 断裂取前后两份 `prompt/system` 原文；`tool-schema` 断裂看事件 `detail`
（逐工具原文**不在日志里**，要改什么得回代码/配置）；`history-rewritten` 看那几个 seq 之间的 `compaction/summary`。

**判据**：`core/test/agent/cache-break.test.ts` 18 条（指纹确定性 / ★工具名没变时只有那个工具的指纹变 /
★条数相同但头被换掉仍点名（连续压缩）/ 条数相同且内容相同不算重写 / 各字段断裂逐条点名 /
工具增删点名 / ★顺序对调点名 / ★未具名条目不静默 / 参数变了说的是 parameters / ★历史重写 /
多字段同时变逐条列 / 基线表与上限 / E2E 改一个工具描述 ⇒ 事件点名 + 复盘指针 + **请求体与声明逐字相同** /
无变化不写事件）+ `cache-observability.test.ts` 5 条（读侧从事件取、一行渲染、不回放超过 N 条、
★文案留住数字、★超上限报总数）。

**变异（退出码均 1）**：**M-U** 不逐工具点名 ⇒ 2 红；**M-V** 不看历史条数 ⇒ 2 红；
**M-W** `request-step` 不写事件 ⇒ 1 红；**M-X** 读侧不封顶 ⇒ 1 红；
**M-AB** 历史重写退回「只判条数减少」 ⇒ 2 红；**M-AD** 未具名条目不塞整条进第一半 ⇒ 1 红；
**M-AE** 文案丢数字 ⇒ 1 红；**M-AF** 读侧不报总数 ⇒ 1 红。
**等价变异（如实记）**：**M-AC** `toolsHash` 退回整数组 `JSON.stringify` ⇒ **0 红**——顺序对调那条
由「工具名顺序比对」独立覆盖，故这处改动是**简化**（少一次序列化）而非判据所必需。

## 演进：请求体生成参数——「能显式配置」而不是猜（2026-09-28，`G7-03`）


**缺口（实测，非读注释推断）**：`fetchOnce` 组体只有 `{ model, messages, stream, tools?, stream_options? }`——
全仓 `max_tokens` / `tool_choice` / `parallel_tool_calls` **0 命中**，`temperature` 只出现在一条错误分类判据的
字面量里 ⇒ **用户与上层都无法控制输出长度与温度**。`spec/refactor-plan.md` 与本文档的取舍节早就写着
「daluo 无 max_tokens」——那句话当时是**如实**的，现在是**陈旧**的（本节点的「明确不移植」随之更正）。

后果不是「少一个旋钮」，而是**三处本该定型的调用在裸奔**：

| 调用点 | 现状 | 后果 |
|---|---|---|
| 压缩摘要 `request-step.ts:289` | 传了 `tools`（为保前缀缓存，schema 在流前部不能动），**靠指令约束「不许调用」** | 真调了 ⇒ 正文拿不到 ⇒ 只能回落 `ruleSummary`：**降级路径被当成正常路径** |
| guardian 审查 `guardian.ts:84` | **一个 options 都不传** | 安全门的判定**不可复现**：同一输入两次可能得不同裁决 |
| auto-memory 抽取 `auto-memory.ts:143` | 只传 `signal` | 抽取长度无界 |

**修法（决策 5 条）**：

1. **参数面**：`complete` / `completeStream` 的 options 加 `maxTokens?` / `temperature?` / `toolChoice?`
   （`toolChoice` 取 `'none' | 'auto' | 'required'`，与协议同名同义）。**按位显式接收**，不用
   「条件展开数组」拼参数——那种写法在缺省位会**串位**（既有教训：`signal` 落到 `model` 位）。
2. **三级取**：per-call > `LlmoConfig.generation` > **不发该字段**。**只有设了才写键**——与 `parseUsage`
   同一条纪律（「没拿到」≠「是 0」）：`temperature: 0` 是**有意义的值**（确定性），必须能与「没设」区分开，
   所以判「设没设」一律 `!== undefined`，**不用真值判断**。
3. **类别闭集只收有真消费方的**：`maxTokens` / `temperature` / `toolChoice` 三条。
   `parallel_tool_calls` **不发明**——本仓 `tool-dispatch.ts:557` 自己就是**有界并行**
   （`mapWithConcurrency` + `spec/parallel-tools.md`），关掉它**没有当前痛点**（重启条件见 Out of Scope）。
4. **真消费方逐条接线**：摘要调用 `{ toolChoice: 'none' }`（**结构性**保证不调工具，不再靠指令）；
   guardian 审查 `{ temperature: 0 }`（安全门要可复现）。`maxTokens` 的消费方是**配置/旋钮面**
   （用户能控全局输出长度）——**不给摘要或 guardian 硬编码上限**：截断会把压缩关键路径退化成
   `ruleSummary`（正文拿不到，降级路径被当成正常路径），判据反过来钉住「摘要那次请求里**不得**出现
   `max_tokens`」，防的正是「顺手加个上限看着更安全」。
5. **派生不丢**：`withModel` / `withConfig` 走 `{ ...this.config, ...patch }` ⇒ `generation` 自然带过去，
   **但要判据钉住**：否则换模型/换连接会静默丢参数，而「单跑一次客户端」看不出来。

**env 旋钮**（与既有 `DALUO_LLM_*` 同款，边界写在 `env.ts` 的 zod）：`DALUO_LLM_MAX_TOKENS`（正整数）、
`DALUO_LLM_TEMPERATURE`（0–2）。**非法值 fail loud**（zod 直接拒），不给「悄悄夹到合法区间」的魔法——
那会把「配置写错了」变成「行为莫名其妙」。

**判据**（先把 `packages/core/test/llm/generation.test.ts` 写成红的，再实现）：
- ★**设了才写键**：`temperature: 0` **必须**进体（0 是有意义的值，不能被真值判断吞掉）；
- ★**没设的字段不得出现在体里**（不许 `undefined`、不许 `null`——「没说要」和「要 0」在线上是两种语义）；
- ★**per-call 覆盖 config**，且是**逐键**覆盖（不是整对象替换：调用级只给 temperature 时，
  config 的 maxTokens 仍要生效）；
- ★**`withModel` 派生后 config 的 generation 仍在**（换模型不丢参数）；
- ★**真消费方**逐条：摘要调用的体里 `tool_choice === 'none'`，**且不得**有 `max_tokens`（关键路径不硬编码
  上限——这条是**反向**判据，防「顺手加个上限」）；guardian 调用的体里 `temperature === 0`；
- ★**阴性对照**：未设参数的主循环请求，体里**没有**这三个键（别把它修成「永远都写」）；
- env：设了才进 config；非法值抛。

**Testing Decisions**：断言一律看**真 client 实际发出的体**（注入 `doFetch` 抓 `JSON.parse(init.body)`），
不看内部字段——参数的价值就在「线上字节」；`doFetch` 注入是本文件既有判据的同一套做法（不发真网络）。

**判据与变异（实测）**：`core/test/llm/generation.test.ts` **16 条**（先红 **`13 failed | 3 passed (16)`**；
通过的三条全是**阴性对照**——它们本就该在实现前成立）+ `cli/test/user-config.test.ts` **+3 条**
（`resolveLlmEnv` 是**逐键枚举**的，漏一个键 ⇒ 那个旋钮在产品入口上就是空壳）；变异 **15 条全真红**
（另写 kill matrix 从输出抠实际打死的判据名，不凭声明）。**一条变异的诚实记录**：M15 第一版把锚点放在
`if (call === undefined && fromConfig === undefined) return undefined` 上 ⇒ **0 红**——那不是判据不灵，
是**变异无效**：`fetchOnce` 传进来的 `options` **永远是个对象**（哪怕 `{}`），那条分支在唯一调用点上
**不可达**；改打到「合并结果为空时的返回值」后即真红。

**零位移**：`client.ts` 有 11 处活 `file:line` 引用（spec 6 + TODO 3 + docs 2），故本片对它的改动
**行数中性**（6 处 options 注解 + 1 处类型导入 + 请求体那 5 行注释，逐行换），新增声明一律**追加在文件末尾**
（引用最大行号 564 < 文件长）——脚本改完逐行比对那 14 个关键行，一字不差才写盘。
`guardian.ts` 同为 0 位移（`spec/llm-structured.md` 引用它的 `:73`）。

**Out of Scope（带重启条件）**：

- **`parallel_tool_calls`**：本仓自己不缺（`tool-dispatch.ts:557` 有界并行，`spec/parallel-tools.md`），
  关掉它没有当前痛点。**重启条件**：出现「模型一次发回过多工具调用把预算/闸打爆」的真事故时再加——
  那时它才是**修法**而不是**旋钮**。
- **`max_tokens` 相关自愈**：被 400 拒了就自动调小重发（见上文「明确不移植」的更正）。
- **`top_p` / `top_k` / `presence_penalty` / `frequency_penalty` / `stop` / `seed`**：本仓**无消费方**
  （没有任何一处按这些维度做决策或需要它们复现），按「不铺空壳」不收。**重启条件**：出现「同一输入要
  可复现」的第二个消费方（guardian 之外的）或用户明确要求调这些维度时。
- **多 provider 的参数差异映射**（如 Anthropic 用 `max_tokens` 必填、Bedrock 用 `inferenceConfig`）：
  归 `G7-01` 多协议适配层，本文档只定义**本仓 OpenAI 兼容面**的参数。

---

# 演进（2026-10-14 第 95 批）：请求形状的协议自证（`G2-64`）

**缺口**：OpenAI 兼容端对「assistant 带 `tool_calls`、后面却没有对应 tool 消息」**直接 400** ——
那一段对话**再也发不出去**，而用户看到的只是一句莫名的协议错误。上游（pi）给的是两件：
为断头调用合成结果 + 首条 `system` 领跑。

**核对（如实记，主路早在）**：断头调用在本仓有**日志层**的闭合 —— `closeInterruptedTurn`（P0-5）
在**每个 run 开始时**把悬空调用补成一条**真事件**（`{error: '结果未知：上一回合在本次工具调用返回前
被中断…', code: 'tool-outcome-unknown'}`，有自己的 code，与「工具真报错」分得开），幂等、覆盖所有入口
（`runner.ts:540`）。所以「合成结果」这件事**不是本片发明的**，本片补的是另外两件：

1. **投影层兜底**（`to-llm.ts`）：万一日志里还留着**没闭合过**的悬空调用（嵌入方自己折日志、
   将来的新入口……），投影也补一条**说明性**的 tool 消息（「这次调用没有结果：上一轮在它执行完之前
   就结束了 —— 被中断或进程退出。要它的结果就重新发起这次调用。」）。
   **不写进日志** —— 往真相里写一条没发生过的结果才是造假；投影层的补法既不撒谎、又能出门。
2. **形状自证**（`请求协议违规(messages, opts?)`，`request-invariant.ts`）：纯函数、零 IO，查三件事
   —— 首条是 `system`、每条 `tool_call` 在下一条 assistant/user 之前有 tool 消息、没有孤儿 tool 消息。
   **接线在 `request-step.ts`，而且每请求都跑**（与 `DALUO_INVARIANTS` 那条**不同**：那条要读日志，
   这条只是 O(n) 扫描）。违反它就是硬错（`throw`）——比让 provider 回一句 400 强得多。
   `assertRequestRebuildable` 也复用它（那份入参是 `slice(1)`，所以那里关掉「首条 system」这一条）。

**判据**（`packages/core/test/agent/protocol-selfcheck.test.ts` 8 条）：纯函数四类（合规 / 首条非 system /
断头 / 孤儿 / 末尾缺收尾）+ 「日志层闭合是主路」（真 `closeInterruptedTurn` 补出带 code 的真事件，
投影用的是它）+ 「投影层兜底」（没闭合过的悬空调用也被补上、且**日志里没有多出 tool/result**）+
**E2E**（从撕裂日志续跑，把**真发出去的每一份请求体**逐份过一遍自证）。

**变异 4/4 真红**：不补断头调用 / 自证不记「待结果」/ 自证不查首条 system / **自证恒报违规
（这一条证明接线是活的 —— 让自证恒报违规，真 run 当场抛，runner 判据当场红）**。

---

# 演进（2026-10-14 第 97 批）：工具面变化的通知与 tool history 的 fold 成本（`G2-65`，只读收口）

上游（pi）那条是「工具变更的**模型可见通知** + **可增量 fold** 的 tool history」。核对后的结论：
**前半本仓有、且比注记说的更全；后半是性能问题、先量再说**。

## 演进：多协议适配层 —— **单协议是选择，不是缺口**（`P1-24` 取证，2026-10-21）


条目原话是「现在只有 OpenAI 兼容一种协议」（G#31；D§2 建议）。取证确认这句**是事实**：
`llm/client.ts` 里只有一处出站 URL —— `${baseUrl}/chat/completions`（`client.ts:667` 附近），
没有 `/messages`（Anthropic 原生）、没有 `generateContent`（Gemini 原生）。

但「只有一种」不等于「缺一种」：

- 本仓的落点是**兼容面网关**（实测环境走某兼容面网关的 `/hub/v1`，官方端点也开 OpenAI 兼容面），
  也就是说「要接的模型」绝大部分都能从这一个协议面够到；
- 兼容面漏掉的那些**线协议差异**已经按需处理了，不是没看见：`reasoning_content`
  （deepseek 思维链）在传输层解析并**不进事件日志**（`LlmResult.reasoning` 的注释写明「非会话真相」）；
  `completion_tokens_details.reasoning_tokens` 进 usage；`stream_options.include_usage` 缺省开、
  可用 `DALUO_LLM_STREAM_USAGE=0` 关（不认这个字段的网关会 400，开关就是为它们留的）。

**为什么不做多协议适配层**：它的成本不在「多一个 HTTP 路径」，而在**每一层都要双份**——
工具调用格式（`tool_calls` vs `tool_use` 块）、流式事件翻译、多模态分块、错误分类、重试与
前缀缓存语义。而这些差异在兼容面上是**零成本**的。真做，等于给「同一件事」养两条真相路径。

**重估条件**（写清，不是「以后再说」）：真出现**只能用原生协议才够得到**的模型
（例如某模型只开 `/messages`、或在兼容面上丢掉关键能力位），那时先量「兼容面到底丢了什么」，
再决定是**加一层协议适配**还是**只补那一个字段的翻译**（后者通常是答案）。

## 演进：`response_format` 做成**手动开关**（2026-10-22）


外部宿主在 issue #5 里补了一条实测：DeepSeek 的 JSON Output（`response_format: {type:'json_object'}`）
可以**与 `tools` 同用**，`content` 会被强制成 JSON。于是「要不要默认发这个键」成了一个真问题。
结论是**做成三档配置、缺省关**，而不是默认开。下面是取证与取舍。

### 为什么默认关（不是保守，是量过）

用真凭证（兼容面网关 + `deepseek-flash` + 真工具 schema）跑了 **24 次**请求：
不带 / 带 `response_format` 各 12 次。结果 **tool_calls 缺失 0 次、参数坏 0 次、`content` 全空**。

也就是说：**baseline 上零破坏，收益也测不出来**。既然量不到改善，默认开就是拿「有已知副作用」
（见下）去换一个测不出的收益。这条是「先有信号再加旋钮」的直接应用，与 opt-in 注册表里
`llm.response_format` 那一条写的触发条件同一句话。

另一个必须写清的事实：**工具轮的 `content` 空是正常形态**（24 次全空）。所以「空回复」这道检测
的判据必须窄到 `content === '' && 没有 tool_calls`，否则会在正常工具轮上误报。

### 三档语义（`DALUO_LLM_RESPONSE_FORMAT` / 设置 `llm.responseFormat`）

判断在 `resolveResponseFormat(mode, callLevel)`（`llm/generation.ts`，纯函数）：

| 档 | 主循环的纯文本轮 | 旁路（`completeStructured` / guardian / auto-memory） |
|---|---|---|
| `off`（缺省 / 未设） | 不发 | **不发**（用户说关就关，调用方无权越界） |
| `structured` | 不发（正文仍是人话） | 发 |
| `always` | **发**（代价：正文被强制成 JSON） | 发 |

`off` 压过调用级要求是刻意的：调用方只知道「我这次要结构化」，**「用户愿不愿意让整个 run 的正文
变成 JSON」只有配置知道**。合成一个布尔迟早写反，所以分成两个入参。

### prompt 守卫为什么是 fail loud，不是自动补 prompt

上游有硬前置：prompt 里必须含 `json` 字样，否则整个请求 400（实测原文
`Prompt must contain the word 'json'`）。本仓的选择是**一个请求都不发**，直接抛
`LlmResponseFormatError`（`fatal` / `retryable: false`，CLI 归 `config` 档并给出「设回 off
或说明 JSON 形状」的出路）。

自动往 system 里补一句「请用 JSON 回答」是**改用户的 prompt**，还会动缓存前缀（每次拼法不同 ⇒
前缀缓存全失效）。宁可让用户看见一条明确的配置错，也不静默篡改输入。

检查面是**所有 role 的文本**（system / user / assistant 正文 / tool 结果里任一处提到就算过）——
照上游的判据来，不自己发明更严的规则。

### 为什么这个键不放进 `generationBodyKeys`

`generationBodyKeys` 只映射 `max_tokens` / `temperature` / `tool_choice` 三个**调用级**键；
`response_format` 是**两级合成**（配置档 × 调用级意图），由 `fetchOnce` 单独展开。
把它塞进那个纯映射函数，就等于让一个「无状态的键名翻译器」开始读配置。

### 判据与变异

`core/test/llm/generation.test.ts` 9 条 + `cli/test/structured-output-e2e.test.ts` 4 条（真子进程 +
mock LLM，用 `MOCK_LLM_RECORD` 把线上请求体录下来比对）。变异 **6/6 真红**：
`always` 分支退化（3 条红）、`off` 不再压调用级（2 条）、删 prompt 守卫（1 条）、
`resolveLlmEnv` 不合成这个键（1 条）、设置与 env 优先级反转（1 条）、guardian 不带调用级要求（1 条）。

阴性对照单列一条：**缺省时请求体里根本没有 `response_format` 这个键**——防止后来者把它修成
「永远都发」。
