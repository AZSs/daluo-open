# J · 9 份调研报告全量去重总清单（master inventory）

> 生成日期：2026-09-21　｜　只读汇总，未修改任何代码
> 输入：`/Users/zhangzhi/Documents/myproject/daluo/.scratch/agent-gap-research/` 下 9 份 Markdown（A–I）
> 原则：**只搬运与归并 9 份报告里真实存在的内容**，不做先验补充。凡报告未给结论的 daluo 现状一律标「不确定」。

## 0. 阅读前必读的口径

### 0.1 来源图例

| 代号 | 文件 | 内容 |
|---|---|---|
| A | `A-docs.md` | 天枢官方文档精读（30 个 /docs 页 + 站内页） |
| B | `B-reality.md` | 天枢主张核实 vs 源码（逐条证伪/证实） |
| C | `C-competitors.md` | 9 家竞品官方文档；`C§N.M` = 第 N 家第 M 小节；`C§10.x` = 跨产品共性；`C§11.x` = 差异化 |
| D | `D-daluo-audit.md` | **daluo 实现深度审计**（本清单 daluo 现状列的基准） |
| E | `E-tianshu-source-map.md` | 天枢源码全能力地图（`E§2#n` = 差异化清单第 n 条） |
| F | `F-dsh-sirius.md` | dsh / sirius / sirius-base（`F§2A1` = A 组第 1 条，`F§3#n` = 细节样本） |
| G | `G-cc-codex-opencode.md` | Claude Code / Codex / opencode（`G#n` = 机制第 n 条，`G§3#n` = 细节样本） |
| H | `H-pi-wave-spica-vega.md` | pi / wave-agent / spica / vega（`H#n` = 机制第 n 条） |
| I | `I-sandbox-stack.md` | hicode-sandbox / sandbox-workbench / procode-ide（`I#n` = 机制第 n 条） |

竞品编号（C 篇）：1 Claude Code · 2 OpenAI Codex CLI · 3 OpenCode · 4 Factory Droid · 5 Gemini CLI · 6 Cursor CLI · 7 Cline · 8 Aider · 9 Amp。

### 0.2 「有 N 家」怎么数

「家」= 报告里可点名的**独立产品/实现**（含天枢、dsh、sirius、sirius-base、hicode-sandbox、pi、wave-agent、spica、vega）。C 篇自己给出过明确 tally 的（如「9/9」「8/9」）直接采用；其余按报告中**点名可查的实现数量**保守计数，宁少不多。

### 0.3 daluo 现状判定口径（严格）

- 基准是 `D-daluo-audit.md` 的逐域结论（深/浅、带文件行号证据）。
- 补强来源：`E§2:227` 的 daluo 能力基线（明确列出 daluo **已有**的能力）、`E§2` / `F§2` / `G§2` / `I§3` 的「daluo 没有的机制」清单、`H§5` 的对照表、`I:4` 的定位。
- **报告里没有明确结论的，写「不确定」**，不靠推断补齐。
- `有（深）` = 有真实实现且报告判定为深；`有（浅）` = 有实现但报告点了浅点/缺口；`无` = 报告明确判定 daluo 无对应实现；`不确定` = 报告未给结论。

### 0.4 P0 / P1 / P2 选取口径

- **P0** = daluo 为 `无`，且满足 「≥3 个来源/产品都有」**或** 「直接影响正确性 / 成本 / 安全 / 交付可信度」。
- **P1** = daluo 为 `有（浅）`，且至少两家做法的细节明显更深。
- **P2** = 只有少数家做的差异化能力（可选）。
- **例外声明**：少数「无 + 多家都有」的条目因属**纯形态/集成差异**（IDE 契约层、会话分享、多人协作、桌面端特性）而降级到 P1/P2，已在条目备注里写明理由；它们不是被隐藏，而是被显式降级。

---

## 1. 上下文与提示词工程（缓存 / 压缩 / 注入分层 / token 预算）

| # | 机制 / 缺口条目 | 来源 | 有 N 家 | daluo 现状（依据） |
|---|---|---|---|---|
| G1-01 | 前缀缓存四约束：系统提示与工具定义会话初冻结、动态上下文只追加、压缩保留缓存锚点、历史不修改不重排 | A§1.3、A§15#3；B 主张1；E§1.2(prompt/ cache/)；C§1.1；H#20 | 4 | 有（浅）D§12：摘要复用暖前缀实测 67%，但无锚点/断点层 |
| G1-02 | 缓存编辑式删除旧 tool_result（API 层 cache_edits，不改本地消息） | G#1、G§3#7 | 1 | 无 G§2#1 |
| G1-03 | 显式缓存断点策略 + 断点数量论证（只放一个 message 级标记及其 KV 理由） | G#2、G#2(opencode cache-policy:13-40) | 2 | 无 |
| G1-04 | 缓存断裂归因：逐字段 hash diff 并落盘复盘 | G#3、G§3#9 | 1 | 无 |
| G1-05 | 缓存失效清单（切模型/改 effort/开 fast/deny 工具/压缩/累积图片/升级） | C§1.1、C§1.10#2、C§11.1 | 1 | 不确定 |
| G1-06 | 双 TTL 桶（主对话 vs 其它请求）+ 可配 + 环境变量覆盖 | C§1.1、C§11.1 | 1 | 无 |
| G1-07 | 缓存保活 ping（每 5 分钟维持 5 分钟 TTL） | C§8.1、C§8.10#3、C§11.1 | 1 | 无 |
| G1-08 | 把缓存成本写成交互约束（模式/Dial 不可中途更改） | C§9.1、C§9.10#3、C§11.1 | 1 | 不确定 |
| G1-09 | 逐条输出缓存读写计数（cache_creation/cache_read） | C§9.1、C§1.9、C§11.1 | 2 | 不确定 |
| G1-10 | system prompt 静态/动态分块（cacheable 标记 → cache_control part） | H#20、H§2.2#3、H§4:296 | 2 | 不确定 |
| G1-11 | 模式/状态指令走消息通道（system-reminder）而非 system prompt | H#21、H§2.2#3 | 1 | 不确定 |
| G1-12 | 压缩触发阈值可配（含 UI 与配置字段） | A§1.4、A§8.3（compact.autoThreshold）；C§1.1、C§2.1、C§3.1、C§4.1、C§5.1 | 6 | 有（浅）D§12：阈值/keepMessages/单请求轮数均硬编码 |
| G1-13 | 压缩阈值是一个比例（默认 50%）而非绝对 token | C§5.1、C§5.10#1、C§11.1 | 1 | 不确定 |
| G1-14 | 压缩阈值作用域可切 total / body_after_prefix | C§2.1、C§2.10#4、C§11.1 | 1 | 无 |
| G1-15 | 压缩提示词可换（内联或文件加载） | C§2.1、C§4.1 | 2 | 有（浅）D§12 复用暖前缀摘要路径 |
| G1-16 | 压缩前后 hook 可观测（PreCompact/PostCompact/PreCompress，含 manual/auto 区分） | C§2.1、C§4.1、C§5.1、C§6.1、C§7.1 | 5 | 无 |
| G1-17 | 压缩执行者被建模成具名 agent（并被列为隐藏系统 agent） | C§3.1、C§3.10#1 | 1 | 无 |
| G1-18 | 压缩模型可指定（same 或具体模型 ID） | C§4.1 | 1 | 无 |
| G1-19 | 压缩后「谁重新注入 / 谁不重新注入」逐机制生存表 | C§1.1、C§1.10#1、C§11.1；G#5 | 1 | 无 |
| G1-20 | 压缩连续失败熔断 | G#4、G§2#6、G§3#2；F§2B9、F§3#15；H#22 | 4 | 无 |
| G1-21 | 压缩尾部保留 + 边界编码（tail_start_id / tail_turns 可寻址） | G§3#17、G#3 | 1 | 有（浅）D§12 shadowedToolCallIds、keepMessages=40 |
| G1-22 | 压缩预留水位（摘要输出预留 20k，依据 p99.99） | G#3 | 1 | 无 |
| G1-23 | 「缓存已冷就别做缓存编辑」的短路顺序 | G§3#7 | 1 | 无 |
| G1-24 | 规则摘要降级质量（LLM 摘要失败时的兜底） | D§12.2 | 1 | 有（浅）整段历史 slice(0,200) |
| G1-25 | 压缩后摘要保真核验（源-摘要一致性） | D§12.4 | 0 | 无（D 记为浅点） |
| G1-26 | token 预算来源分级（provider 实测 usage > 估算）+ reserve 模型 | G#7、G§1.3#5、G§3#19/20；D§2.3 | 3 | 有（浅）D§2.3 流式 usage 静默缺失 |
| G1-27 | tokenizer 或按 provider 声明 charsPerToken | D§2.4、D§12.1；G#7；F§2B7 | 4 | 无（字符数 /4 近似，中文低估） |
| G1-28 | 模型目录元数据（models.dev）带入上下文窗/成本/能力 | G#8 | 1 | 无（靠环境变量手配） |
| G1-29 | 确定性上下文分片 + 只重渲染变化项（world_state render_diff） | G#4 | 1 | 无 |
| G1-30 | 旧图片卸载（image offload）作为 message projection | F§2B8 | 1 | 无（D compaction 不区分内容类型） |
| G1-31 | 分提供商压缩策略（cache-preserving/balanced/aggressive）+ 窗口分档 | E§1.2(compact/constants.ts:31-120) | 1 | 有（浅）D§12 窗口三级取值 |
| G1-32 | reclaim 闸：压缩须证明「回收 > 重建热前缀成本」才提交 | E§1.2、E§3#7、E§2#1 | 1 | 无 |
| G1-33 | staleness 缓存守卫（热缓存区 suffix 超阈值不做变异） | E§1.2、E§3#7 | 1 | 无 |
| G1-34 | 多策略压缩阶梯（collapse / code-fold / semantic-prune / agent-diet / micro / boundary-archive） | E§1.2 | 1 | 无 |
| G1-35 | 有损变换必须保留可执行回读标记（`[artifact:X]` 唯一契约） | E§1.2、E§3#8、E§2#6 | 1 | 无 |
| G1-36 | 分项 prompt 预算 + 超限定向截断（哪部分超砍哪部分） | H#23、H§2.3 | 1 | 无 |
| G1-37 | 前缀预算归因（brake/reference/tools/appendix 四类） | E§1.2(prompt/prefix-budget.ts) | 1 | 无 |
| G1-38 | 冻结块上限（block-policy：projectInstructions 8000 / memory 3000 / codebaseIndex 4000 等） | E§1.2、E§4.4 | 2 | 不确定 |
| G1-39 | 字段习惯化（IRF4 型置信度累积，稳定字段降频） | E§1.2(prompt/field-habituation.ts:20) | 1 | 无 |
| G1-40 | 锚位拓扑不变量 + 前缀指纹/漂移检测 | E§1.2(prompt/anchor-invariants.ts、fingerprint.ts) | 1 | 无 |
| G1-41 | 工具定义字节稳定（动态文案只出现在 tool result，保住前缀） | E§1.2(tools/galaxy.ts) | 1 | 不确定 |
| G1-42 | MCP 工具按需/延迟加载（tool search；或打包进 skills 的 mcp.json） | C§1.7、C§9.1、C§11.1 | 2 | 无（D§15 MCP 只实现 tools） |
| G1-43 | 压缩降级路径主动披露（非适配模型回退规则截断） | C§7.1、C§11.1 | 1 | 有（浅）D§12.2 降级质量极低 |
| G1-44 | 符号级 Repo Map（关键类/函数/签名，按重要性裁剪，纳入缓存布局） | C§8.1、C§8.10#2、C§11.1；E§1.2(repo/buildRepoMap) | 2 | 有（浅）D 荣誉提名：repo_graph 需手工建索引且只支持 TS |
| G1-45 | 「系统模型」分层承担压缩与多模态（与主 agent / 专家子代理三层） | C§9.1、C§9.10#4、C§11.1 | 1 | 无 |
| G1-46 | 显式拒绝自动上下文管理（只报告 provider 超限错误） | C§8.1、C§8.10#5、C§10.19、C§11.1 | 1 | 有（深）D§12 daluo 做自动压缩（与该立场相反） |
| G1-47 | 跨压缩点的恢复（rewind 从存储会话数据重建历史） | C§5.4、C§7.1、C§11.4 | 2 | 无 |
| G1-48 | 压缩防抖（thrashing 后停止并报错，不再循环） | C§1.1 | 1 | 无 |
| G1-49 | 上下文占用可视化（/context、footer 百分比、/usage 命中比例） | C§1.6、C§1.9、C§5.1 | 2 | 不确定 |
| G1-50 | 重放感知的 token/上下文压力服务（anchored baseline 同路由重新计价） | F§2B7、F§1.1(token-meter) | 1 | 无 |

## 2. 工具面（工具语义与边界）

| # | 机制 / 缺口条目 | 来源 | 有 N 家 | daluo 现状（依据） |
|---|---|---|---|---|
| G2-01 | read 多重护栏（整读上限 / 行数 / null-byte 二进制嗅探 / 输出上限）且每条给可行动引导 | D§1(read-file.ts:13,16,19,52,61,67,83) | 1 | 有（深） |
| G2-02 | 读文件编码探测（GBK/Latin-1/UTF-16，判不了要如实标注） | D§1.1（浅点） | 1 | 无（只 UTF-8，静默 mojibake） |
| G2-03 | htmlToText 保留 `<pre>/<code>` 空白或标注「格式已扁平化」 | D§1.4 | 1 | 无 |
| G2-04 | 工具支持 PDF/二进制（或明确报不支持） | D§1.4；G#15；C§7.2 | 3 | 无（web_fetch 按 Content-Type 拒绝一切非文本） |
| G2-05 | 响应体尊重 `Content-Type: charset=` | D§1.5 | 1 | 无（固定 toString('utf8')） |
| G2-06 | grep 两套正则方言一致化（rg 在场 vs JS RegExp 兜底） | D§1.2 | 1 | 有（浅） |
| G2-07 | edit 多级降级寻址（精确 → 忽略行尾空白 → 两侧 trim → Unicode 标点归一） | G#9、G§3#10、G§1.2#1；G#9(seek_sequence) | 2 | 有（浅）D§1 edit-core 39 行精确匹配 |
| G2-08 | edit Replacer 级联 + 相似度兜底（阈值 0.65） | G#9、G§1.3#1 | 1 | 有（浅） |
| G2-09 | edit 三态守卫（old==new 拒 / 0 次 not found / 多次 ambiguous） | D§1(edit-core.ts:21-38) | 2 | 有（深） |
| G2-10 | edit read-before-edit（含「哪些 Bash 查看命令算读过文件」） | C§1.2、C§1.10#3、C§11.2 | 2 | 不确定 |
| G2-11 | edit 引号规范化匹配并反向应用到 new_string（保排版风格） | G§3#6 | 1 | 无 |
| G2-12 | edit 唯一性约束 + `allow_multiple` + `instruction` 语义描述 | C§5.2、C§11.2 | 2 | 不确定 |
| G2-13 | 结构化补丁工具 `apply_patch`（含 `@@` 上下文定位、EOF 优先） | G#9、G§1.2#1 | 2 | 无 |
| G2-14 | 中段截断（head+tail 保留）+ 截断自证（原始 token 数/总行数） | G#10、G§3#11/12、G§1.2#3 | 2 | 有（浅）D§1 头截断 + 落盘 + 预览 |
| G2-15 | 截断附「结论禁区」警告（禁止从残缺输出推断架构） | E§3#10 | 1 | 无 |
| G2-16 | 两级预算（单结果 + 单消息聚合 200k）+ 按最大块优先替换 | G#11、G§3#23 | 1 | 有（浅）D tool-result-budget 单结果 + 每批 |
| G2-17 | 空工具结果注入占位符（防 prompt 尾部空块触发停序列/整回合零输出） | G#11、G§3#21 | 1 | 无 |
| G2-18 | bash 超时自动转后台（不死进程）+ 回写 task id 与输出文件路径 | G#12、G§3#4；C§1.2、C§11.2 | 2 | 有（浅）D§1 120s/600s 超时 + 后台模式，但超时不转后台 |
| G2-19 | bash 三段式输出预算（成功内联 30k / 失败 10k head+tail / 5GB 杀进程） | C§1.2、C§1.10#5、C§11.2 | 1 | 有（浅）D§1 工具结果预算 |
| G2-20 | 命令语义表：exit code 不是布尔（grep exit 1 = 无匹配） | G#14、C§1.2、C§11.2 | 2 | 无 |
| G2-21 | 只读命令白名单的参数级永久排除（-x/--exec/-S/-F 等，各带原因） | G§4 | 1 | 有（浅）D§3 SAFE_READONLY_PROGRAMS 10 个程序硬编码 |
| G2-22 | 死循环检测 `doom_loop`（同工具同输入重复 3 次触发 ask） | C§3.2、C§3.10#2、C§11.2 | 1 | 不确定 |
| G2-23 | Read 原生支持图片 / PDF / Notebook | G#15、C§1.2 | 2 | 无（图片只支持工具回传 image） |
| G2-24 | 阅读上限「抛错 vs 截断」的实测取舍记录 | G#16、G§3#1 | 1 | 有（浅）D§1 同类取舍（返回引导文案而非静默截断） |
| G2-25 | 代码模式（模型写一段 JS 代替 N 次工具调用 + 沙箱与资源预算） | G#17、G§1.2 | 2 | 无 |
| G2-26 | 工具 schema 目录由真实 boot 生成 + completeness guard | F§2C12 | 1 | 无 |
| G2-27 | 工具调用超时是「协作式 deadline」且用 `timeoutOf` 作用域化，避免误读外层超时 | F§2C13、F§3#3 | 1 | 无 |
| G2-28 | 重复调用告警链（阈值 [3,5,8] 分级、提醒体积受限、检测键用完整规范化参数） | F§2C14、F§3#4 | 2 | 无 |
| G2-29 | 持久 PTY 作为独立工具面（open/send/read/signal/close/list） | F§2C15；D§18 | 2 | 有（浅）D§18 有 PTY 接缝，但模型工具面是一次性 bash（F#15） |
| G2-30 | 结构化编辑与视图工具（str-replace-editor / notebook-edit / codesearch） | F§2C16 | 2 | 无 |
| G2-31 | 发现层工具不经过 shell（打包 ripgrep 走 subprocess） | F§2C17 | 1 | 有（浅）D§1 rg 优先 + Node 兜底 |
| G2-32 | 按 token 预算的读工具 + 精确续读坐标与全文 token 数 | F§2B10、F§3#17 | 1 | 无 |
| G2-33 | 工具结果溢出落盘（spill）+ 精确省略元数据（exact/unknown，且不把权限失败折进 truncated） | F§2B11、F§3#7/11/28 | 1 | 无 |
| G2-34 | 工件层 artifact：超阈值落盘 + 结构化摘要 + read_section 回读 + 完整性校验 | E§2#6、E§1.2 | 1 | 无 |
| G2-35 | 大工具结果落盘 + 2000 字节预览 + `<persisted-output>` 包装 + 幂等写（flag wx） | G§1.1#5、G§3#3 | 1 | 无 |
| G2-36 | 工件损坏就明说（ArtifactCorruptionError + 「re-read source」指令 + 范围读硬顶） | E§3#9 | 1 | 无 |
| G2-37 | 同路径并发写直接拒绝 + 失败路径 destroy 流并 unlink 临时文件 | I#23、I§4#10 | 1 | 无 |
| G2-38 | 原子写（同目录 tmp + rename）与失败清理 | I#23；E§3#1；G§3#5 | 3 | 无（D 未提 write 原子性） |
| G2-39 | 文件写入串行化队列（key = canonical path，软链解析后） | H§2.1#4、H§4#15 | 1 | 无 |
| G2-40 | 文件变更订阅做 UI 增量（watcher + taskId 隔离多订阅者 + awaitWriteFinish 去抖 + 忽略清单） | I#25 | 1 | 无 |
| G2-41 | 工作区导出：先预扫体积（超限 413），并把排除清单与原始体积写进响应头 | I#26、I§4#12 | 1 | 无 |
| G2-42 | 路径逃逸防护（用 path.relative 而非前缀比较，并声明不解析 symlink） | I#27、I§4#13；D§3 | 2 | 有（深）D§3 路径门区分只读可及根/写根 + bash-escape realpath 比对 |
| G2-43 | CJK 路径下递归删除（fs.rmSync 在中文路径静默不删） | I§4#18 | 1 | 无 |
| G2-44 | 命令输出流式回显 + 单独 abort 某条命令 | I#22 | 1 | 有（浅）D§1 abort 透传；无流式回显协议 |
| G2-45 | 端口发现（进程树归属判定 + 基线固定为首次快照） | I#19、I§4#8 | 1 | 无 |
| G2-46 | tree-kill（杀整个进程组/进程树） | I#21 | 1 | 不确定 |
| G2-47 | 孤儿进程「下次启动先收尸」（PPID=1 + 命令行特征 + cwd 归属三重判定，绝不按端口盲杀） | I#20、I§4#9 | 1 | 无 |
| G2-48 | 沙箱拒绝的归因与自愈（裸报错 → 具名路径 → request_path_access 反灌白名单） | E§3#16、E§1.2 | 1 | 有（浅）D§3/§4 无后端时把裸跑写进 ask 决策文案 |
| G2-49 | 工具面四档装配（minimal / frontend / full / taiyi） | A§2.1、A§15#6 | 1 | 不确定 |
| G2-50 | 工具风险分级（low/medium/high × 自主级别） | C§4.2 | 1 | 有（浅）D§5 Guardian 高风险集合是硬编码四元组 |
| G2-51 | 搜索工具边界参数（respect_git_ignore / max_matches_per_file / total_max_matches） | C§5.2、C§10.5 | 1 | 有（浅）D§1.3 阈值硬编码 |
| G2-52 | 自文档查询工具（模型可查自身文档） | C§5.9、C§11.2 | 1 | 无 |
| G2-53 | plan mode 做成模型可调用的工具（enter/exit_plan_mode） | C§5.2、C§11.2 | 1 | 不确定 |
| G2-54 | 专有工具：第二意见推理（oracle）/ 跨库检索（librarian）/ 图像生成（painter） | C§9.2、C§9.10#2、C§11.2 | 1 | 无 |
| G2-55 | LSP 编辑后诊断过滤（只报本次编辑相关的诊断，避免全仓噪声） | E§1.2(lsp/client.ts:262,307) | 1 | 有（深）D§16 write/edit 后置诊断 |
| G2-56 | 跨进程共享 typecheck 缓存 + 文件锁 | E§1.2、E§3#6 | 1 | 无 |
| G2-57 | LSP 操作面（callHierarchy / completion / rename / codeAction / semantic tokens） | D§16.1 | 1 | 有（浅）只有 4 个操作 |
| G2-58 | LSP 诊断超时/失败要如实标注（与「无问题」可区分） | D§16.2 | 1 | 有（浅）2.5s 超时静默返回 null |
| G2-59 | LSP server 自动探测 / 健康检查 / 会话内重启 | D§16.4、D§16.5 | 1 | 有（浅）须手配 DALUO_LSP_SERVERS，无探测无重启 |
| G2-60 | LSP 配置字段可达性（cwd/env/timeoutMs 能真正生效） | D§16.3 | 1 | 有（浅）字段存在但解析不认 |
| G2-61 | 编辑/写后自动 typecheck 注入 | E§1.2(lsp/client.ts:57) | 1 | 有（浅）D§16 诊断注入，无 typecheck |
| G2-62 | LSP 作为模型工具面（跳转/引用/诊断） | A§2.2 | 1 | 有（浅）D§16 四操作即工具面 |

## 3. 会话与持久化（格式 / 迁移 / 恢复 / rewind / 快照 / 分支）

| # | 机制 / 缺口条目 | 来源 | 有 N 家 | daluo 现状（依据） |
|---|---|---|---|---|
| G3-01 | 事件格式代际 + 相邻迁移链 + 整代独占发布（已提交代际永不覆盖） | F§2A1、F§3#2 | 2 | 无（D 只有版本字段，无迁移链） |
| G3-02 | 未知事件类型的方向感知拒绝 + `ignorable` 信封（「日志比代码新」这一维） | F§2A2、F§3#1 | 2 | 无 |
| G3-03 | 增量投影缝（可注册纯 fold 单元 + per-session watermark 缓存 + 变更通知） | F§2A3 | 1 | 无（D fold 是全量重放） |
| G3-04 | 撕裂 turn 的确定性修复（synthetic closer：TOOL_NOT_STARTED / TOOL_OUTCOME_UNKNOWN / step-end / turn-end，幂等） | F§2A4、F§3#19 | 1 | 无（D 只有 torn-tail 截断，无语义级 turn 闭合） |
| G3-05 | durable inbox（输入队列也是事件，可重放重建） | F§2A5、F§3#21 | 2 | 无（D 输入队列是进程内运行态） |
| G3-06 | 协议化外部会话导入（Claude Code / Codex 历史导入、去重、resync） | F§2A6 | 1 | 无 |
| G3-07 | 行级校验和（sha256 前 16，注释解释为何不用 CRC32）+ 首批同步落盘 + 批写窗口 | E§2#2、E§3#2 | 1 | 无 |
| G3-08 | 原子写（同目录 tmp + rename，0600）+ 崩溃残留 tmp 回收（按 mtime 超时扫 `*.tmp`） | E§2#2、E§3#1 | 3 | 无 |
| G3-09 | 写失败回滚到写前 size，且回滚失败不吞掉原始写错误；torn tail 只容忍最后一行 | F§3#20；D§19 | 2 | 有（深）D§19 log-io.ts:110-137 |
| G3-10 | 反向 JSONL 扫描器（从文件尾读最后 N 条，不必全量加载） | G#27 | 1 | 无 |
| G3-11 | 结构化存储 + 事件序列索引与 JSONL 双轨（热路径查询走 SQLite） | G#28 | 1 | 有（浅）D§19 派生索引不得进真相路径；无热路径事件序列索引 |
| G3-12 | 文件状态快照 / rewind（「回到某回合的文件状态」是一等公民） | G#24；F§2H35；C§1.4、C§5.4、C§7.4、C§3.4、C§11.4 | 7 | 无 |
| G3-13 | 影子 git 快照（独立 `--git-dir` 不碰用户 .git、scoped 路径、未跟踪 >2MB 不入、per-key 锁） | F§2H35、F§3#18；G§1.3#3、G§3#18 | 2 | 无 |
| G3-14 | 消息级 revert / unrevert / cleanup | F§2H35、F§3#6 | 1 | 无 |
| G3-15 | rewind 的五种粒度动作（恢复代码+对话 / 只对话 / 只代码 / 从此摘要 / 摘要到此） | C§1.4、C§11.4 | 1 | 无 |
| G3-16 | checkpoint「重新提议原工具调用」让你选择重跑/修改/忽略 | C§5.4、C§11.4 | 1 | 无 |
| G3-17 | checkpoint 捕获未被 git 跟踪的文件 + 跨编辑器会话持久 + 主动提示代价 | C§7.4、C§11.4 | 1 | 无 |
| G3-18 | 压缩后可回滚到摘要之前的状态 | C§7.1 | 1 | 无 |
| G3-19 | resume 一致性自检（用 checkpoint 的 messageCount 与重建链位置比对） | G#25 | 1 | 无 |
| G3-20 | 跨项目 / 跨 worktree resume（识别同仓另一 worktree 直接续，否则给 cd 提示） | G#26 | 1 | 无 |
| G3-21 | session fork / branch（历史复制到新 session ID，原会话不变） | C§1.4、C§4.4、C§6.4、C§11.4；G#24 | 4 | 有（浅）D 有 session fork，无文件态回滚 |
| G3-22 | 会话树 + 分支摘要（回退不是删除，被放弃路径也留摘要） | H#29 | 1 | 有（浅）D 事件溯源 JSONL + fold 可直接叠加树结构 |
| G3-23 | 会话工作区体系（来源徽标 / 临时会话分组 / 隔离根占用一览 / 排序键改创建时间） | A§6.4 | 1 | 不确定 |
| G3-24 | 归档与删除语义分离（/archive 保留 transcript，/delete 永久删） | C§2.4 | 1 | 不确定 |
| G3-25 | 会话与目录绑定、并行必须走 worktree | C§1.4、C§11.4 | 3 | 不确定 |
| G3-26 | worktree 隔离作为会话能力（create/remove/reset + 具名错误） | F§2H36、F§1.2(sirius worktree)；C§10 补充 | 4 | 无 |
| G3-27 | 会话分享 / 云端会话 + 可见性控制（manual/auto/disabled、unlisted/private） | C§3.4、C§9.4、C§11.4 | 2 | 无 |
| G3-28 | 线程跨端续接（web/CLI/桌面/移动共享同一线程，`T-` ID） | C§9.4、C§11.4 | 1 | 无 |
| G3-29 | 多人协作（Multiplayer / Space、语音视频） | C§11.4 | 1 | 无 |
| G3-30 | JSONL 崩溃安全（header 与首个事件写进同一次 append；恢复时以分片为真相、索引只当缓存；三种损坏分别处理并记 notes/repaired） | I#28、I§4#2/3 | 1 | 有（浅）D§19 版本头 + fsync + torn tail |
| G3-31 | 「先落盘，失败则内存与 seq 都不前进」——磁盘是真相，内存是投影 | I#29 | 1 | 有（深）D§19 先落盘 fsync 再投影 |
| G3-32 | 记录器绝不抛（所有记录方法包 safe()，失败降级 warn） | I#30 | 1 | 不确定 |
| G3-33 | 冻结的线上契约文件（只放类型与常量、不 import 内部实现、只增不改；全量 payload 不进通道用 seq 回查） | I#31 | 1 | 无 |
| G3-34 | 单事件体积上限（按事件类型可覆盖）+ 事件入队前 JSON 快照 | I#32 | 1 | 无 |
| G3-35 | 事件溯源「没有第二真相」（派生索引不被真相路径读取） | D§19 | 1 | 有（深）D§19 C5 约束 |
| G3-36 | 进程内状态逐条声明豁免（约 20 处「进程内运行态/可丢弃」注释） | D§19 | 1 | 有（深） |
| G3-37 | 每会话单调 seq + `getEvents(since)` 可重放 + viewer 退订绝不中止运行 + 审批按 requestId 双向解 | E§1.2(server/session-manager.ts) | 1 | 有（深）D§19 |
| G3-38 | 损坏行 fail loud（「一条损坏的真相必须让使用者知道」） | F§3#20 | 1 | 有（深）D§19 |
| G3-39 | 「会话真相 = 事件日志」的端到端可执行验收（replayFile / renderSession） | F§1.3(src/replay/) | 1 | 无 |
| G3-40 | transcript 格式「不是稳定接口、可能变化」的显式声明 | C§2.4 | 1 | 不确定 |

## 4. 记忆与检索（准入 / 失效 / 分层 / 混合检索 / 长期一致性）

| # | 机制 / 缺口条目 | 来源 | 有 N 家 | daluo 现状（依据） |
|---|---|---|---|---|
| G4-01 | 记忆准入闸：LLM 统一裁决 + 结构性硬闸（必须能回答「可迁移到哪」）+ fail-closed（LLM 不可用宁缺毋滥，不回退正则直写） | E§2#8、E§1.2(memory/essence-gate.ts) | 1 | 无 |
| G4-02 | 闸门反馈闭环（admit 零召回率 / reject 复现 → 判闸门偏宽或偏严） | E§1.2(memory/gate-ledger.ts) | 1 | 无 |
| G4-03 | 召回效能账本（adopted / rejected / contradicted） | E§1.2(memory/recall-efficacy.ts) | 1 | 无 |
| G4-04 | 失效标记而非删除（invalidate-don't-delete），且记忆是可授权对象并可撤销 | A§3.2、E§1.2(unified-memory supersede/invalidate)；D§7.1 | 2 | 无（D§7.1 字段是死字段，无写入口） |
| G4-05 | 记忆有效性窗口字段（validFrom/validTo/supersededBy/invalidatedAt/invalidatedReason） | D§7.1 | 1 | 无（schema 有、两个写入者都不设置） |
| G4-06 | 显式 forget / invalidate 工具（当前 daluo 全仓 0 命中） | D§7.1、E§1.2 | 2 | 无 |
| G4-07 | 记忆分层 / 向量检索 / 去重 | D§7.2、E§1.2 | 3 | 无（spec 列为 Out of Scope） |
| G4-08 | 混合检索栈：BM25 + 向量 + RRF 融合 + tree-sitter 定义级分块 + 路径显著性 | E§2#14、E§1.2(search/) | 2 | 无（D§8 是 n-gram FTS） |
| G4-09 | FTS5 查询构造的实战取舍（原文短语引号防 crash parser、OR-join 而非 AND-join、CJK） | F§2F27、F§3#13 | 1 | 有（深）D§8 中文 bigram + 单字解决 unicode61 缺陷 |
| G4-10 | 检索结果的结构化回指（`<memory_citation>` 块 + rollout_ids/entries） | F§2F28 | 1 | 无 |
| G4-11 | 记忆路径的两段式逃逸防御（sanitize 拒 null/URL 编码/NFKC/绝对路径 + resolve 后 realpath containment 防前缀与 symlink 攻击） | F§2F29 | 1 | 无 |
| G4-12 | 可丢弃派生索引的物理表达（每进程一份、由 launcher 拥有） | F§2F30 | 1 | 有（浅）D§8 derived-index C1–C6 已落地 |
| G4-13 | 跨会话检索的召回面如实回显（filesScanned / 只扫了 N / 总 M） | D§8.1、D§8.2 | 1 | 有（浅）静默截断到最近 50 会话且丢弃 filesScanned |
| G4-14 | 检索排序含 IDF 与时间衰减 | D§8.3 | 1 | 有（浅）纯词元计数 |
| G4-15 | 「索引 + 主题文件」两层长期记忆 + 注入硬预算（索引只放一行指针，正文独立文件，前 200 行注入） | H#1、H§2.2#2 | 2 | 无 |
| G4-16 | 记忆提取走「完美 fork」（同 system prompt / 工具集 / 模型 / 消息前缀）以复用 prompt 缓存 | H#2、H§2.2#1 | 1 | 无 |
| G4-17 | 记忆/内部写入的安全区 + 越界拒绝回灌（拒绝但不崩，把理由喂回模型继续） | H#3、H§2.2#3 | 1 | 有（浅）D§7 scrub.ts fail-closed 拒写纯敏感内容 |
| G4-18 | 记忆的「不该记什么」负面清单 + 反直觉追问（即使用户要求保存也要反问） | H#8 | 1 | 无 |
| G4-19 | 溯源即准入（每条记忆挂来源，无源不写入；冲突按来源新旧/置信度裁决） | H#7、H§2.4#1 | 2 | 无 |
| G4-20 | 后台提取的节流 / 手动写入互斥 / 并发保护 / 触发即推进窗口游标 | H§2.2#1、H§4#1/2 | 1 | 有（浅）D§7 auto-memory 每轮最多 4 条 |
| G4-21 | 记忆按 git common dir 归集（同一仓库的所有 worktree 共享） | H§4#3 | 1 | 不确定 |
| G4-22 | auto memory 四类（user/feedback/project/reference）+ frontmatter type | C§1.6、C§11.5 | 1 | 无 |
| G4-23 | 记忆索引体积上限与超限提示（前 200 行或 25KB，超限写入仍成功但要求重写索引） | C§1.6、C§11.5 | 1 | 无 |
| G4-24 | 记忆生成的节流与卫生（后台异步、跳过活跃/短命会话、字段级 secret 脱敏、按剩余配额阈值跳过、外部上下文会话不参与） | C§2.6、C§2.10#5、C§11.5 | 1 | 无 |
| G4-25 | 记忆按归属路由到三个层级 + 显式禁止跨层重复 | C§5.6、C§11.5 | 1 | 无 |
| G4-26 | `/memory show` 打印拼接后的完整记忆（可核对究竟给了模型什么） | C§5.6、C§11.5 | 1 | 无 |
| G4-27 | 规则文件的「惰性包含」（frontmatter globs：只有读过匹配文件才纳入） | C§9.6、C§11.5 | 1 | 无 |
| G4-28 | 规则体积的显式字符预算（初始 80,000 / 动态 40,000 字符） | C§4.6、C§11.5 | 1 | 无 |
| G4-29 | 规则文件字节上限与截断语义（project_doc_max_bytes 32KiB 停止追加；单文件 4MiB 超则整份跳过） | C§2.6、C§1.6、C§11.5 | 2 | 不确定 |
| G4-30 | 规则引用支持远程 URL（5s 超时）+ glob 批量纳入 | C§3.6、C§11.5 | 1 | 无 |
| G4-31 | JIT 上下文文件（工具触达某目录时才向上扫描加载该层指令） | C§5.6、C§5.10#5、C§11.5 | 1 | 无 |
| G4-32 | 分层 / 嵌套规则加载（拼接 vs 覆盖的差异化语义） | C§10.2、C§4.6、C§2.6、C§9.6 | 8 | 不确定 |
| G4-33 | AGENTS.md 兼容与回退文件名（AGENT.md / CLAUDE.md / 可配 fallback 列表） | C§2.6、C§4.6、C§9.6、C§3.6 | 4 | 不确定 |
| G4-34 | 记忆的自动注入分层：自动注入只带治理/约束类，旧问题与旧文档走显式召回 | A§3.1、A§3.2 | 1 | 有（浅）D§7 context-block 每轮 5 条 / 会话 20 条预算 |
| G4-35 | 信息素 / stigmergy（沉积与查询，默认半衰期 7 天，文件级「前人足迹」） | E§1.2(context/stigmergy.ts)、E§2#13 | 1 | 无 |
| G4-36 | adaptive STM（意图/实体签名变化才刷新，8 轮压力重评） | E§1.2(memory/adaptive-stm.ts) | 1 | 无 |
| G4-37 | 知识链校验（validateKnowledgeChains）与 supersede/prune | E§1.2(unified-memory.ts:555) | 1 | 无 |
| G4-38 | 未兑现承诺的账本与断线检测（伏笔状态机：plant/resolve/checkBroken + 阈值告警 + 产出 ops 交编排层） | H#5、H§2.3#1、H§4#9 | 1 | 无 |
| G4-39 | 跨会话「角色/世界状态」由 host 主动喂给 agent（同一份结构化数据同时服务人与 agent） | H#4、H§2.3#2 | 1 | 无 |
| G4-40 | 把主观质量变成可计算漂移指标（零 LLM 特征提取 → 归一化 → 1−余弦，超阈值产 critical note） | H#6、H§2.3#3 | 1 | 无 |
| G4-41 | 负面清单式风格约束（禁用词表 + 「太圆满 = AI 味」，出现即失败） | H#24 | 1 | 无 |
| G4-42 | 多路召回合并 rerank（结构化/summary/vector/timeline 四路 → 同章合并 → 远章稳定优先 → 限流 5 章） | H§2.3 | 1 | 无 |
| G4-43 | contextual embedding（先让 LLM 给片段写 20-40 字上下文前缀再 embed） | H#11、H§2.4#5 | 1 | 无 |
| G4-44 | 标注即 few-shot 即测试集（用户标 5-10 个 chunk，同时当 prompt 与 test case） | H#10、H§2.4#4 | 1 | 无 |
| G4-45 | 名归一：权重驱动正名选择 + 只认用户别名集、拒绝 LLM 抽的 aliases（防噪声错并） | H§2.4#2、H§4#13 | 1 | 无 |
| G4-46 | 领域插件注册表（entry points + 配置 + 热重载，内核领域中立） | H#9、H§2.4#3 | 1 | 无 |
| G4-47 | 知识图谱 / 实体画像（Mention 冻结模型，属性字段必挂原文出处） | H§2.4#1 | 1 | 无 |
| G4-48 | 文件访问偏好引擎（Physarum 黏菌 + 传播激活多跳衰减） | E§1.2(repo/physarum-engine.ts、meridian-graph.ts)、E§2#11 | 1 | 无 |
| G4-49 | 代码图（Meridian SQLite 符号图 + 框架特化抽取） | E§2#11、E§1.2(repo/) | 1 | 有（浅）D 荣誉提名 repo_graph（需手工建索引、只支持 TS、收益未核实） |
| G4-50 | 外科手术式上下文整形（per-file ≤20%、测试 ≤15%、低置信诚实标注） | E§1.2(repo/surgical-shaper.ts) | 1 | 无 |

## 5. 编排与多代理（隔离 / 嵌套 / 回传 / workflow 数据流 / 交付验证）

| # | 机制 / 缺口条目 | 来源 | 有 N 家 | daluo 现状（依据） |
|---|---|---|---|---|
| G5-01 | 子代理以独立 worker 会话承载（独立上下文窗口、独立工具集、只回最终结果） | C§10.11、C§1.5、C§4.5；A§4.1 | 8 | 有（深）D§10 跑真实 AgentRunner/EventLog/持久 JSONL |
| G5-02 | 子代理嵌套深度可配（0 / 1 / 2 / 3 层 + 环境变量） | C§1.5、C§3.5、C§11.4、C§10.3 | 4 | 有（浅）D§10.1 硬编码单层（TEAM_MAX_DEPTH=1） |
| G5-03 | 明确禁止子代理嵌套（并把「即使给 `*` 通配也看不到其它 agent」写死） | C§4.5、C§5.5、C§11.4、C§10.3 | 3 | 有（浅）daluo 亦为单层（D§10.1） |
| G5-04 | 子代理并发上限与槽位规则（默认 20 + 可配 + 谁占槽谁豁免） | C§1.5、C§11.4 | 1 | 无 |
| G5-05 | 子代理上下文传播粒度（fork_turns = none/all/N） | G#29 | 1 | 无 |
| G5-06 | 子代理会话可续跑（task_id 续同一子会话 / resume subagents） | G#29、C§6.5 | 3 | 无 |
| G5-07 | worktree 隔离作为子代理的一等参数（isolation: worktree，结束回传路径） | G#30；F§2H36 | 3 | 无 |
| G5-08 | 子代理输出扫描（prompt-injection 形状检测：插反斜杠 + 标记行，明确不判断恶意性） | C§1.5、C§1.10#4、C§11.4 | 1 | 无 |
| G5-09 | 子代理禁止提问（AskUser 禁用、遇阻塞回报而非提问） | C§4.5、C§4.10#3、C§11.4 | 1 | 无 |
| G5-10 | 子代理模型暴露给 hook（便于成本/策略拦截） | C§6.9、C§11.4 | 1 | 无 |
| G5-11 | 子代理工具隔离作为架构级特性（脱离单一全局工具注册表 + 内联专属 MCP） | C§5.5、C§11.4 | 1 | 有（浅）D§10 用 registry.child()+restrict() 收窄 |
| G5-12 | 内置子代理的设计动机成文（逐个解释为何该操作适合被隔离） | C§6.5、C§11.4 | 1 | 无 |
| G5-13 | worker / validator 双角色 + 分别指定模型与推理档 | C§4.5、C§4.10#4、C§11.4 | 1 | 有（浅）D 编排原语有 budget，但无角色双轨 |
| G5-14 | 远端执行作为一等模式（-ox / runner / in-cloud / 云端 agent） | C§9.8、C§11.4 | 2 | 无 |
| G5-15 | Mission Mode（多 agent 编排入口，需高自主级别） | C§4.5 | 1 | 无 |
| G5-16 | 异步子代理 registry 生命周期（淘汰、上限、进程重启后的结果可查） | D§10.2、D§10.3 | 1 | 有（浅）tasks Map 只增不删、reply 常驻内存、重启即丢 |
| G5-17 | 异步子代理结果落自己的日志并在 resume 时重建 | D§10.3 | 1 | 有（浅）异步结果不进主事件日志 |
| G5-18 | workflow 依赖边是数据管道（上游 result 注入下游 prompt） | D§11.1 | 1 | 有（浅）dependsOn 只是 barrier |
| G5-19 | workflow per-agent 跳过 / 重试 / journal 缓存 / 精确 resume（失败节点不返回缓存） | F§2E24；H#17、H§4#4 | 2 | 有（浅）D§11.3 无重试、无缓存 |
| G5-20 | workflow 的 token 预算门（超限抛错终止） | H#19；D§14.4 | 2 | 有（浅）workflow 有 budget 参数，council 无 |
| G5-21 | 编排的并发闸 + 优雅 drain | H#19 | 1 | 无 |
| G5-22 | workflow 节点级 role 声明（复用子代理角色机制） | D§11.3 | 1 | 有（浅）node 工具面靠 subagentTools 名字过滤 |
| G5-23 | workflow 条件 / 循环 / 嵌套 / 断点续跑 | D§11.3 | 1 | 无（spec 明确 Out of Scope） |
| G5-24 | 阶段间契约：单一 schema 源 + 每角色一个输出契约 + 三层降级解析（失败带 rawPreview） | H#13、H§2.3#4 | 1 | 无 |
| G5-25 | `degraded` 信封（status ok/degraded + spans）而非 throw | H#13、H§2.3#4 | 1 | 无 |
| G5-26 | 工具调用级 guard（角色白名单 + zod 入参校验 + 自定义规则链，首条拒绝即返回 reason） | H#14 | 1 | 无 |
| G5-27 | 确定性 host 校验 + LLM 兜底提取 + 重校验闭环 | H#15、H§2.3#2 | 1 | 无 |
| G5-28 | 单轮 Arbiter（事实进、结构化决策出、每次落盘、解析失败标 error 不与真 pass 混淆） | H#16、H§2.3#5 | 1 | 有（浅）D§14 council 是多轮讨论 |
| G5-29 | 结构化输出用「必须调用工具」而非解析文本（createStructuredOutputTool + 反向扫消息兜底） | H#18 | 1 | 有（浅）D§2 structured.ts 有 schema 校验 + 错误回喂 |
| G5-30 | council 席位失败补偿与裁决闭环（失败席位记档、聚合继续；不保证任务被执行回执） | D§14.1、D§14.2 | 1 | 有（浅） |
| G5-31 | council 投票 / 权重 / 人数可配（当前固定 3 柱且缺省席位名硬编码） | D§14.3 | 1 | 有（浅） |
| G5-32 | 议会级 token/时长预算闸 | D§14.4 | 1 | 有（浅）无 budget 参数 |
| G5-33 | Agent Team 的 durable roster + task board + mailbox 事件面 | F§2E23 | 1 | 有（浅）D§17 Team 深（1526 行）但 roster/结果进程内 |
| G5-34 | 定时自唤醒（会话内 after_seconds / at / every_seconds） | F§2E25；C§7.8 | 3 | 无 |
| G5-35 | 外部事件入站（webhook：可信规则 → 起新会话） | F§2E26 | 2 | 无 |
| G5-36 | 多 agent 协调模式（coordinator）与并行批处理 skill | G§1.1 | 1 | 无 |
| G5-37 | 子代理成本可见性（按子代理分别统计 token 与花费） | C§7.5 | 1 | 无 |
| G5-38 | 沙箱内 agent 与宿主的职责切分（控制面交互 / 控制面治理 / 数据面执行） | I§2.4 | 1 | 有（浅）D 单进程单职责，不存在跨机切分 |
| G5-39 | 运行内冻结（技能/钩子在每条消息开始时取用一次并冻住） | I#34 | 1 | 无 |
| G5-40 | 多通道路由（pre-init / macro / conversation / fast 按工作区状态分派） | I#41 | 1 | 无 |
| G5-41 | 引擎侧扇出并行（因模型侧 subagent 串行，只能引擎侧并行；每轮独立 abort key） | I#42 | 1 | 有（浅）D§11 拓扑分波 + 并发 8 |
| G5-42 | 并发执行器不抛第一个错误，等全部跑完再聚合抛 + 启动错峰 | I#40 | 1 | 无 |
| G5-43 | 工作区快照 / 确认 / 回滚三态（看标记文件而非结果文件是否存在） | I#43 | 1 | 无 |
| G5-44 | ask / user-question 全生命周期（替换旧 ask 先 deny 旧 pending、resolve 去重、超时用推荐项自动作答、abort 联动、已答 ask 定时清理） | I#44 | 1 | 有（浅）D§6 escalation 需 askUser 通道否则 fail-closed |
| G5-45 | 中断语义显式化（告诉模型「上一回合被人为打断、后台可能还在跑、工具可能只执行一半」） | G#40 | 2 | 无 |
| G5-46 | abort 收尾仍按盘上事实判交付（产物已落盘则标 passed + deliveredOnAbort） | E§3#13、E§2#5 | 1 | 无 |
| G5-47 | 交付验证硬门族（主控侧重跑 worker 验证 / 波间门 / 证据门 / GREEN-YELLOW-RED 归因交付门） | E§2#3、E§1.2、E§3#11/12 | 1 | 有（浅）D§13 completion-guard 是唯一硬闸 |
| G5-48 | 假绿检测（worker 声明 exit 0 + 0 passed 判为无效验证；只读 worker 跳过码门；环境问题不记模型能力惩罚） | E§3#11、E§2#3 | 1 | 无 |
| G5-49 | 中途达标短路 + 义务守卫（与批末聚合同参判定，且给对抗性验证者留出证据） | E§3#12 | 1 | 无 |
| G5-50 | 审查模型与施工模型分离（避免同一个模型既写又审自己） | A§4.2 | 1 | 不确定 |
| G5-51 | 多席联合会审（/review max 五席联合，测试绿不算数、复现通过才算） | A§4.2 | 1 | 有（浅）D§14 council 固定 3 席 |
| G5-52 | 波次执行 + 逐波验收 | A§4.1 | 1 | 有（浅）D§11 拓扑分波 + barrier |
| G5-53 | 只读 / 可写代理分权 | A§4.1、A§15#7 | 1 | 有（深）D§10 角色解析 + registry 收窄 |
| G5-54 | 委派时用 git worktree 做文件系统隔离 | A§4.2 | 2 | 无 |
| G5-55 | 子代理独立模型路由（按任务类型选模型） | A§4.1、A§4.2 | 2 | 不确定 |
| G5-56 | 交付门禁（/goal 模式围绕目标自动续跑直到门禁通过） | A§4.2 | 1 | 有（浅）D§13 goal + plan-guard |

## 6. 权限 / 沙箱 / 安全 / 审批

| # | 机制 / 缺口条目 | 来源 | 有 N 家 | daluo 现状（依据） |
|---|---|---|---|---|
| G6-01 | 权限 profile 三档 + bash 五步判定（禁命令子串 → 逃逸解析 → DSL first-match → ask 规则 → profile gate）+ 路径门区分只读可及根与写根 | D§3 | 1 | 有（深）D§3 |
| G6-02 | OS 沙箱平台链 + enforcement 如实标注（seatbelt/unshare = partial，bwrap = full） | D§4；E§2 判定口径 | 3 | 有（深）D§4 |
| G6-03 | 沙箱探针真跑生产 profile 形状产物（不是 --version），失败降级有明确指纹 | D§4 | 1 | 有（深）D§4 sandbox.ts:109-118,226-256 |
| G6-04 | 跨平台后端缺失如实记为缺口（win32 零后端，SANDBOX_CHAINS.win32 = []） | D§4、D 未核实项#4；E§3#16 | 2 | 有（浅）明确记为缺口，未在 Windows 核实 |
| G6-05 | 沙箱策略文件化 + 分层（base / network / preferences / read-only-platform-defaults 四份 .sbpl）+ policy_transforms 权限投影 | G#23 | 1 | 不确定 |
| G6-06 | `RunnerFailureRule{allowedExitCodes, runnerFailureSignatures, informationalLines}`：用可表达的类型写「哪一行是非致命的」 | F§2D18、F§3#5 | 1 | 无 |
| G6-07 | 沙箱失败的分类顺序（退出码门控 → 大小写不敏感整行精确排除信息性行 → 才认致命签名） | F§3#5 | 1 | 无 |
| G6-08 | 审批不削弱沙箱；沙箱启动前被拒走 spawn-error 通道而非文本匹配 | F§2D19 | 1 | 有（浅）D§3/§4 无后端时把裸跑写进 ask 文案 |
| G6-09 | SSRF 硬约束先于审批缓存（内网/回环直接拒、不触发 ask、不进缓存；缓存只跳过审批，SSRF 每次重跑） | F§2D19、F§3#14 | 1 | 无 |
| G6-10 | 网络出口策略与「首次访问某域」的规则化（批准过的域名存成规则重新注入上下文） | G#22、C§2.3 | 2 | 无 |
| G6-11 | 网络双开关的语义矩阵（network_access 是否给出网 × network_proxy 是否按域名强制） | C§2.3、C§2.10#2、C§11.3 | 1 | 无 |
| G6-12 | 域名策略 + CIDR 支持 + 默认阻断私网/RFC1918 与云元数据端点（防 SSRF）+ URL 路径不参与匹配 | C§6.3、C§6.10#1、C§11.3 | 1 | 无 |
| G6-13 | WebFetch 预批准域名不进入沙箱网络白名单（GET-only，防 POST 外泄） | G§4 | 1 | 无 |
| G6-14 | 跨域重定向一律不自动跟随（把是否信任新域交回权限系统） | G§4 | 1 | 无 |
| G6-15 | 命令级规则语法（多种形态：通配 / Starlark / 模式对象 / 三层名单 / TOML 优先级 / glob） | C§10.10、C§1.3 | 8 | 有（深）D§3 bash-rules token 前缀 DSL |
| G6-16 | Starlark 规则引擎：按参数列表匹配、支持字面量并集、`match`/`not_match` 载入期当单元测试、`justification` 随规则传播、`execpolicy check` 预检 | G#18、C§2.3、C§2.10#1、C§11.3 | 1 | 有（浅）D§3 有 DSL，无 justification/自测/预检 |
| G6-17 | tree-sitter 复合命令拆分（纯字面词 + 安全操作符时拆条独立评估，最严格者胜；并列出「何时不拆」） | C§2.3、C§2.10#1、C§11.3；G#18 | 1 | 有（浅）D§3 bash-rules 含元字符则保守不分词 |
| G6-18 | 三层命令名单 allow / deny / **block**（永不执行、无提示、`--skip-permissions-unsafe` 也不能绕过） | C§4.3、C§4.10#1、C§11.3 | 1 | 有（浅）D§3 DEFAULT_FORBIDDEN 仅 5 条子串 + 2 条规则 |
| G6-19 | blocklist 先解析出实际被调用的程序再匹配（挡住 bash -c、绝对路径、引号技巧、命令替换） | C§4.3、C§4.10#1、C§11.3 | 1 | 有（浅）D§3 部分靠子串启发式 |
| G6-20 | 命令前缀推导（fig spec 驱动的「命令 + 子命令」深度推导及覆盖表） | G#21 | 2 | 无 |
| G6-21 | 审批决策缓存 + 重试来源标记（retry_reason 避免重问） | G#19 | 2 | 无 |
| G6-22 | 审批缓存的命令规范化（复杂脚本用哨兵前缀 + 原文，宁可缓存不命中也不误判） | G§1.2#4、G§3#15 | 1 | 无 |
| G6-23 | 规则遮蔽检测（unreachable rule：你这条 allow 永远不会生效） | G#20 | 1 | 无 |
| G6-24 | 拒绝熔断（连续/累计拒绝到阈值就退回询问） | G#20 | 1 | 无 |
| G6-25 | 参数级权限匹配（Agent(model:opus) / Bash(run_in_background:true)，并明确不可匹配主内容字段） | C§1.3、C§11.3 | 1 | 不确定 |
| G6-26 | 权限提示可加注释（选 Yes 注释在动作后发给模型，选 No 作为拒绝理由） | C§1.3、C§11.3 | 1 | 无 |
| G6-27 | 工作区外路径作为独立权限域（home 展开只是写法糖、不改变边界；被允许目录继承工作区默认值） | C§3.3、C§11.3 | 1 | 有（浅）D§3 区分只读可及根与写根 |
| G6-28 | 「always 批准」的范围由工具自己申报（不是 UI 猜未来会批准哪些模式） | C§3.3、C§3.10#4、C§11.3 | 1 | 无 |
| G6-29 | 授权总览四类聚合 + 逐项可撤销（含记忆授权） | A§5.3、A§3.2 | 1 | 有（浅）D§6 escalation 无 TTL/降档/审计摘要 |
| G6-30 | 会话级权限三档热切 + 会话继承全局默认档 | A§5.3 | 1 | 有（浅）D§6 CLI 侧可双向切档，agent 侧只能升 |
| G6-31 | 出界路径「首触即授」与跨盘写入的全局横幅提醒 | A§5.3 | 1 | 无 |
| G6-32 | 全自动模式下仍生效的硬边界（沙箱边界 / 敏感文件硬墙 / 破坏性命令门禁 / git 检查点回滚均不被审批豁免） | A§5.2、A§15#10 | 1 | 有（浅）D 无后端时把裸跑明显写进 ask 决策文案 |
| G6-33 | 敏感文件硬墙与破坏性命令规则集 | A§5.2、A§5.4 | 1 | 有（浅）D§3 DEFAULT_FORBIDDEN 5 子串 + 2 规则 |
| G6-34 | 「能力声明 ≠ 安全边界」的明确表态（Skills 的 allowed-tools 不可当安全边界） | C§4.7、C§11.3 | 1 | 无 |
| G6-35 | 「Auto-review 不是安全边界」的独立免责小节 | C§6.3、C§11.3 | 1 | 无 |
| G6-36 | 组织级 deny 不可被用户 Allow always 覆盖（提示标 organization policy） | C§4.3、C§11.3 | 2 | 无 |
| G6-37 | 硬编码保护路径清单（含「哪些配置目录反而可写」：防改策略而非防加能力） | C§6.3、C§6.10#2、C§11.3 | 1 | 有（浅）D§4 seatbelt/bwrap 自有 profile |
| G6-38 | 沙箱作用域 per-command vs whole-process（后者含 MCP 传输/子代理/自身网络请求，无法建立则拒绝启动） | C§4.3、C§4.10#2、C§11.3 | 1 | 有（浅）D§4 平台链按命令包裹 |
| G6-39 | hook 本身也在沙箱内执行（沙箱无法建立则 hook 被阻止而非在宿主机跑） | C§4.9、C§4.10#2、C§11.3 | 1 | 无（daluo 无外部 hook） |
| G6-40 | 沙箱注入的环境变量与 UID/GID 处理、沙箱内检视工具 | C§6.3、C§5.3 | 2 | 不确定 |
| G6-41 | 多种 OS 沙箱实现（Seatbelt / Docker-Podman / Windows 原生 / gVisor-runsc / LXC-LXD） | C§5.3、C§5.10#3、C§11.3 | 1 | 有（深）D§4 seatbelt + unshare + bwrap 三后端 |
| G6-42 | 环境脱敏是 spawn 的默认动作（scrubbedParentEnv 丢弃 KEY/SECRET/TOKEN/PASSWORD） | F§2D21 | 2 | 不确定（D 未提及 env 脱敏） |
| G6-43 | LLM 裁决的权限守卫「自身不可作恶」（guardian 的 toolAllowlist 为空、不注册进 agent 表、结论走 structured output） | F§2D20 | 1 | 有（浅）D§5 Guardian 存在，但「自身构造约束」需核实 |
| G6-44 | Guardian 审查的上下文完整性（给会话历史/workspace 事实/diff，而非只有 toolName + input JSON） | D§5.1 | 1 | 有（浅）单轮无上下文判定 |
| G6-45 | 高风险工具集合声明驱动（复用 Tool 元数据，而非硬编码四元组） | D§5.2 | 1 | 有（浅）硬编码 edit/write/multiedit/bash |
| G6-46 | Guardian「需人确认」结论通道可上抛（而非降级成 error） | D§5.3 | 1 | 有（浅）review 被降级为 {kind:'error'} |
| G6-47 | Guardian 审查结论按输入指纹复用（避免每次高风险调用多一次 LLM 往返） | D§5.4 | 1 | 有（浅）无缓存无指纹复用 |
| G6-48 | Guardian 断路器的量化参数（3 次/60s 半开，失败 fail-closed deny） | D§5、D§5 guardian.ts:28-60 | 1 | 有（深） |
| G6-49 | 权限判定三决策点共用同一函数 + 逐组合对账判据（防抄一份逻辑漂移） | D§3 | 1 | 有（深） |
| G6-50 | 只读白名单可配（当前 10 个程序硬编码，常用只读命令被迫走 ask） | D§3.1 | 1 | 有（浅） |
| G6-51 | plan 模式只读白名单在无 OS 沙箱后端时的退化语义 | D§3.2 | 1 | 有（浅） |
| G6-52 | 权限升级的 TTL / 一次性授权 / 降档 / 升级后审计摘要 / 可授权动作范围 | D§6 | 1 | 有（浅）只升不降，「临时提升」实为整会话有效 |
| G6-53 | 审批超时与拒绝后的行为明确定义 | A§5.4 | 1 | 不确定 |
| G6-54 | 「不可检查即拦截」（无法对照规则检查的工具直接拦掉）与设置文件自身受保护 | C§4.3、C§11.3 | 1 | 无 |
| G6-55 | 非交互下违规自动拒绝、不提示、不挂起；交互下弹提示（含 60s 自动拒绝超时） | C§4.3、C§11.3 | 1 | 无 |
| G6-56 | 审批人可外包给 reviewer 子代理（+ 本地 Markdown 策略文件，不改沙箱边界） | C§2.3、C§2.10#3、C§11.3 | 1 | 有（浅）D§5 Guardian LLM 审查 |
| G6-57 | Auto Approve 的逐工具矩阵与「基础开关」语义（all files 只是扩展而非独立开关） | C§7.3、C§7.10#3 | 1 | 有（浅）D§3 profile 三档 |
| G6-58 | 重定向默认禁止 + 逐规则豁免、链式命令每条各自许可 | C§5.3、C§7.3、C§11.3 | 2 | 不确定 |
| G6-59 | 命令安全性由模型逐条打标（requires_approval）而非固定 allowlist，并诚实标注「是示例不是保证」 | C§7.2、C§7.10#2、C§11.2 | 1 | 有（浅）D§5 Guardian 硬编码四元组 |
| G6-60 | 子代理自主度裁剪（可指定 inherit/off/low/medium/high，且始终被组织上限裁剪） | C§4.5 | 1 | 无 |
| G6-61 | Unicode 隐藏字符注入清洗（NFKC + 剥离 Cf/Co/Cn + 已知区间，防 ASCII Smuggling） | G#39 | 1 | 无 |
| G6-62 | 不可信输出不得拿到环境变量与可预测路径 | F§3#7、F§3#11 | 1 | 无 |
| G6-63 | 沙箱开关与沙箱数据目录配置项 | C§1.3、C§7.3 | 2 | 不确定 |
| G6-64 | MCP capability 策略（unknown/read/write/execute/network × allow/confirm/block/require，按工具全名解析） | E§1.2(mcp/policy.ts:28)、E§3#17 | 1 | 无 |
| G6-65 | MCP 全流程 OAuth（本地回调服务器 + 自动注入 env 与 header） | E§1.2(mcp/oauth/) | 2 | 无（D§15.2 注释自述需真 IdP，静态 headers 覆盖 v1） |
| G6-66 | MCP 连接级审批门 | B:684（issue #231） | 1 | 无 |
| G6-67 | MCP 失败五分类（config/auth/network/protocol/tool_error）+ 策略前置判定 | E§1.2(mcp/failure-classifier.ts)、E§3#17 | 1 | 无 |
| G6-68 | 项目信任门（未授信剥离能力、不受信项目的 AGENTS.md 不注入） | E§1.2(config/project-trust.ts)；B:683（#234） | 2 | 不确定 |
| G6-69 | hook 可用决策阻塞动作（exit 2 / block / reject） | C§10.13、C§1.9、C§2.9 | 7 | 无（daluo 无外部 hook 决策面） |
| G6-70 | hook 执行策略可配（blocking/async、timeoutMs、retries、failureMode fail_open/fail_closed、maxConcurrency、queueLimit） | C§7.9、C§7.10#1、C§11.7 | 1 | 无 |
| G6-71 | hook 覆盖模型调用与工具选择层（可换模型、mock 响应、在 LLM 选工具前过滤工具集） | C§5.9、C§5.10#2、C§11.7 | 1 | 无 |
| G6-72 | hook 的信任模型（非 managed 的 hook 必须经用户复核并信任后才运行） | C§2.9 | 1 | 无 |
| G6-73 | 外部 hook 接入（第三方脚本/协议，可改写工具入参、阻止、追加上下文） | G#36；C§10.12、C§2.9、C§4.9 | 8 | 无（D hooks 是进程内 cordis 决策点） |
| G6-74 | hook 输出超预算自动落盘（只回填引用） | G§3#14 | 1 | 无 |
| G6-75 | 企业级集中配置（managed settings / requirements.toml / 组织策略层）+ 审计日志 | C§10.21、C§4.9、C§2.9 | 8 | 无 |

## 7. 模型与 provider 工程化（错误分类 / 重试 / 降级 / 成本）

| # | 机制 / 缺口条目 | 来源 | 有 N 家 | daluo 现状（依据） |
|---|---|---|---|---|
| G7-01 | 多协议适配层（Anthropic Messages / Bedrock Converse / Gemini / OpenAI Chat / OpenAI Responses 各自独立编码器） | G#31；E§1.2(api/) | 2 | 无（D§2.1 只有 OpenAI 兼容 /chat/completions，且是显式选择） |
| G7-02 | 把「协议」抽象成能力声明（请求/响应能力矩阵） | D§2 建议 P2 | 1 | 有（浅）spec/llm-transport.md 已写方向，代码未落 |
| G7-03 | 请求体生成参数（max_tokens / temperature / tool_choice / parallel_tool_calls） | D§2.2、D 荣誉提名 | 3 | 无（全仓 0 命中，无法控制输出长度与温度） |
| G7-04 | `stream_options: {include_usage: true}`（流式下拿到 usage） | D§2.3 | 1 | 无（流式 usage 静默缺失，连带 token 账与预算失真） |
| G7-05 | 类型化 API 错误分类（ContextWindowExceeded / QuotaExceeded / Retryable{delay} / RateLimitExceeded{delay} / ServerOverloaded / CyberPolicy / Misalignment） | G#33、G§1.2 | 2 | 有（浅）D§2 重试分类只看 HTTP 状态 |
| G7-06 | 传输层降级（WebSocket → HTTPS）+ 连接级无限重试 + 降级后重置计数 | G#32、G§1.2#5、G§3#16 | 1 | 无 |
| G7-07 | 重试延迟尊重服务端（retry-after-ms / 秒 / HTTP-date 三形态，有 header 就听服务端且折算上限） | G§3#19；D§2 | 2 | 有（深）D§2 Retry-After 支持 + 指数退避 cap 32s + jitter ≤25% |
| G7-08 | 上下文溢出的多形态识别（19 条正则 + 400/413 空 body 特例）+ 判定溢出则不重试 | G#20、G§3#20 | 2 | 无 |
| G7-09 | 11 类错误分类器 → retryable/delay/reconnect/maxRetries/stripImages | E§1.2(api/error-classifier.ts:11-37)、E§2#7 | 1 | 无 |
| G7-10 | provider-probe：写配置前先探测（/models + 最小补全；非 SSE 200 给「缺 /v1?」指引；视觉档用内置 16×16 纯红 PNG 真测） | E§1.2(api/provider-probe.ts)、E§2#7 | 1 | 无 |
| G7-11 | 并发一致性打分（conformance scorecard：多提供商行为对齐） | E§1.2、E§2#7 | 1 | 无 |
| G7-12 | 多 provider 预设与自定义端点（7 家预设 + 任意 OpenAI 兼容） | A§8.1、A§15#14；E§1.2(config/provider-presets.ts) | 2 | 有（浅）D§2.1 单一 endpoint（可配 baseUrl） |
| G7-13 | OAuth PKCE / 设备码登录 + token store（0600）+ refresh | E§1.2(auth/oauth.ts:10、device-flow.ts:11)、E§2 次级 | 2 | 无 |
| G7-14 | 本地模型发现（LM Studio 自动枚举）与 Ollama 等本地运行时接入 | G#34；C§8.7、C§8.10#? | 2 | 无 |
| G7-15 | 系统 keyring 存储凭据 | G#34 | 1 | 无 |
| G7-16 | 订阅态登录与第三方代理接入（ChatGPT 订阅 / cc-switch） | A§8.1 | 1 | 不确定 |
| G7-17 | 模型路由四因素（任务类型 / 上下文长度 / 精度要求 / 成本约束） | A§8.2、A§15#14 | 1 | 有（浅）D 无路由层（单一 provider） |
| G7-18 | reasoning effort 路由（长任务稳定性手段） | A§1.7、A§8.2 | 1 | 不确定 |
| G7-19 | 模型能力卡 + 从工具调用序列反推任务类型 + 路由指标 | E§1.2(model/capability.ts、task-inferrer.ts) | 1 | 无 |
| G7-20 | 重放感知的 token 计量与计价服务（单一服务同时服务请求前压力与 surface 压力） | F§2B7、F§1.1(llm/token-meter) | 1 | 无 |
| G7-21 | 分模型成本统计（total_cost_usd 与分模型成本，并诚实标注是客户端估算） | C§1.8、C§8.1 | 2 | 不确定 |
| G7-22 | 成本追踪按角色记账 + 定价常量 + 免费分支 | H§2.4、E§1.2(usage-aggregator) | 2 | 不确定 |
| G7-23 | 视觉桥接（主模型不支持图片时配专用视觉模型）+ 桥接失败必须明确提示、不让模型假装看见 | A§8.4、A§2.2 | 1 | 有（浅）D 截图默认对模型不可见（vision 缺省 false）、只给文件路径 |
| G7-24 | 模型目录元数据（models.dev 带入上下文窗/成本/能力） | G#8 | 1 | 无 |
| G7-25 | 流式协议的事故级处理（200 里塞 error 帧 / 网关不认 stream 回落非流式 / 头不说 SSE 但体像 SSE） | D§2 | 1 | 有（深）D§2 client.ts:372-499 |
| G7-26 | 流式 idle watchdog（超时旗子钉死 race 抖动） | D§2 | 1 | 有（深）D§2 client.ts:509-528 |
| G7-27 | 收尾「五样全空 → fail loud」不落空消息 | D§2 | 1 | 有（深）D§2 client.ts:531-564 |
| G7-28 | structured output：schema 校验 + 把校验错误回喂重试 + 不返回 undefined（修掉 fail-open） | D§2(structured.ts:53-128) | 2 | 有（深）D§2 |
| G7-29 | 空响应防护（空 tool_result 触发模型零输出的实测记录与占位符修法） | G#11、G§3#21 | 1 | 无 |
| G7-30 | 模型文件/元数据目录由生成器产出（导出 JSDoc 等新鲜度门） | F§2I41 | 1 | 无 |

## 8. 可观测性与调试

| # | 机制 / 缺口条目 | 来源 | 有 N 家 | daluo 现状（依据） |
|---|---|---|---|---|
| G8-01 | OpenTelemetry traces/metrics 出口（含会话级 telemetry metadata） | G#38；F§2G32；C§1.9、C§10.21、C§2.9 | 5 | 无 |
| G8-02 | 自研 OTLP + PII 分档 + 增量上报 + sha256 去重（默认关、opt-in） | F§2G32 | 1 | 无 |
| G8-03 | span 层级 run→step→generation→llm→tool + ALS 传播 + GenAI 语义 + CostTracker | F§2G32 | 1 | 无 |
| G8-04 | 缓存指标观测（命中率、成本、长任务稳定性导向的排查清单） | A§9.1、A§9.2 | 2 | 不确定 |
| G8-05 | CVM 指标与信息素样本两类观测对象 | A§9.1、A§9.1(observability-harness) | 1 | 无 |
| G8-06 | 指标名 / 阈值 / 采样方式 / 导出格式 / 查看位置 | A§9.1、A§14 | 0 | 无（A 记为「可观测性维度最薄的一页」） |
| G8-07 | 环境健康检查命令（rivet doctor / codex doctor / cline doctor） | A§9.2；C§2.9；C§7.9 | 3 | 不确定 |
| G8-08 | 日志落点与日志检视 CLI | A§9.2；E§1.2(diagnostics/log-locations.ts:289) | 2 | 不确定 |
| G8-09 | 调试入口（claude --debug、/debug-config、agent/debug-mode、codex debug *） | C§1.9、C§2.9、C§6.9 | 3 | 无 |
| G8-10 | 运行时自省 UI（inspector，15.6k 行，预稳定原型） | F§1.1、F§1.1 | 1 | 无 |
| G8-11 | 包自有的运行时不变量注册表（每包从伴生入口注册；空 checker/只查存在性被判非法） | F§2G33、F§3#22 | 2 | 无 |
| G8-12 | 遥测默认关闭与隐私档位（PII 分档、企业数据保留控制） | F§2G32；C§2.9 | 2 | 无 |
| G8-13 | 评测体系 / 基准脚本（文档层面） | A§9.3、A§12.4 | 0 | 无（A 全站无 benchmark 字样，列路线图） |
| G8-14 | SWE-bench 评测工具链（脚本/worker 已入库，但无落盘结果） | B 主张6(c) | 1 | 不确定 |
| G8-15 | benchmark 基建（executor/report/task-suite，仅 2 个冒烟任务集） | B 主张6(d) | 1 | 不确定 |
| G8-16 | eval harness 跑真实 agent 会话并断言 transcript + usage | H#26、H§2.1#5 | 1 | 无 |
| G8-17 | 把不变量跑成测试（中文测试名即业务规约、纯函数先 TDD、避免 mock） | H#25、H§2.3 | 1 | 有（浅）D§20 确定性套件强，但多域只有 mock |
| G8-18 | 标注即测试集（同一批标注既当 few-shot 也当 test case，产出 pass_rate） | H#10 | 1 | 无 |
| G8-19 | 失败样本落盘（7 文件 + 密钥脱敏；但语料本身不进公开仓） | B§3.3；E§1.2(failures/sample.ts) | 1 | 无 |
| G8-20 | 事故复盘体例（固定结构：Executive summary / Impact / Timeline 带事件日志 seq 证据 / Root cause / Guardrails added / Lessons） | F§2I40、F§3#12、F§4.1 | 2 | 无 |
| G8-21 | 决策记录（Agent Notes）强制 + 归档后冻结 | F§2I40 | 1 | 无 |
| G8-22 | 已知问题集中索引（天枢与 sirius 都缺：CHANGELOG 无 Known Issues，事故散在注释里） | E§4.4 | 2 | 有（浅）D 有 TODO.md 账本（4748 行 / 27 未勾） |
| G8-23 | 「折叠只有一处真相」（前端不重复实现 fold，防抖重拉 snapshot） | I#38 | 1 | 有（浅）D web server 只请求/响应，无推送通道 |
| G8-24 | 记录器绝不抛（旁路日志失败降级 warn） | I#30 | 1 | 不确定 |
| G8-25 | 崩溃安全 JSONL 的可观测性（notes/repaired 标志如实披露修复动作） | I#28、I§4#3 | 1 | 有（浅）D§19 torn tail 只容忍末行 |
| G8-26 | 会话日志导出（log export）与用量聚合 | F§1.1；E§1.2 | 2 | 无 |
| G8-27 | 假绿风险（快照套件证明的是回归的确定性回放，而不是成功行为） | F§4.1(事故0002)、F§4.4#1 | 2 | 有（浅）D§20 冒烟不稳定、被承认不能当闸 |
| G8-28 | 客户端「拉完了但没有会话」与「还在拉」的区分（连转圈都是假的） | I§4#15 | 1 | 无 |
| G8-29 | 引擎侧 trace 与推理追踪（rollout-trace） | G§1.2 | 1 | 无 |

## 9. 产品壳与集成（TUI / 桌面 / IDE / 非交互 / CI / SDK / hooks）

| # | 机制 / 缺口条目 | 来源 | 有 N 家 | daluo 现状（依据） |
|---|---|---|---|---|
| G9-01 | 非交互 / 脚本入口（-p、exec、run、-x、--message） | C§10.6；A§2.3 | 9 | 不确定 |
| G9-02 | 结构化输出（JSON / NDJSON 逐行事件流） | C§10.7、C§2.8、C§5.8、C§6.8 | 7 | 不确定 |
| G9-03 | 退出码规范（含把输入错误 42 与轮数超限 53 单列） | C§5.8、C§5.10#4、C§11.6、C§4.8 | 3 | 不确定 |
| G9-04 | 非交互下的程序化凭据（API key 环境变量；主动拒绝短命 session token） | C§10.8、C§9.8、C§11.6 | 2 | 不确定 |
| G9-05 | CI 集成与 GitHub Actions 专门文档 | C§6.8、C§7.8、C§1.8 | 3 | 不确定 |
| G9-06 | 非交互 NDJSON 的输出卫生守卫（包住 stdout，非 JSON 行分流 stderr 并打标记） | G#35、G§3#8 | 2 | 无 |
| G9-07 | 插件加载与回合启动的竞态开关（默认 10s、上限 300、0 关闭） | C§9.8、C§9.10#5、C§11.6 | 1 | 无 |
| G9-08 | 重定向 stdout 即自动进入非交互模式 | C§9.8、C§11.6 | 1 | 无 |
| G9-09 | 失败时不输出格式良好 JSON 的明确承诺 | C§6.8、C§11.6 | 1 | 无 |
| G9-10 | HTTP API 作为主集成面（serve + 认证 + 事件流端点组） | C§3.8、C§11.6 | 1 | 有（浅）D§18 有 web server 与声明式路由表；SSE/WS 明确 Out of Scope |
| G9-11 | 底层双向 JSON-RPC 控制面（把 agent 当长驻子进程驱动） | C§4.8、C§11.6 | 1 | 无 |
| G9-12 | IDE 契约层（app-server / ACP / bridge，含协议 crate 与生成式客户端） | G#37；F§2H37 | 5 | 无（故意降级 P1：属集成形态而非正确性） |
| G9-13 | IDE 插件本体（VS Code / JetBrains / Cursor / 专用插件） | C§7.7、C§6.?；A§7.2、A§10.2 | 5 | 无（同上，降级 P1；天枢自身也「尚未上架插件市场」） |
| G9-14 | SDK 工厂 + 内存 session + 事件订阅（可嵌入的最小面） | H#28 | 2 | 有（浅）D 无 SDK；A§10.3 天枢 Agent SDK 仍未发布 |
| G9-15 | 分层包 + 传输抽象（CBOR 分帧协议 + 传输中立客户端） | H#27；C§1.7 | 3 | 无 |
| G9-16 | 扩展面显式二分：事件只读观察 vs hook 可改执行 | H#30、H§2.1#1 | 1 | 无 |
| G9-17 | 会话树 / 分支 / 分支摘要的产品化 | H#29 | 1 | 有（浅）D 有 session fork，无分支摘要 |
| G9-18 | 内核不感知 UI（UI 通过协议订阅事件） | H#27 | 2 | 有（浅）D TUI 与 server 共享 core |
| G9-19 | 桌面端多会话标签（各标签独立 cwd / 模型 / 审批模式） | A§7.4 | 1 | 不确定 |
| G9-20 | 桌面内嵌终端（xterm.js + Rust portable-pty + WebGL + 二进制 IPC + 全链背压） | A§7.4 | 1 | 有（浅）D§18 真 PTY 接缝 + node-pty 可选依赖并如实降级 |
| G9-21 | 滚动跟随状态机（可验证、默认开启） | A§7.4 | 1 | 不确定 |
| G9-22 | Cockpit / SideChat / Rewind / GoalBar 四件套 | A§7.4 | 1 | 有（浅）D§13 有 goal/plan，无 Cockpit/Rewind/SideChat |
| G9-23 | 主题工作室（OKLCH 聚类 + 对比度审计 + 50 步撤销 + 导入导出） | A§7.4 | 1 | 不确定 |
| G9-24 | 本地离线语音输入（whisper.cpp + 体积 + 降级路径） | A§7.4 | 1 | 无 |
| G9-25 | 系统集成（原生通知 / 快捷键 / 文件拖放 / 自动更新） | A§7.4、A§7.5 | 1 | 不确定 |
| G9-26 | 纯 ANSI 自研渲染核（零 React/Ink）+ 三段渲染管线 + 27 个模块化 controller | E§1.2(tui/)；A§7.3 | 1 | 有（浅）D§18 基于 ink/react；无滚动回溯/鼠标/分页 |
| G9-27 | TUI 插件化 sidebar + keybind/theme/i18n/dialog/toast | F§2H34 | 1 | 有（浅）D§18.2 视口硬编码 40 行 |
| G9-28 | 终端健壮性件（write-batcher / output-guard / resize-handler / LaTeX→unicode） | E§1.2(tui/) | 1 | 有（浅） |
| G9-29 | 斜杠命令面（声明 90+ vs 文档可枚举约 30，口径不一致） | A§2.3、A§12.3 | 1 | 不确定 |
| G9-30 | 自定义 slash 命令 | C§10.16 | 8 | 有（浅）D TUI 有命令面，无自定义机制证据 |
| G9-31 | Shell 补全（bash / zsh / fish / PowerShell 四套） | A§7.3 | 1 | 不确定 |
| G9-32 | 定时任务 / connectors（消息平台）/ kanban 等外围产品面 | C§7.7、C§7.8 | 2 | 无 |
| G9-33 | 沙箱即服务（agent 会话跑远端进程，客户端只拿事件流） | I#1、I§2.4 | 1 | 无（故意降级 P2：整体属新架构） |
| G9-34 | 单端口反代 + 边缘鉴权网关（口令四通道 + Accept 分流 + 后端只监听内部端口） | I#2、I§2.6 | 1 | 无（P2） |
| G9-35 | 「以后端自报端口为准」的反代（上游会静默换端口） | I#3 | 1 | 无（P2） |
| G9-36 | ack RPC 统一壳 + payload 摘要化日志（截断深度/数组预览/Buffer 只留字节数/高频降级） | I#4 | 1 | 无 |
| G9-37 | startup-ready 就绪探针 + 有界退避等待（3s 判活；30s×10 次、退避封顶 10s） | I#5、I§2.5 | 1 | 无 |
| G9-38 | 断线重连后的队列/当前消息恢复（一次拉回 queue+current） | I#6 | 1 | 无 |
| G9-39 | 沙箱创建 / 复用 / 就绪三态状态机（30s 超时、5 次重连） | I#7 | 1 | 无（P2） |
| G9-40 | 服务端节流与背压（150ms throttle + key 变化先 flush + 收尾强制 flush；队列事件 100ms 防抖；大 payload 不上通道） | I§2.5、I§4#4/5 | 1 | 无 |
| G9-41 | 重连耗尽不静默（补 error block + 清队列 + 收所有 session 的 loading） | I#39、I§2.5 | 1 | 无 |
| G9-42 | 鉴权常量时间比对 + 免鉴权白名单（先比长度再 timingSafeEqual，异常一律 false） | I§2.6、I§4#1 | 1 | 不确定 |
| G9-43 | 多租户（appId 与 sandboxId 组合 token；projectId 的 requested/applied/resolved 如实回显） | I§2.6 | 1 | 无 |
| G9-44 | 队列语义（busy 即入队 + 把 queued 回给调用方 + 超限抛错不静默丢） | I#8、I#13 | 1 | 不确定 |
| G9-45 | abort 两级语义（在跑 → abort 并 await；在队列 → 只摘除），aborted 不被 finally 覆盖回 finished | I#9 | 1 | 不确定 |
| G9-46 | forceStop = 清队列 + 先同步落盘 + 再 abort，并用 persistedMessageId 防重复落盘 | I#10 | 1 | 不确定 |
| G9-47 | 落盘串行化 + 显式注释「不要 await 下一条会死锁」 | I#11、I§4#4 | 1 | 不确定 |
| G9-48 | 状态唯一写入口（改状态自动触发广播，二者不可分叉） | I#12 | 1 | 不确定 |
| G9-49 | 沙箱能力自检（工具链/浏览器/出网 registry 三类探测落文件，可进镜像健康检查） | I#36 | 1 | 无 |
| G9-50 | 离线依赖资产（清单 + 版本归档 + 保留策略），不出网也能构建 | I#35 | 1 | 无 |
| G9-51 | 技能/资产按内容指纹做版本主键 + 双层 + 锁定 | I#33 | 1 | 无 |
| G9-52 | 全局配置 / 密钥 / 日志布局分离（配置深度合并、密钥单文件、日志目录） | A§7.5、A§8.3 | 1 | 不确定 |
| G9-53 | 安装与自助更新（24h 启动检查、/update、镜像与幂等一键脚本） | A§7.5 | 1 | 不确定 |
| G9-54 | 发布包与源码树分离（dist 是 bundle，source 只在 GitHub） | B 主张5(d) | 1 | 不确定 |
| G9-55 | 编辑器级报错回流（LSP 诊断注入 agent 上下文） | A§2.2 | 1 | 有（浅）D§16 编辑后置诊断 |

## 10. 工程基建（测试 / 构建 / 发布 / 门禁 / 文档）

| # | 机制 / 缺口条目 | 来源 | 有 N 家 | daluo 现状（依据） |
|---|---|---|---|---|
| G10-01 | 测试规模与「测试≈源码 1:1」 | B§3.1；E§4.3 | 2 | 有（深）D§20 2879 用例 / 259 文件 / 35.5s |
| G10-02 | 严格类型（strict + noUncheckedIndexedAccess + forceConsistentCasingInFileNames） | B§3.2 | 1 | 不确定 |
| G10-03 | CI 工作流（typecheck → test → build + concurrency 取消中间态 + 平台 smoke job） | B§3.2 | 1 | 有（浅）D§20 CI 已撤销（用户决定），仅剩 pages.yml |
| G10-04 | 架构守卫测试（可执行的结构约束） | B§3.2 | 1 | 不确定 |
| G10-05 | 源码预算棘轮（redline 800 行 + 52 个点名巨石 ceiling 只降不升 + note 流水） | E§4.1 | 1 | 无 |
| G10-06 | 文档索引校验（docs:check）与索引-内容一致性 | B§3.2、B§3.4 | 1 | 无 |
| G10-07 | 大规模静态门（60 个 verify-* 覆盖 doc-sync / 目录新鲜度 / 配置合法性 / JSDoc / i18n / 文档预算 / 应用入口） | F§2I41 | 1 | 无 |
| G10-08 | 完整度门（扫「留口/待实现/精简版/stub」标记，声称完成却留口即 FAIL） | F§1.3、F§2I41 | 1 | 无 |
| G10-09 | 分片覆盖率门（per-file 100%）+ 重复度门（jscpd）+ hygiene（publint/依赖/消费者检查） | F§2I43 | 1 | 无 |
| G10-10 | 无 key 录制会话回放测试 + 快照所有权约定 | F§2I39 | 1 | 无（D 只有 vitest） |
| G10-11 | 决策记录与事故复盘强制（Agent Notes 2,206 篇 + postmortem 4 篇） | F§2I40 | 1 | 无 |
| G10-12 | 架构护栏测试（剥注释后扫字面量 / 双向依赖方向 / 锁定唯一构造点） | F§2I42 | 1 | 不确定 |
| G10-13 | 「规则必红过」（新增闸必须附「塞违规样本 → 变红」记录含退出码） | F§4.3#3 | 1 | 不确定 |
| G10-14 | lint 配置钉定（天枢此处可疑：有 lint 脚本但无 .oxlintrc） | B§3.2 | 1 | 不确定 |
| G10-15 | 跨仓耦合测试（依赖另一仓库的用例在公开仓跳过而非失败，削弱信号） | B§3.5 | 1 | 有（浅）D 同类：冒烟 key-gated 整组跳过 |
| G10-16 | 发布工程化（release / changelog / version / publish 脚本 + 发布踩坑文档） | F§2I44 | 1 | 不确定 |
| G10-17 | 测试文件在模块间的分布（agent 测试数超过产品文件数，契约粒度极细） | E§4.3 | 1 | 有（深）D§20 |
| G10-18 | 非 mock 比例（大量纯函数直接断言，模块头声明零 I/O 零 Date） | E§4.3 | 1 | 有（深）D§20 |
| G10-19 | 测试盲区 = 平台与网络（四个内核后端任何时刻只有一套被真跑） | E§4.3 | 1 | 有（浅）D§20 bwrap 真跑被 skip、win32 未核实 |
| G10-20 | 冒烟测试 key-gated + 被承认不稳定不能当闸 | D§20 | 1 | 有（浅） |
| G10-21 | 「唯一自动测试闸是本地 pre-commit hook」的补偿机制 | D§20 | 1 | 有（浅） |
| G10-22 | 关键域缺真闭环（guardian / council / computer-use / skills-fs / auto-memory / TUI / plan-mode 只有 mock） | D§20 | 1 | 有（浅） |
| G10-23 | 元教训「假绿比红更危险」（178 测试全绿仍漏；快照套件证明的是回放确定性） | F§4.1、F§4.4#1 | 2 | 不确定 |
| G10-24 | 元教训「闸必须自证能失败」 | F§4.4#2 | 2 | 不确定 |
| G10-25 | 元教训「边界必须用可表达的类型写出来」 | F§4.4#3 | 1 | 无 |
| G10-26 | 元教训「换个位置的桥接不是去层」（>80% 由深层服务承载 + 上层 pass-through = 换皮） | F§4.4#4 | 1 | 不确定 |
| G10-27 | 元教训「模型可见 ⟺ 已记录」（并要有运行时不变量断言） | F§4.4#5 | 1 | 无 |
| G10-28 | 元教训「决策理由成文且归档后冻结」 | F§4.4#6 | 1 | 无 |
| G10-29 | 巨石文件账本化（app.ts 7,895 行、session-manager 6,239 行） | E§4.1 | 1 | 有（浅）D§18.1 server.ts 单文件 3,955 行、路由迁移未完成 |
| G10-30 | 重复实现（4 套文件锁 / 15 个 plan 模块 / 13 个压缩模块 / 3 套 bandit） | E§4.2 | 1 | 有（浅）D 未发现同类，但注释/spec 与实现脱节有 4 处 |
| G10-31 | 默认关闭子系统形成生产死代码（opt-in 路径缺生产证据） | E§4.4 | 1 | 有（浅）D 多域只有 mock、真 SDK 从未跑通 |
| G10-32 | 上下文注入面过大（75 个 hook + 5 条 advisory 通道，需专门 trace 观测） | E§4.4 | 1 | 无 |
| G10-33 | 文档体量 vs 代码体量 + 多语 README 投入 | B§3.4 | 1 | 无 |
| G10-34 | 白皮书式文档与代码的实质落差（代码开源实在、证据不开源；INDEX 88.8% 缺失） | B§6、B§3.4 | 1 | 有（浅）D 结论：不是不诚实，而是 4 处注释/spec 与实现脱节 |
| G10-35 | 第三方独立评价的缺失（HN 0 命中、搜索只有作者自推广） | B§5.1、B§6 | 1 | 无 |
| G10-36 | 无法从公开仓复核的实证数字（命中率、A/B、成本节省的数据源不进公开仓） | B§6 | 1 | 无 |
| G10-37 | 文档索引与内容脱节（1,036 链接中 920 缺失） | B§5(c)、B§3.4 | 1 | 有（浅）D 与「spec 与实现脱节」同类 |
| G10-38 | 提交历史与开发仓分离（公开仓是私有仓的定期 sync 镜像） | B 主张5(b) | 1 | 无 |

---

## 11. 三个优先队列

### 11.1 P0（daluo 为「无」+ 多家都有，或影响正确性/成本/安全/交付可信度）

| # | 条目 | 一句话为什么 | 主要参考实现 | 建议动作 |
|---|---|---|---|---|
| P0-01 | 转录完整性三件套（行级 sha256 + 原子写 + 批写 + 崩溃 tmp 回收） | 事件溯源是 daluo 的第一原则，但日志缺「崩溃后仍可信」的底座 | E§2#2、E§3#1/2：`agent/checksum.ts:12`、`session-batch-writer.ts:17-45`、`fs-atomic.ts:11/37/56` | 直接移植三件套（报告估约 500 行可移植） |
| P0-02 | 中断恢复：孤儿 tool_call/result 预检修复 + 撕裂 turn 的确定性 synthetic closer | Ctrl+C / 崩溃 / 超时后能否无损续上是 daluo 明确短板；现在只有字节级 torn-tail 容错，没有语义级闭合 | E§2#5、E§3#13：`context/resume-preflight.ts:146/166`、`agent/abort-delivery.ts:42`；F§2A4、F§3#19：`interrupted-turn.ts:20` | 先做幂等的 resume 预检 + closer（纯函数，不依赖框架） |
| P0-03 | 停顿/死锁治理四件套（静默判死按首字节预算推导 + turn 心跳硬顶 + 看门狗续跑配额 + 超时开枪次序） | 「卡住」现在不可判定、不可恢复、不可解释 | E§2#4、E§3#3/4/5/15：`worker-liveness.ts:39-70`、`turn-heartbeat.ts:1-40`、`timeout-ladder.ts:25`、`watchdog-recovery-policy.ts:63` | 按第二梯队移植（需在 agent 循环开缝） |
| P0-04 | 交付验证硬门族 + 假绿检测（declaredFalseGreen） | daluo 唯一硬闸 completion-guard 是「命令文本正则 + exit 0」，可被不覆盖改动的命令绕过 | E§2#3、E§3#11/12：`worker-write-gate.ts:15-38`、`wave-gate.ts`、`evidence-gate.ts`、`delivery-gate-v2.ts` | 至少移植 declaredFalseGreen 判据 + 主控侧重跑验证 |
| P0-05 | 工件层 artifact（超阈值落盘 + 结构化摘要 + read_section 回读 + 完整性校验） | 截断现在是信息黑洞：大输出丢了拿不回来 | E§2#6、E§3#8/9：`artifact/store.ts:13/35`、`tool-result-tiering.ts:15`、`compact/recovery-ref.ts:31`；G§1.1#5 | 先做落盘 + 回读 + `[artifact:X]` 恢复标记契约 |
| P0-06 | 工具结果中段截断（head+tail）+ 截断自证（原始 token 数/总行数） | 日志类输出尾部才是关键，且模型需要知道自己丢了什么 | G#10、G§1.2#3、G§3#11/12：`utils/output-truncation/src/lib.rs:14-24`、`head_tail_buffer.rs:3-45` | 头尾按 60/30 保留 + 追加 `Warning: truncated (original token count: N)` |
| P0-07 | 空工具结果注入占位符 | 已记录的真实事故：空 tool_result 落在 prompt 尾部会让某些模型匹配回合边界、整回合零输出 | G#11、G§3#21：`utils/toolResultStorage.ts:266-284`（inc-4586） | 几十行常量 + 注入逻辑，收益直接 |
| P0-08 | 压缩连续失败熔断 | 在不可恢复的超限上反复烧钱；量化依据：1,279 会话连续失败 50+，最多 3,272 次，约 250K 无效 API 调用/天 | G#4、G§3#2：`compact/autoCompact.ts:66-70`；F§2B9、F§3#15：`compaction-breaker.ts:33`；H#22 | 按 session:agent 计数 + 成功清零 + 防御性下限 |
| P0-09 | 缓存经济学闭环（延迟压缩决策 + 自适应阈值 + reclaim 闸 + 账单口径命中率 + 离线回归审计） | daluo 的 compaction 缺「省钱—不丢信息—不误判」闭环，且没有可观测的账单口径 | E§2#1、E§1.2：`cache/advisor.ts:43`、`adaptive-threshold.ts:60`、`cache/billed-hit-rate.ts:29`、`cache-log-summary.ts:166`、`compact/reclaim-estimate.ts:110` | 先做可观测（遥测 + 账单口径命中率），再做自动决策 |
| P0-10 | 缓存编辑式删除旧 tool_result（API 层 cache_edits） | 「压缩 = 缓存全废」是长会话成本的主要来源；不改本地消息即可保住服务端前缀 | G#1、G§3#7：`services/compact/microCompact.ts:305`、`services/api/claude.ts:3053,3127-3202` | 与 P0-09 合并立项，作为「不动本地消息」的一档 |
| P0-11 | 压缩后「谁重新注入 / 谁不重新注入」的显式清单与上限 | 用户最容易感知为「上下文莫名其妙丢了」，也是 daluo 压缩最缺的一层 | C§1.1、C§1.10#1、C§11.1；G#5：`services/compact/postCompactCleanup.ts:35-77` | 逐项列明 + 每项 token 上限（含「故意不重注」的理由） |
| P0-12 | 文件状态快照 / rewind（影子 git：独立 --git-dir、scoped 路径、体积上限、选择性 restore） | daluo 有「对话时间线」但没有「文件时间线」，出错只能人肉 git | G#24、G§3#18：`core/src/snapshot.ts:97-140`；F§2H35、F§3#18：`snapshot/index.ts:60`；C§1.4、C§5.4、C§7.4 | 零依赖约束下用 git CLI 即可，报告列为第三优先 |
| P0-13 | worktree 隔离（会话级 + 子代理级） | 并行会话与并行委派不互相覆盖文件的前提；多家把它做成一等参数 | F§2H36、F§1.2(sirius worktree/index.ts)；G#30：`AgentTool.tsx:99,582` | 先做「子代理 isolation: worktree」这一档 |
| P0-14 | 子代理进程隔离（OOP 子进程 + NDJSON stdio + 心跳 watchdog + abort/steer 下行 + 崩溃合成 failed + 入口缺失回退进程内） | 子代理现在能拖垮主进程；也是「每 worker 独立资源限额」的前置 | E§2#10、E§1.2：`agent/worker-process/{protocol,parent,child}.ts`；I#14/15/16 | 需新增子系统（第三梯队） |
| P0-15 | 记忆准入闸 + 闸门反馈闭环 + 召回效能账本 | daluo 记忆是「写进去就永远在」，没有准入、没有劣化观测；这是长期一致性的根 | E§2#8、E§1.2：`memory/essence-gate.ts`、`gate-ledger.ts:116`、`recall-efficacy.ts:63` | 先落 fail-closed 准入 + adopt/reject/contradict 账本 |
| P0-16 | 记忆失效语义落地（forget/invalidate 工具 + 有效性窗口写入口） | 报告点名：schema/fold/判据全有，但两个写入者都不设置、也没有 forget 工具，真实语义是「永远无法失效」 | D§7.1、D「最像半成品」#1：`memory/memory.ts:40-43,77-82`；E§1.2(`unified-memory.ts` supersede/invalidate) | 二选一：补写入者 + forget 工具，或把 spec 的「已实现」改回 Out of Scope |
| P0-17 | 记忆溯源准入（每条记忆挂来源，无源不写入；冲突按来源新旧/置信度裁决） | 长期记忆混入幻觉/过期信息且无法判可信度；多家走「结构化事实层 + 溯源」而非纯检索 | H#7、H§2.4#1：`schemas/entity.py:15/28`、`schemas/profile.py:23` | 与 P0-15 合并设计（来源 = 会话 id + 消息 id + 时间） |
| P0-18 | 事件存储的格式代际 + 相邻迁移链 + 未知事件类型的方向感知拒绝（ignorable 信封） | 「日志比代码新」时现在无法安全处理；代际发布是长期演进的必要条件 | F§2A1/A2、F§3#1/2：`storage-contract.ts:75`、`session-persistence-jsonl/src/generation.ts:2` | 先做 ignorable 信封与拒绝语义，再谈多代际 |
| P0-19 | durable inbox（输入队列也是事件，可重放重建） | daluo 的输入队列是进程内运行态，重启即丢；两家把它落成事件或表 | F§2A5、F§3#21：`loop/inbox.ts:1/54`、sirius `session_input` 表 | 与 P0-02 合并（同一处恢复路径） |
| P0-20 | 外部 hook 体系（第三方脚本可改写入参 / 阻止 / 追加上下文） | daluo 的 hooks 是进程内 cordis 决策点，接不了外部脚本与第三方工具，生态扩展被卡死 | G#36、G§3#14；C§10.12、C§2.9、C§4.9；F§1.1(`hooks-claude-code`/`hooks-codex`) | 先定协议与信任模型（非 managed 须用户复核），再谈事件面 |
| P0-21 | 可观测性出口：OTel traces/metrics + 会话级 telemetry + 成本/token 账 | daluo 无任何 trace/metric 出口，成本与卡点都不可观测；多家标配 | G#38：`codex-rs/otel/`；F§2G32：`session/telemetry.ts`；C§10.21 | 先做最小 span（run/step/llm/tool）+ 成本聚合 |
| P0-22 | 定时自唤醒与外部事件入站（schedule / webhook） | 「无人值守」这一整类用例现在完全不可能 | F§2E25/E26：`schedule/src/index.ts:36`、`webhook/src/index.ts:58`；C§7.8 | 先做会话内 schedule 三工具，再做 webhook |
| P0-23 | 中断语义显式化（告诉模型上一回合被打断、后台可能还在跑、工具可能只执行一半；abort 收尾按盘上事实判交付） | 模型在中断后会在错误前提上继续推理 | G#40：`context/turn_aborted.rs:10-11`；E§3#13：`abort-delivery.ts:22-42` | 一条上下文注入 + abort 收尾判据 |
| P0-24 | 溢出/预算的精确省略元数据（truncated 严格等于因预算省略，权限失败/二进制缺失不折进 truncated） | 「悄悄少东西」是当前最容易误导模型与用户的失效模式 | F§2B11、F§3#7/11：`util/output-retention/src/index.ts:1`；I#26 | 引入 retention 抽象并如实回显 |
| P0-25 | 安全链路：SSRF 硬约束先于审批缓存 + 网络出口策略与域名规则化 + 参数级永久排除 | 网络面目前没有可比拟的表达力；两家都把「不可检查即拦截」写成原则 | F§2D19、F§3#14：`tool/webfetch.ts:90-101`；G#22；C§2.3、C§6.3 | 先做 SSRF/私网默认阻断，再做域名规则与 CIDR |
| P0-26 | 未授信项目的能力剥离与 AGENTS.md 防护（含 MCP 连接级审批门） | 打开不受信仓库是当前最现实的攻击面 | E§1.2(`config/project-trust.ts:212`)；B:683/684（#234、#231） | 项目信任门 + 未授信剥离 + 配置级审批 |
| P0-27 | 旁路日志的崩溃安全与「先落盘再前进」纪律（header 与首事件同次 append、分片为真相、记录器不抛） | 旁路日志现在可能反过来影响主流程，或悄悄丢修复信息 | I#28/29/30、I§4#2/3：`jsonl-store.ts:124-131/215-240`、`session-log.ts:190-206`、`recorder.ts:537-545` | 最小补丁三处，不需要新概念 |
| P0-28 | 反向 JSONL 扫描器（大文件取尾部状态不必全量加载） | 对 daluo 的 JSONL 事件溯源直接可用，是恢复性能的前置 | G#27：`rollout/src/reverse_jsonl_scanner.rs:19-40` | 独立小模块，收益即时 |
| P0-29 | 单事件体积上限（按类型可覆盖）+ 事件入队前 JSON 快照 | 单条巨型事件会让落盘与传输同时退化 | I#32：`session-log.ts:186-206,329-362` | 上限表 + 快照 |
| P0-30 | 子代理异步结果的可恢复性（落日志 + resume 重建 + registry 上限/淘汰） | 现在进程死即灭，连已完成结果都丢，超出「运行态可丢弃」的正当范围 | D§10.2/10.3、D「最像半成品」#8：`async-agent.ts:33,40-67,100-103`、`tools/subagent.ts:189-215` | 落一条结果日志 + 启动重建 |
| P0-31 | 工具 JSONL 契约冻结（只增不改的 wire 契约 + 全量 payload 不进通道，用 seq 回查） | 前端/客户端与内核的长期兼容性依赖它 | I#31：`execution-log/src/wire.ts:1-18` | 抽出契约文件并给生成物校验 |
| P0-32 | 文件工具原子写 + 写串行化 + 同路径并发写拒绝 | 单机直写的 write/edit 现在没有半成品保护 | I#23；E§3#1；H§2.1#4：`file-mutation-queue.ts:29` | 原子写 + canonical path 队列 |

> P0 判定说明：以上 32 条满足「daluo = 无」且（≥3 家都有 或 直接影响正确性/成本/安全/交付可信度）。其中 P0-18/19/27/28/29/31 属「daluo 有同类能力但缺这一层」的补丁型条目，D/E/F/G 明确判定该项机制不存在；若后续核实 daluo 已具备，应降级 P1。

### 11.2 P1（daluo 为「有（浅）」且多家做法的细节明显更深）

| # | 条目 | 一句话为什么 | 主要参考实现 | 建议动作 |
|---|---|---|---|---|
| P1-01 | 编码探测与 charset 尊重（read / grep / web_fetch） | 现在 GBK/UTF-16 一律按 utf8 读，静默 mojibake，模型看到乱码而非报错 | D§1.1/§1.5；G#15 | TextDecoder + BOM/charset 优先；判不了如实标注 |
| P1-02 | edit 多级降级寻址 + 相似度兜底 + 结构化补丁工具 | 39 行精确匹配是当前最容易触发失败重试的点 | G#9、G§1.2#1、G§1.3#1：`seek_sequence.rs:29-120`、`opencode/src/tool/edit.ts:217-520` | 先 trim/缩进/转义/Unicode 归一，最后才相似度兜底；另起 `apply_patch` |
| P1-03 | bash 超时自动转后台 + 三段式输出预算 + 命令语义表 | 超时现在是失败而非「转后台继续」；exit code 也不是布尔 | G#12、G#14、G§3#4；C§1.2 | 超时转后台并回写 task id 与输出文件路径 |
| P1-04 | 命令策略语言化（justification 随规则走 + 规则自带 match/not_match 单测 + 预检命令） | 现在的 bash DSL 只有前缀/正则，规则无法自证、无法解释 | G#18：`execpolicy/README.md`；C§2.3 | 给规则加 justification 与载入期自测；提供 `policy check` 子命令 |
| P1-05 | blocklist 解析真实程序 + 三层名单语义（allow/deny/block） | 现在靠 5 条子串，`bash -c`、绝对路径、引号技巧都能绕过 | C§4.3、C§4.10#1；G#19 | 先解析出实际调用程序再匹配；block 级永不执行 |
| P1-06 | 审批决策缓存 + retry_reason + 缓存命令规范化 | 同一条命令会被反复询问；复杂脚本无法稳定命中缓存 | G#19、G§1.2#4、G§3#15 | 按序列化调用缓存；复杂脚本用哨兵前缀+原文，宁可漏命中 |
| P1-07 | 命令前缀推导（命令+子命令）用于规则匹配与缓存 | 规则与缓存都依赖稳定的命令标识 | G#21 | 引入 spec 驱动的深度推导 + 覆盖表 |
| P1-08 | 规则遮蔽检测与拒绝熔断 | 「你这条 allow 永远不会生效」现在无人告诉你 | G#20：`shadowedRuleDetection.ts:1-40`、`denialTracking.ts:12-15` | 载入期静态检测 + 拒绝计数退回询问 |
| P1-09 | Guardian 审查的上下文完整性 / 声明驱动高风险集合 / 结论通道 / 指纹复用 | 现在单轮无上下文、硬编码四元组、review 被降级成 error、每次多一次 LLM 往返 | D§5.1-5.4 | 四项按 D 的建议拆成 P1 小步 |
| P1-10 | escalation 的 TTL / 一次性授权 / 降档 / 审计摘要 | 「临时提升」实际是整会话永久，且只能升不能降 | D§6 | 加 TTL 或一次性授权；补降档 API |
| P1-11 | 只读白名单与阈值可配 | 现在要加一条只读命令得改源码 | D§3.1、D§1.3 | 白名单与阈值做成配置项 |
| P1-12 | LSP：操作面扩展 / 超时如实标注 / server 自动探测与重启 / 配置字段可达 | 「改完自动看诊断」在慢 server 上静默失效，且用户永远调不了超时 | D§16.1-16.5 | 先做超时如实标注 + 常见语言 server 自动探测 |
| P1-13 | LSP 跨进程共享 typecheck 缓存 + 锁 | 多 agent 并存时重复跑 tsc | E§1.2、E§3#6：`lsp/typecheck-cache.ts:282` | 复用 P0 的 pidLock 原语，避免第四套锁实现 |
| P1-14 | 工具两级预算（单结果 + 单消息聚合）+ 按最大块优先替换 | 10 个并行工具各 40K 会把单条消息撑爆 | G#11、G§3#23：`constants/toolLimits.ts:33-45` | 加消息级聚合硬顶与逐消息独立评估 |
| P1-15 | 按 token 预算的读工具 + 精确续读坐标 | 现在的 read 截断不返回续读坐标，模型只能瞎猜 | F§2B10、F§3#17：`budgeted-read.ts` | 截断时给 `Read(offset=N)` 与全文 token 数 |
| P1-16 | 持久 PTY 作为模型工具面 | PTY 接缝已有，但模型只能一次性 bash（含后台） | F§2C15；D§18 | 把 open/send/read/signal/close/list 暴露为工具 |
| P1-17 | 结构化编辑/视图工具（notebook / codesearch / str-replace-editor） | 非纯文本文件只能整文件覆盖 | F§2C16 | 先做 notebook 结构化替换与代码检索 |
| P1-18 | 工具调用协作式 deadline + TOOL_TIMEOUT 作用域化 | 现在会把外层更早的 deadline 误读成自己的超时 | F§2C13、F§3#3 | 引入 timeoutOf 作用域与专属错误码 |
| P1-19 | 重复调用告警链（分级提醒、提醒体积受限、完整规范化参数做 key） | 现在没有「你又在原地转圈」的提醒 | F§2C14、F§3#4：`repeat-tool-reminder/src/index.ts:42` | 阈值 [3,5,8] 分级，只提醒不改写 |
| P1-20 | 工具 schema 目录生成 + completeness guard | 工具面靠人肉维护清单，新增工具容易漏 | F§2C12 | 生成 `tool-catalog` 并加门 |
| P1-21 | 上下文溢出多形态识别 + 判定溢出则不重试 | 现在只看 HTTP 状态，溢出错会被当可重试错误烧钱 | G#20、G§3#20：`provider-error.ts:3-35` | 正则覆盖各家措辞 + 400/413 空 body 特例 |
| P1-22 | 类型化 API 错误分类 | 现在只有 HTTP 状态与粗分类 | G#33；E§1.2(`error-classifier.ts:11-37`) | 引入 11 类错误分类并映射重试策略 |
| P1-23 | provider 接入前探测（含视觉真测）与并发一致性打分 | 换模型/加供应商现在是纯试错 | E§1.2(`provider-probe.ts:26-70`)、E§2#7 | 配置前跑 /models + 最小补全 + 视觉真测 |
| P1-24 | 多协议适配层与协议能力声明 | 现在只有 OpenAI 兼容一种协议 | G#31；D§2 建议 | 先做能力声明抽象，再落第二协议 |
| P1-25 | 生成参数可配与 `stream_options.include_usage` | 无法控制输出长度/温度，且流式 token 账静默缺失 | D§2.2/2.3、D「最像半成品」#2 | 一行加 include_usage；生成参数做成旋钮 |
| P1-26 | 本地模型发现与 keyring 凭据 | 无法接本地运行时，凭据只有明文文件 | G#34；C§8.7 | LM Studio 枚举 + 系统 keyring |
| P1-27 | 模型路由四因素 + 模型能力卡 + 任务类型反推 | 单一 provider，无路由层 | A§8.2；E§1.2(`model/capability.ts`) | 先做能力卡与任务类型推断 |
| P1-28 | token 计量/计价服务 + tokenizer 或 charsPerToken 声明 | 中文被低估导致压缩触发偏晚 | F§2B7；D§2.4、D§12.1 | 可选 tokenizer 或按 provider 声明系数 |
| P1-29 | 压缩可配面（阈值/保留轮数/提示词/压缩模型/作用域） | 现在阈值与保留轮数都是硬编码 | A§1.4；C§1.1、C§2.1、C§4.1、C§5.1；D§12.3 | 把 5 个字段产品化（env/settings） |
| P1-30 | 压缩尾部保留与边界编码、压缩边界归档 | 现在只有 keepMessages，尾巴不可寻址 | G§3#17；E§1.2(`boundary-archive.ts`) | 记录 tail_start_id 并支持重排 |
| P1-31 | 压缩保真核验与规则摘要分段降级 | 摘要是 200 字符硬切，且压缩后无任何保真检查 | D§12.2/12.4 | 规则摘要按结构分段；加最小保真比对 |
| P1-32 | 缓存断点策略与缓存断裂归因 | 无断点控制，也无法回答「这次为什么没命中」 | G#2、G#3、G§3#9 | 先做归因（hash diff 落盘），再做断点 |
| P1-33 | 缓存命中率的逐条可观测与双 TTL 桶 | 命中率目前不可观测、不可归因 | C§1.1、C§9.1；G#2(opencode cache-policy) | 最少做逐请求 cache_read/creation 计数 |
| P1-34 | 分项 prompt 预算与定向截断 | 现在只有全局 compaction，超了就是整体压缩 | H#23、H§2.3 | 按部分配额 + 超限定向截断 |
| P1-35 | 静态/动态 system prompt 分块 + 模式指令走消息通道 | 零成本、立竿见影的省钱改动 | H#20、H#21、H§4:296 | 把日期/工作目录/记忆/MEMORY 分到动态块 |
| P1-36 | 工具定义字节稳定（动态文案只出现在 tool result） | 工具定义里嵌动态文案会击穿前缀缓存 | E§1.2(`tools/galaxy.ts`) | 工具 definition 与动态内容分离 |
| P1-37 | 记忆分层/去重/混合检索（BM25+向量+RRF+定义级分块） | n-gram FTS 在中文/代码/语义召回上弱一档 | E§2#14、E§1.2(`search/`)；F§2F27 | 先做去重与分层，再上向量 |
| P1-38 | 记忆「索引 + 主题文件」两层结构 + 注入硬预算 | 单一记忆文件会随时间线性膨胀并被截断 | H#1、H§2.2#2 | 索引只放一行指针，正文独立文件 |
| P1-39 | 记忆提取走「完美 fork」复用主前缀缓存 | 用结构换成本：长会话提取成本可显著下降 | H#2、H§2.2#1 | 提取请求继承主 system prompt/工具集/模型 |
| P1-40 | 记忆写入安全区 + 越界拒绝回灌 | 「拒绝但不崩、把理由喂回模型继续」 | H#3、H§2.2#3 | 目录级 safe zone + 拒绝消息回灌 |
| P1-41 | 记忆的负面清单与反直觉追问 | 防「可从代码/历史推导的信息」污染记忆库 | H#8 | 写入侧加不该记清单与追问模板 |
| P1-42 | 检索结果结构化回指（citation 块） | 检索结果无法回指来源，无法判可信 | F§2F28 | 输出带来源块的引用格式 |
| P1-43 | 记忆/资源路径两段式逃逸防御（NFKC、前缀攻击、symlink） | 现在的路径防护不覆盖 NFKC 与 symlink 逃逸 | F§2F29 | sanitize + resolve containment + realpath |
| P1-44 | 派生索引的物理形态（每进程一份、由启动器拥有、可丢弃） | spec 已有同向约束，缺物理形态 | F§2F30；D§8 | 索引路径由 launcher 分配并可随时删 |
| P1-45 | 召回面如实回显（filesScanned / 扫描面缩小提示） | 现在静默把召回面砍到最近 50 会话 | D§8.1/8.2 | 把 filesScanned 与「只扫 N/总 M」写进回显 |
| P1-46 | 检索排序的 IDF 与时间衰减 | 纯词元计数会让高频噪音盖住关键命中 | D§8.3 | 加 IDF 与时间衰减因子 |
| P1-47 | FTS 查询构造的完整取舍（OR-join 等） | AND-join 会把多词查询归零 | F§2F27、F§3#13 | 按 sirius 的成文取舍实现 |
| P1-48 | workflow 数据管道（上游 result 注入下游） | 「DAG 编排」现在退化成并行扇出 + 失败传播 | D§11.1 | 依赖边的上游结果注入下游 prompt |
| P1-49 | workflow per-node 重试/跳过/journal 缓存/精确 resume | 中断后只能全部重跑 | F§2E24；H#17、H§4#4 | 节点索引 + 输入指纹缓存，失败节点不缓存 |
| P1-50 | 编排预算闸与并发闸作为一等参数（含 council） | council 一次 = N 席 × 多轮 LLM，无预算上限 | H#19；D§14.4 | 给 council 加 token/时长预算 |
| P1-51 | 子代理嵌套/并发/上下文传播/会话续跑可配 | 深度硬编码 1、无并发上限、无 fork_turns、无续跑 | C§1.5、C§3.5；G#29 | 先把三者做成显式参数 |
| P1-52 | 子代理结果回传契约（degraded 信封 + rawPreview + 结构化输出用工具调用） | 「上一阶段输出格式不对」现在会让下游全崩 | H#13、H#18 | 引入 ok/degraded 信封与必须调用工具的结构化输出 |
| P1-53 | 阶段间契约（单一 schema 源 + 每角色契约 + 三层降级解析） | 角色契约散落且解析无降级 | H#13、H§2.3#4 | schema 单源 + 三层解析尝试 |
| P1-54 | 工具调用级 guard（角色白名单 + 入参校验 + 规则链） | 现在权限是三档粗粒度，无法表达「同工具参数违规就拦」 | H#14 | 在工具分发处加规则链 |
| P1-55 | 确定性 host 校验 + LLM 兜底 + 重校验闭环 | 纯逻辑抓硬矛盾零成本零幻觉，比全交 LLM 便宜一个数量级 | H#15、H§2.3#2 | 校验-兜底-重校验三步闭环 |
| P1-56 | 单轮 Arbiter 作为便宜裁定点 | council 是多轮讨论，缺便宜可预测的单轮裁定 | H#16 | 单轮+结构化决策+每次落盘（独立库） |
| P1-57 | Agent Team durable roster / task board / mailbox 事件面 | roster 与结果现在是进程内状态 | F§2E23 | 把三者事件化 |
| P1-58 | council 席位失败补偿、裁决闭环、席位/权重可配 | 失败席位只记档；闭环只到「编译成 team task」 | D§14.1/14.2/14.3 | 补补偿与回执回收；席位可配 |
| P1-59 | ask 全生命周期（超时默认答案、替换旧 pending 先 deny、定时清理） | 澄清卡现在会永久挂起或语义冲突 | I#44 | 超时默认作答（可配 0=不自动答） |
| P1-60 | 并发执行器聚合抛错 + 启动错峰 + 优雅 drain | 立即抛会丢掉在途昂贵调用的结果 | I#40 | 等全部跑完再聚合抛 |
| P1-61 | 会话 fork/branch 产品面与分支摘要 | fork 已有，但回退会丢上下文 | H#29；C§1.4 | 给分支生成摘要 |
| P1-62 | 会话树/工作区体系/来源徽标/排序稳定性 | 会话列表会随活跃时间上下跳 | A§6.4 | 排序键改创建时间 + 项目分组固定序 |
| P1-63 | resume 一致性自检 + 跨项目/跨 worktree resume | 链被截断时无法察觉 | G#25、G#26 | checkpoint 位置比对 + 同仓 worktree 续接 |
| P1-64 | SQLite 事件序列索引与 JSONL 双轨（热路径查询） | fold 是全量重放，会话多时恢复变慢 | G#28 | 只做热路径索引，且不进真相路径 |
| P1-65 | 增量投影缝与 watermark 缓存 | 全量重放是恢复成本的主要来源 | F§2A3 | 可注册纯 fold 单元 |
| P1-66 | 文件变更订阅驱动的 UI 增量与工作区导出 | 无推送通道，前端只能轮询；导出会悄悄少东西 | I#25、I#26 | 事件带 taskId 隔离 + 排除清单回显 |
| P1-67 | 沙箱拒绝的归因与自愈链 | 现在只把裸跑写进 ask 文案，没有申请授权与白名单反灌 | E§3#16、E§1.2 | 具名路径 + request_path_access + grantPath 反灌 |
| P1-68 | 沙箱失败规则的表达力（退出码门控 + 整行精确排除 + 致命签名） | 现在无法表达「Landlock 失败必须是退出码 125」 | F§2D18、F§3#5 | 把规则升成结构 |
| P1-69 | 沙箱策略分层与网络单独成策略 | 现在 profile 是一整块 | G#23 | 拆 base/network/preferences |
| P1-70 | hook 行为面与执行策略（可改写入参/阻止/追加上下文；failureMode/重试/并发/队列） | 无外部 hook 即无生态（与 P0-20 同源，此处为质量细节） | G#36；C§7.9、C§10.13、C§11.7 | 在 P0-20 的协议上补策略字段 |
| P1-71 | 企业级集中配置与组织策略层、审计日志 | 无组织级策略与审计 | C§10.21 | 先定配置层级与不可削弱语义 |
| P1-72 | TUI 产品面（滚动回溯/鼠标/分页/插件化 sidebar/keybind/theme） | 视口硬编码 40 行、无回溯无鼠标 | D§18.2；F§2H34；E§1.2(tui/) | 先做滚动回溯（最影响日常使用） |
| P1-73 | 桌面端机制面（多会话标签/内嵌终端/Cockpit/SideChat/Rewind/GoalBar/语音/系统集成） | 桌面是机制密度最高的一页，daluo 只有 TUI + server | A§7.4 | 拆成独立立项（非 P0，属产品壳） |
| P1-74 | IDE/SDK 嵌入形态（ACP/契约层/SDK 工厂/内存 session/传输抽象） | 内核不感知 UI 是同时养多端的唯一路径 | G#37；H#27/28；F§2H37 | 先做「内存 session + 事件订阅」的最小可嵌入面 |
| P1-75 | 非交互输出工程化（NDJSON 卫生守卫、失败不输出半成品 JSON、退出码规范、程序化凭据） | CI 可预测性的基础 | G#35、G§3#8；C§5.8、C§4.8、C§6.8、C§9.8 | 先定输出契约与退出码表 |
| P1-76 | 服务端队列语义（busy 入队 + queued 回显 + abort 两级 + forceStop 先落盘 + 落盘串行化 + 状态唯一写入口） | 纯本地就能吸收，直接加固 daluo 已有的 steps/abort/落盘 | I#8/9/10/11/12、I§4#4/5 | 按报告 P0 建议逐条吸收（不需引入远端概念） |
| P1-77 | 就绪探针与状态恢复（startup-ready + 一次拉回 queue/current） | 「连上」不等于「能用」；重连后队列会丢 | I#5、I#6 | 3s 判活 + 有界退避 + 状态快照拉回 |
| P1-78 | 静态门体系（verify-*、完整度门、覆盖率/重复度门、文档新鲜度、源码预算棘轮） | daluo 有 check:erasable 等，但门数量与覆盖面差异大 | F§2I41、F§1.3、E§4.1 | 从「完整度门」与「源码预算棘轮」两条开始 |
| P1-79 | 关键域补真闭环（guardian/council/computer-use/skills-fs/auto-memory/TUI/plan-mode） | 只有 mock 的域等于没有回归保护 | D§20 | 复用现有 smoke 骨架 + key-gated，各加一条真闭环 |
| P1-80 | 事故复盘体例与决策记录（固定结构 + seq 证据 + 归档冻结） | daluo 有 spec 与 TODO，缺可查的失败叙事 | F§2I40、F§3#12、F§4.1 | 立 postmortem 体例并要求 seq 作为证据 |
| P1-81 | 「闸必须自证能失败」与「规则必红过」 | daluo 已有方向（规则必红过），需要变成机械要求 | F§4.4#2、F§4.3#3 | 新增闸必须附违规样本变红记录与退出码 |
| P1-82 | 「模型可见 ⟺ 已记录」的机械断言 | 与 daluo 第一原则同源，但缺运行时断言 | F§4.4#5 | 加运行时不变量断言 |
| P1-83 | CI 与提交闸的补偿 | 唯一自动闸是本地 pre-commit（CI 撤销是用户决定） | D§20 | pre-push 或手动清单把冒烟跑一次并记账 |
| P1-84 | 全自动模式的硬边界与「无后端即如实告知」 | 已把裸跑写进 ask 文案，但敏感文件/破坏性命令规则集偏薄 | A§5.2；D§3.3 | 规则集结构化 + 硬边界不随档位放宽 |
| P1-85 | 授权视图与会话级热切的产品化 | escalation 单向、无 TTL；无集中授权总览 | A§5.3；D§6 | 授权总览 + 会话级热切语义 |

### 11.3 P2（只有少数家做的差异化能力，可选）

| # | 条目 | 谁在做 | 来源 | 可选动作 |
|---|---|---|---|---|
| P2-01 | 缓存保活 ping（每 5 分钟维持 5 分钟 TTL） | Aider | C§8.1、C§8.10#3 | 只在确认命中率敏感时做 |
| P2-02 | 「缓存已冷就短路」的顺序 | Claude Code | G§3#7 | 与 P1-32 合并 |
| P2-03 | 把缓存成本写成交互约束（模式不可中途改） | Amp | C§9.1、C§9.10#3 | 产品立场选择，不必跟 |
| P2-04 | 「系统模型」分层承担压缩与多模态 | Amp | C§9.1、C§9.10#4 | 需要先有模型分层概念 |
| P2-05 | 压缩执行者建模成具名隐藏 agent | opencode | C§3.1、C§3.10#1 | 与 daluo 的 agent 模型天然契合，低风险 |
| P2-06 | 压缩阈值作用域 total / body_after_prefix | Codex | C§2.1、C§2.10#4 | 阈值作用域加一个枚举 |
| P2-07 | 显式拒绝自动上下文管理 | Aider | C§8.1、C§8.10#5 | 与 daluo 立场相反，仅作记录 |
| P2-08 | 仓库级符号地图 Repo Map（每次请求全量 + 重要性裁剪） | Aider；天枢 buildRepoMap | C§8.1、C§11.1；E§1.2(repo/meridian-graph.ts:73) | 先解决 repo_graph 的「收益未核实」问题 |
| P2-09 | 代码模式（写 JS 代替 N 次工具调用 + 沙箱与预算） | Codex、opencode | G#17、G§1.2 | 需先有 JS 沙箱 |
| P2-10 | 编辑格式作为一等抽象 + 按模型适配（whole/diff/diff-fenced/udiff） | Aider | C§8.2、C§8.10#1、C§11.2 | 按模型适配是真实痛点，可先做 diff 系 |
| P2-11 | 死循环检测 doom_loop | opencode | C§3.2、C§11.2 | 一条权限默认 ask 即可 |
| P2-12 | 命令安全性由模型逐条打标 | Cline | C§7.2、C§7.10#2 | 需先有模型侧风险标注通道 |
| P2-13 | 专有工具：oracle / librarian / painter | Amp | C§9.2、C§9.10#2 | 与 daluo 定位差异大，可选 |
| P2-14 | plan mode 做成模型可调用工具 | Gemini | C§5.2、C§11.2 | daluo 的 plan mode 是否已工具化未核实 |
| P2-15 | 自文档查询工具 | Gemini | C§5.9、C§11.2 | 低成本，可与 skills 合并 |
| P2-16 | Starlark 规则引擎 + tree-sitter 复合命令拆分 | Codex | C§2.3、C§11.3；G#18 | 与 P1-04/P1-05 同源 |
| P2-17 | 网络双开关语义矩阵 | Codex | C§2.3、C§2.10#2 | 与 P0-25 合并 |
| P2-18 | 审批人外包给 reviewer 子代理 + 本地策略文件 | Codex | C§2.3、C§2.10#3 | 可复用 daluo 的 Guardian 与 subagent |
| P2-19 | 沙箱作用域 per-command vs whole-process | Factory | C§4.3、C§4.10#2 | 需先有 hook/子代理在边界内的语义 |
| P2-20 | hook 本身也在沙箱内执行 | Factory | C§4.9 | 依赖 P0-20 |
| P2-21 | sandbox.json 多源合并规格 + SSRF 默认阻断 | Cursor | C§6.3、C§6.10#1、C§11.3 | 与 P0-25 合并 |
| P2-22 | 硬编码保护路径清单（含哪些配置目录反而可写） | Cursor | C§6.3、C§6.10#2 | 可对 daluo 的 profile 做同款清单 |
| P2-23 | 五种 OS 级沙箱实现 | Gemini | C§5.3、C§5.10#3 | daluo 已有三后端，缺容器/gVisor/LXC |
| P2-24 | 重定向默认禁止 + 逐规则豁免 | Gemini、Cline | C§5.3、C§7.3、C§11.3 | 先在 bash 规则里表达重定向语义 |
| P2-25 | 策略引擎带优先级与子代理维度 + denyMessage 解释 | Gemini | C§5.3、C§11.3 | 与 P1-04 合并 |
| P2-26 | 权限提示可加注释（Yes 后转发模型 / No 作为拒绝理由） | Claude Code | C§1.3、C§11.3 | 交互层小改动 |
| P2-27 | 工作区外路径作为独立权限域 | opencode | C§3.3、C§3.10#3 | daluo 已有可及根概念，可对比补齐 |
| P2-28 | 「always 批准」范围由工具申报 | opencode | C§3.3、C§11.3 | 需要工具元数据支持 |
| P2-29 | 默认不请求批准、权限交给可编程插件（tool.call 四种返回语义） | Amp | C§9.3、C§9.10#1 | 与 daluo 立场相反，仅作记录 |
| P2-30 | 子代理输出扫描（prompt-injection 形状标记） | Claude Code | C§1.5、C§1.10#4 | 与 G6-61 的清洗同源 |
| P2-31 | 子代理禁止提问 | Factory | C§4.5、C§4.10#3 | 与 daluo 「askUser 通道」语义相反，需权衡 |
| P2-32 | 子代理模型暴露给 hook | Cursor | C§6.9、C§11.4 | 依赖 P0-20 |
| P2-33 | 子代理工具隔离架构级 + 内联专属 MCP | Gemini | C§5.5、C§11.4 | daluo 已用 registry 收窄，可对照 |
| P2-34 | 内置子代理设计动机成文 | Cursor | C§6.5、C§11.4 | 文档性收益 |
| P2-35 | worker/validator 双角色 + 分别配模型与推理档 | Factory | C§4.5、C§4.10#4 | 与 P1-50 一起考虑 |
| P2-36 | 远端执行作为一等模式（orb / runner / in-cloud） | Amp、Cursor | C§9.8、C§11.4 | 需先有远端资源概念 |
| P2-37 | 沙箱即服务整条线（远端会话 + SDK 连接） | hicode-sandbox | I#1、I§2.4 | 新架构，需单独立项 |
| P2-38 | 单端口反代 + 边缘鉴权网关（口令四通道 + Accept 分流） | hicode-sandbox | I#2、I§2.6 | 仅在做托管时必要 |
| P2-39 | 「以后端自报端口为准」的反代 | hicode-sandbox | I#3 | 仅在做托管时必要 |
| P2-40 | ack RPC 统一壳 + payload 摘要日志 | hicode-sandbox | I#4 | 本地 RPC 面也可用 |
| P2-41 | 鉴权先比长度再 timingSafeEqual + 免鉴权白名单 | hicode-sandbox | I§2.6、I§4#1 | 若 daluo server 暴露则应当采用 |
| P2-42 | 多租户（appId 与 sandboxId 组合 token；scopeInfoOf 如实回显） | hicode-sandbox / procode-ide | I§2.6 | 仅在做托管时必要 |
| P2-43 | 沙箱能力自检（三类探测 + 落文件 + 可进健康检查） | hicode-sandbox | I#36 | 对 daluo 的 LSP/工具链探测有参考 |
| P2-44 | 离线依赖资产（清单 + 版本归档 + 保留策略） | hicode-sandbox | I#35 | 仅离线场景 |
| P2-45 | 技能/资产内容指纹多版本 + 双层 + 锁定 | hicode-sandbox | I#33 | 与 daluo skills 单 provider 形成对照 |
| P2-46 | worker 池（fingerprint 分池 + 亲和 + 活跃上限 + 空闲回收 + 隔离分级 + 自愈） | hicode-sandbox | I#14/15/16/18 | 「探针健康 ≠ 执行健康」原则现在即可用于工具可用性判定 |
| P2-47 | 端口发现（进程树归属 + 基线固定） | hicode-sandbox | I#19、I§4#8 | 若做 dev server 管理则必要 |
| P2-48 | 孤儿进程「下次启动先收尸」 | hicode-sandbox | I#20、I§4#9 | 与 P0-31 同类，可一起做 |
| P2-49 | 会话分享/可见性与多人协作 | Amp、OpenCode | C§3.4、C§9.4、C§11.4 | 产品形态选择 |
| P2-50 | 线程跨端续接 | Amp | C§9.4、C§11.4 | 依赖多端与统一会话实体 |
| P2-51 | Memory Bank 式官方方法论（结构化 markdown 约定） | Cline | C§7.6、C§11.5 | 纯文档/skills 层，成本低 |
| P2-52 | 卷弧双层滚动规划 + 每 N 章全局重梳理 | spica | H§2.3 | 「长篇整体漂移」的对策，通用化可迁移 |
| P2-53 | 多路召回合并 rerank（四路来源、同章合并、远章稳定优先） | spica | H§2.3 | 与 P1-37 合并 |
| P2-54 | contextual embedding（先写上下文前缀再 embed） | vega | H#11、H§2.4#5 | 升级向量检索时的关键技巧 |
| P2-55 | 标注即 few-shot 即测试集 | vega | H#10、H§2.4#4 | 低成本建评测集的最佳路径 |
| P2-56 | 名归一（权重驱动正名 + 拒绝 LLM 噪声别名） | vega | H§2.4#2、H§4#13 | 实体归一场景必要 |
| P2-57 | 领域插件注册表（entry points + 热重载 + 内核领域中立） | vega | H#9、H§2.4#3 | 与 daluo skills 形成「可编程 vs 文本」的对照 |
| P2-58 | 漂移指纹（把风格/行为不一致变成可计算指标） | spica | H#6、H§2.3#3 | 可先做「回复长度/工具使用/格式遵循率」指纹 |
| P2-59 | 否定式风格约束（禁用词表，出现即失败） | spica | H#24 | 给子代理写约束时直接可用 |
| P2-60 | 承诺/待办 ledger（任意「被承诺但未完成的事」） | spica | H#5、H§2.3#1 | 与 goal/TODO 打通 |
| P2-61 | 传输抽象分层（CBOR 分帧）与 in-memory session 工厂 | pi | H#27、H#28 | 与 P1-74 合并 |
| P2-62 | 扩展面二分（事件只读 vs hook 可改） | pi | H#30 | 依赖 P0-20 |
| P2-63 | 从 CLI --help 自动生成技能 + 技能按 sha256 精确退役 | 天枢 | E§1.2(`cli-skill-generator.ts:232`、`skill-loader.ts:904`) | 技能治理的巧解，daluo 单一 provider 可直接加 |
| P2-64 | 计划事实锚校验（回读磁盘校验 missing-file/line-out-of-range/root-mismatch） | 天枢 | E§2#12、E§1.2(`plan/plan-fact-anchors.ts:129/297`) | 纯函数，可脱离框架先落地（报告附录 A 第 8 条） |
| P2-65 | 契约密封（批准后 sha256 密封，改写需显式豁免留痕） | 天枢 | E§2#12 | 与 plan 工具合并 |
| P2-66 | 项目编年史 + dream 蒸馏 + songline 接力 | 天枢 | E§2#15、E§1.2(`constellation/`) | 与 daluo 事件日志同源，可低成本试做 |
| P2-67 | 免疫系统三层 + 统一劝导总线 + advisory 采纳核销 | 天枢 | E§2#13、E§1.2(`advisory-readback.ts:475`) | 「发后不管的广播 → 有账可查的闭环」可先做核销 |
| P2-68 | 计划缓存 / Agent JIT / MCTS 规划 / bandit 晋升闸 | 天枢 | E§2 次级 | 高阶规划，先不做 |
| P2-69 | 触发式自启（cron 8 种触发 + 信任分级审策略） | 天枢 | E§1.2(`server/cron-scheduler.ts:16-56`)、E§2#15 | 与 P0-22 合并；信任分级「审批请求 fail-closed 中止而非挂起等人」值得直接抄 |
| P2-70 | 工具定义字节稳定的集群派发（galaxy） | 天枢 | E§1.2(`tools/galaxy.ts`) | 与 P1-36 合并 |
| P2-71 | `--help` 反解命令树生成 SKILL.md（commander/click/argparse 三 dialect） | 天枢 | E§1.2 | 与 P2-63 合并 |
| P2-72 | CPU worker 池（diff/事件解析移出主线程 + 空闲回收 + 非法值处理） | 天枢 | E§1.2、E§3#14 | 只有在恢复变慢时才需要 |
| P2-73 | 世界状态由 host 主动喂给 agent（同一份数据服务人与 agent） | spica | H#4、H§2.3 | 与 P1-38 配套 |
| P2-74 | 单轮 Arbiter + 独立审计库（落盘失败不阻断） | spica | H#16、H§2.3#5 | 与 P1-56 合并 |
| P2-75 | Agent Notes（2,206 篇决策记录，归档冻结） | dsh | F§2I40 | 与 P1-80 合并 |
| P2-76 | 无 key 录制会话回放测试 + 快照所有权约定 | dsh | F§2I39 | 与 P1-79 合并 |
| P2-77 | 60 个 verify-* 静态门 + 生成物新鲜度门 | dsh | F§2I41 | 与 P1-78 合并 |
| P2-78 | 类型图生成 → 强类型 RPC（Remote namespace） | dsh | F§1.1(`api/typert/generator`) | 大型重构，先不做 |
| P2-79 | 模型自己写插件并热挂载（tool-cordis / plugin_manager） | dsh | F§1.1 | 与 P0-20 生态面相关 |
| P2-80 | 委派给别的 agent 产品（七种 subagent provider 同接口） | dsh | F§1.1、F§2E22 | 与 daluo 的 `context:'fork'` 诱饵参数形成对照，可先修该参数 |
| P2-81 | 多协议 provider 同一接口（in-process/spawn/fork/ACP） | dsh | F§2E22 | 与 P1-24 合并 |
| P2-82 | 运行时不变量注册表 + 空 checker 判非法 | dsh、sirius-base | F§2G33、F§3#22 | 与 P1-82 合并 |
| P2-83 | 图片卸载（image offload）作为 message projection | dsh | F§2B8 | 与 daluo 多模态缺口一起考虑 |
| P2-84 | worker 子进程 NDJSON 协议与 SIGTERM→300ms→SIGKILL 梯度 | 天枢 | E§1.2(`agent/worker-process/`) | 与 P0-14 合并 |
| P2-85 | TUI 渲染核的逐文件 Apache-2.0 保留与二次演进 | 天枢 dsh 插件 | A§10.2 | 许可与归属实践参考 |

---

## 12. 明确排除项（daluo 有意不做 / 立场相反 / 有报告记载的理由）

> 以下条目**不进入 P0/P1/P2**。判定依据是报告里明确记载的立场、红线或既有决策；凡只是「报告没写」的都不算有意不做，一律归入第 13 节盲区。

| # | 排除项 | 理由（报告原文要点） | 来源 |
|---|---|---|---|
| X-01 | 引入第二真相源（SQLite/DB 作为会话真相） | daluo 红线：事件溯源 JSONL 是唯一真相，「禁的是当真相，不是引入 SQLite」；派生索引删掉只丢可再生数据 | D§19；F§4.3#5 |
| X-02 | loop 内硬编码 overflow/compaction/fork/text-loop 分支 | sirius-base 的教训被 daluo 直接吸收，对策是「分支必须是 Step 不是 if」 | F§4.3#1 |
| X-03 | 双 DI 体系 / 多套依赖注入栈 | daluo 对策：唯一 DI = fork 的 `@daluo/cordis` | F§4.3#2 |
| X-04 | spec 与实现分两次提交、spec 事后补 | daluo 硬要求「spec 与实现同 commit + pre-commit 强制 + 规则必红过」 | F§4.3#3 |
| X-05 | 铺空壳能力面（先建 50+ provider / 先建 TUI 目录） | daluo 对策：先做最小可跑闭环，不铺空壳 | F§4.3#4 |
| X-06 | 简化版能力吸收（规模不同量级也算完成） | sirius-base「能力吸收铁律」8 条被 daluo 引用为红线：N/10 = 未完成 | F§4.3#6 |
| X-07 | 自动 git 提交作为默认安全模型（Aider 式） | daluo 有权限三档 + 沙箱 + 审批，不靠默认自动提交兜底 | C§8.3（与 daluo 立场对照） |
| X-08 | 默认不请求批准（Amp 式，权限完全交给插件） | 与 daluo「权限档位 + 沙箱硬边界」立场相反 | C§9.3、C§9.10#1、C§11.8 |
| X-09 | 「不强制 token 上限、只报告提供方错误」的立场 | daluo 做自动压缩，与该立场相反（仅作设计选项记录） | C§8.1、C§10.19 |
| X-10 | 让子代理成为人机对话入口（子代理向用户提问） | daluo 的 escalation/subagent 走 fail-closed 回报，不把子代理变成交互入口 | C§4.5（对照） |
| X-11 | 云端会话分享默认公开（OpenCode share 式） | daluo 是本地优先（「代码不会上传到天枢服务器」式定位），无 cloud 会话实体 | C§3.4（对照）；A§5.4 |
| X-12 | 用「换个位置的桥接层」假装去层 | 元教训被列为判据：执行体 >80% 由深层服务承载 + 上层 pass-through = 换皮 | F§4.4#4 |
| X-13 | 把「shadow 只观测」的遥测计为「拦截」式话术放大 | 报告点名这是话术放大（CVM 向量层默认 shadow），daluo 的纪律是「不静默降级 / 如实标注」 | B 主张3(d)、B§4#11 |
| X-14 | 公开不可达的「实证/可复现」背书（无脚本无原始数据） | 报告的结论口径：这类措辞比直白夸大更难验证；daluo 走「给不出证据就写未核实」 | A§13.2、B§6 |
| X-15 | 文档索引与内容脱节（索引存在但文件缺失） | 报告记为结构性债（920/1036 缺失）；daluo 的选择是「spec 与实现同 commit」 | B§3.4、B§5(c) |

---

## 13. 本轮调研的盲区（报告自述「未核实 / 未见文档 / 未取得数据」）

> 分三类：**A 类** = 天枢侧（文档与源码都没给）；**B 类** = 竞品侧（官方文档未写）；**C 类** = 调研方法/环境侧（工具不可用、平台不可达、被拒、未跑）。

### 13.1 A 类：天枢侧看不到的（A§14、B、E、天枢自身缺失）

| # | 盲区 | 报告标注 | 补调研该往哪查 |
|---|---|---|---|
| A-01 | 72 个 hook 的名称、清单、装配顺序、失败处理；5 大阶段分别是什么 | A§1.1、A§14 | 读源码 `src/agent/hooks/`（E 已数到 75 个模块文件）+ `create-runtime-hooks.ts` 五阶段装配 |
| A-02 | Sensorium 六个维度的完整名称（只举例进度/风险/上下文寿命） | A§1.2、A§14 | 源码 `context/` 与 `agent/` 中的状态感知模块 |
| A-03 | `trap-and-emulate` 在 CVM 中的具体含义 | A§1.1、A§14 | 源码搜索该词，或向作者索取设计文档 |
| A-04 | 星域切换的实现（配置字段、是否热切、能否自定义）；每域提示词差异、工具白名单内容、决策阈值语义、auto 路由关键词表 | A§1.5、A§14；B 主张2（工具白名单已证伪） | `src/agent/star-domain-data.ts`（B 已读）；热切语义需读 `main.ts` 换域路径 |
| A-05 | 提示词冻结的分层结构、缓存锚点数据结构、压缩后一致性校验 | A§1.3、A§14 | `src/prompt/`（E 已有块上限与指纹模块清单） |
| A-06 | reasoning effort 路由的档位与规则 | A§1.7、A§14 | 源码 `model/` + config schema |
| A-07 | 50 个工具的名称、语义、参数、边界情况（全维度空白）；四档各装哪些工具 | A§2.1、A§14 | `src/tools/`（E 给出 44 个 full preset + EXTENDED 层）；`tools/tool-preset.ts` |
| A-08 | MCP server 配置方式、传输协议、权限模型 | A§2.2、A§14 | `src/mcp/`（E 有 policy/oauth/failure-classifier）；MCP 连接级审批门仅见 issue #231 |
| A-09 | 记忆召回算法（全站无向量/embedding/索引/RAG/相似度字样）；记忆 schema、去重/冲突消解、「治理/约束类」判定规则 | A§3.3、A§14 | `src/memory/`（E 给出 essence-gate / knowledge-index / unified-memory） |
| A-10 | 信息素样本的字段与生成方式 | A§3.2、A§14 | `context/stigmergy.ts`（E 有半衰期 7 天） |
| A-11 | 子代理数量与并发上限、波次划分算法、五个「席位」的身份、分歧裁决机制、子代理间通信格式 | A§4.2、A§14 | `agent/council/`（12 文件）、`agent/` worker 委派；「五席」需查 `/review max` 实现 |
| A-12 | 沙箱底层实现（文档无 seatbelt/landlock/namespace/容器字样）、敏感文件判定规则、破坏性命令规则集、「高风险」分类标准、审批超时行为 | A§5.4、A§14 | 源码 `platform/`、`tools/sandbox-profile.ts`；审批超时行为需读 TUI 审批状态机 |
| A-13 | 项目会话目录的具体路径（天枢文档自述「以主仓文档为准」）；交接文档字段结构；倒带语义细节；检查点粒度 | A§6.3、A§7.5、A§14 | `server/session-manager.ts`、`agent/checkpoint.ts` |
| A-14 | `tianshu-vscode` 的功能、命令、配置（全站仅一句存在性声明）；Skills 格式规范（仅知后缀 .md 与目录） | A§7.2、A§14 | 主仓 `vscode-extension/`；`skills/skill-loader.ts` |
| A-15 | Agent SDK 的实际接口（自述设计与内测、伪代码示例） | A§10.3、A§14 | 尚未发布，只能等 |
| A-16 | 指标名、阈值、采样方式、导出格式、查看位置；基准测试工具（列为路线图）、任何基准脚本 | A§9.1、A§9.3、A§14 | `src/cache/`、`src/benchmark/`（B 已核到只有 2 个冒烟任务集） |
| A-17 | 团队协作（自述「后续版本继续完善」）、本地模型集成（Ollama/llama.cpp 列为路线图） | A§10.4、A§14 | 路线图，无实现 |
| A-18 | 95–99% 命中率的原始数据集（2,001 请求不在仓内，落点作者本机 `~/.rivet/sessions/`）；A/B 实证的 7 份数据源与 `test/ab-control` 分支均不存在于公开仓 | B 主张1(c)(d)、B 主张6(b) | 需作者提供私有仓数据或工程指标文档 |
| A-19 | 「56% 崩溃 → 99.6% 稳态」优化实录（`docs/analysis/2026-06-02-cache-optimization-journey.md` 在公开仓不存在） | B 主张1(f)、B§6 | 同上；`docs/INDEX.md` 引用了但缺失 |
| A-20 | 跨产品对比评测（vs Claude Code / Codex）：无脚本、无数据、无结论；官网反而声明「不是独立的 Claude Code 集成」 | B 主张6(a) | 不存在，勿以「天枢大概有」假设 |
| A-21 | 测试「0 失败」与 main CI 健康（未运行套件验证；#241/#230 直指 main 恒红） | B§3.5、B§4#12 | 在干净环境跑全量套件并记录 |
| A-22 | `src/failures/` 不是失败语料库而是 67 行写样例工具；`.gitignore` 排除 `failure-samples/**/transcript.raw.jsonl` | B§3.3 | 真实失败语料不进公开仓 |
| A-23 | 默认关闭子系统（anchor-break-scout、appendix-trace、大量 RIVET_* 开关）在生产中的正确性证据 | E§4.4 | 需真实会话遥测，公开仓无法验证 |
| A-24 | 团队能力 / 本地模型 / 基准工具三项均为路线图；Pro 名额三处口径不一致（1000 / 200 / 300） | A§11.4、A§14 | 商业口径问题，非机制 |

### 13.2 B 类：竞品官方文档未写的（C 附录 A.1 全量）

| # | 产品 | 未见文档的条目 | 补调研该往哪查 |
|---|---|---|---|
| B-01 | Claude Code | 无重大缺口（十项均有文档） | — |
| B-02 | Codex CLI | 是否保留最近 N 轮；prompt cache 处理；`apply_patch` 匹配算法与失败回退；Bash 输出截断/超时/后台；会话落盘格式与恢复语义；压缩后能否恢复；子代理嵌套限制；CLI 退出码 | 读 `codex-rs` 源码（`apply-patch/`、`rollout/`、`core/`）；G 篇已补到部分源码证据 |
| B-03 | OpenCode | 压缩触发阈值；保留最近 N 轮；prompt cache；edit 匹配算法与回退；bash 输出/超时/后台；OS 级沙箱；会话落盘格式与 fork/分支；压缩后恢复；子代理隔离与结果回传；显式记忆工具；JSON 输出与退出码；调试能力；是否可作 MCP server | 读 `packages/opencode`、`packages/core`；G 篇已补到 edit 级联与 snapshot 源码证据 |
| B-04 | Factory Droid | 保留最近 N 轮；prompt cache；ApplyPatch/Edit 匹配算法与回退；bash 输出/超时/后台；会话落盘格式；压缩后恢复；显式记忆工具；是否双向 | 无本机源码，需官方文档更新或实测 |
| B-05 | Gemini CLI | 保留最近 N 轮；`replace` 失败回退；会话历史落盘格式；plan mode / subagents / remote agents 标 🔬 可能不完整 | 读 `gemini-cli` 源码（本批未拉取） |
| B-06 | Cursor CLI | 压缩阈值配置；保留最近 N 轮；prompt cache；writeToolCall 匹配算法与回退；bash 输出/超时/后台；Read 截断上限值；会话落盘格式；压缩后恢复；子代理嵌套；显式记忆工具；退出码取值表；是否双向 | 无源码，需实测或官方文档 |
| B-07 | Cline | Auto Compact 触发阈值；保留最近 N 轮；编辑与命令工具具体语义；bash 输出/超时/后台；`CLINE_SANDBOX` 的沙箱实现与策略语法（只见变量名）；fork/分支；JSON 之外的输出格式；退出码；显式记忆工具；是否双向 | 需源码或实测 |
| B-08 | Aider | 保留最近 N 轮（立场上不存在）；Bash 工具；会话恢复；fork/分支；子代理（无）；AGENTS.md 式规则发现（改用手工 `--read`）；显式记忆工具；MCP；JSON 输出；退出码；hooks；是否双向 | Aider 是 Python 包，可本地装并读源码 |
| B-09 | Amp | 压缩阈值；保留最近 N 轮；edit_file 匹配算法与回退；bash 输出/超时/后台；OS 级沙箱（以 orb 替代）；fork/分支；线程落盘格式；压缩后恢复；子代理嵌套；显式记忆工具；退出码；是否双向 | 无源码，需实测 |
| B-10 | 跨产品（全部） | 「是否保留最近 N 轮」在 9 家中几乎都没写；「prompt cache 处理」只有 Claude Code / Aider / Amp 有文档 | 这 2 项是全批最系统的文档盲区，需逐家源码/实测 |

### 13.3 C 类：调研方法与环境侧盲区（D 未核实项 / E、F、G、H、I 自述边界）

| # | 盲区 | 报告标注 | 补调研该往哪查 |
|---|---|---|---|
| C-01 | daluo 的 codemap 图统计（包数/符号数/边数） | D「未核实项」#1 MCP 工具不可用，用文件数/LOC 替代 | 挂上 codemap MCP 后重跑 |
| C-02 | daluo 真 key 冒烟是否全绿（`.env` 有 key 但未执行，会产生费用与副作用） | D「未核实项」#2 | 在受控环境跑 `npm run test:smoke` 并记账 |
| C-03 | daluo cua-driver 真 SDK 能否跑通（依赖 @trycua/cua-driver + macOS TCC 权限） | D「未核实项」#3、D§20 | 装依赖并在真机授权后验证 |
| C-04 | Windows 路径/沙箱行为（`SANDBOX_CHAINS.win32 = []` 是读代码结论） | D「未核实项」#4、D§4 | Windows 机器上核实 |
| C-05 | `bwrap` 真跑（本机 macOS，`sandbox-bwrap-real.test.ts` 被 skip） | D「未核实项」#5 | Linux 上跑该测试 |
| C-06 | `docs/` 站点与 `spec/`（90 份）的逐条一致性（只抽读约 15 份） | D「未核实项」#6 | 全量比对，尤其 4 处已发现的脱节点 |
| C-07 | `workspace.json`（115KB）与 `.scratch/`（46 目录）未审计 | D「未核实项」#7 | 确认是否含产品代码或敏感信息 |
| C-08 | daluo Guardian 的「自身不可作恶」构造约束是否成立（`toolAllowlist=[]` 类似层） | F§2D20、F 附注「需核实」 | 读 `packages/core/src/agent/guardian.ts` 的构造与注册路径 |
| C-09 | 天枢的沙箱真假跑（四后端中任何时刻只有一套被真跑；provider-probe 依赖真实端点与用户 key） | E§4.3 | 逐平台跑并在 CI 记录 |
| C-10 | 天枢 `agent/worker-process/` 的崩溃/停杀梯度难以在 CI 稳定复现 | E§4.3 | 单独做稳定性专项 |
| C-11 | dsh `apps/*` 客户端内部实现细节；sirius `src/provider` 33 个文件的逐供应商差异；sirius `src/cli` TUI 组件逐项清单；三仓 CI 工作流文件 | F 附录「未覆盖」 | 逐项定点读 |
| C-12 | F 篇未做逐文件通读、未跑任何测试或构建 | F 附录「未做」 | 需要时再跑 |
| C-13 | G 篇对 Claude Code 源码的结论基于泄露版（2026-03-31 `.map`），其版本与当前官方发行版可能不一致 | G 篇对象说明 | 需与官方当前版本对齐后再判断 |
| C-14 | G 篇中标注「推断」的条目 | G 篇方法说明 | 逐条复核 |
| C-15 | mastra 是空目录（无源码、非 git 仓库） | H§1 | 无需进一步分析；若预期有内容需向仓库所有者确认 |
| C-16 | hicode-sandbox 的 CodeWave 平台面（billing / NASL Storage / doc-parse / snapshot API）已从仓库删除，「平台侧」只能从 standalone 与 IDE 客户端反推 | I 附 | 找平台侧代码或文档 |
| C-17 | procode-ide 的 `sandboxAPI.createSandbox/listSandboxes/checkSandboxReady` 是注入接口，真实实现不在本仓库 | I 附 | 「平台如何创建沙箱」只看得到契约与超时/重试策略 |
| C-18 | spec-agent-web 与 popo-sdk 已确认与调研无关，未展开 | I§1.4/§1.5 | 无需展开 |
| C-19 | 天枢第三方评价：HN 0 命中、V2EX 查无、搜索引擎只有作者短视频；Reddit 请求被拒（未取得数据）；Bing 与 DDG lite 返回 302/202 被拦；知乎未直接抓取 | B§5.1 | 换可用检索入口重跑（Reddit API、知乎站内检索） |
| C-20 | 天枢官网「讨论区」（/discuss、/community、/forum）全返回 200 但内容是 SPA 兜底首页，无社区实体 | B§5.1 | 无社区可查 |
| C-21 | GitHub issue/PR 是否为人工作业（`#227~#234` 同日连号，风格与 AI 批量提交相符，报告无法判定） | B§5.2 | 需要时可询问提交者 |
| C-22 | dsh 内 `inject` 相关事故（0001）后的覆盖是否完整；天枢的 A/B 开关（`STAR_SOUL`）默认行为 | B 主张6(b)、F§4.1 | 读源码；A/B 结论数字无法复核 |
| C-23 | sirius 的 `TODO.md`（252KB）与 `specs/`（186 篇）只做定点读取，未全量核对 | F§4.2、F 附录 | 全量比对以发现更多自认债 |
| C-24 | 本轮 9 份报告的抓取时间均为 2026-09-21，天枢版本口径本身不一致（官网 v3.21.1 vs changelog 停在 v3.13.0） | A§0.2、B 主张1(d) | 复核时以源码 HEAD 为准 |

---

## 14. 计数与说明

各组条目数（本文件表格实际行数，可用 `grep -c` 复核）：

| 组 | 主题 | 条数 |
|---|---|---|
| G1 | 上下文与提示词工程 | 50 |
| G2 | 工具面 | 62 |
| G3 | 会话与持久化 | 40 |
| G4 | 记忆与检索 | 50 |
| G5 | 编排与多代理 | 56 |
| G6 | 权限 / 沙箱 / 安全 / 审批 | 75 |
| G7 | 模型与 provider 工程化 | 30 |
| G8 | 可观测性与调试 | 29 |
| G9 | 产品壳与集成 | 55 |
| G10 | 工程基建 | 38 |
| **合计** | | **485** |

daluo 现状分布（485 条中）：`无` = 263 条 · `有（浅）` = 120 条 · `不确定` = 73 条 · `有（深）` = 29 条。

队列规模：P0 = 32 条；P1 = 85 条；P2 = 85 条；明确排除 = 15 条；盲区 = 24 + 10 + 24 = 58 条。

复核命令（在本文件目录下执行）：

```bash
grep -cE '^\| G1-[0-9]+ \|' J-master-inventory.md            # 各组条数，G1..G10
grep -cE '^\| P0-[0-9]+ \|' J-master-inventory.md            # 队列条数，P0/P1/P2/X
awk -F'|' '/^\| G[0-9]+-[0-9]+ \|/ {gsub(/^ +| +$/,"",$6); print $6}' J-master-inventory.md | cut -c1-6 | sort | uniq -c
```

**局限与诚实声明**

1. 本清单只做归并与搬运。凡某机制只在一份报告里出现、且该报告没有对 daluo 的结论，daluo 列一律标「不确定」，未做推断补齐。
2. 「有 N 家」是保守计数：C 篇有明确 tally 的直接采用，其余按报告点名可实现数量计数；同一产品在多份报告重复出现只算一家。
3. 同一机制被多来源提到时已合并为一条，来源并列；若读者发现两条实际是同一机制，属于合并粒度差异，不改变 daluo 现状判定。
4. P0 中有 6 条属「daluo 有同类能力但缺一层」的补丁型条目（P0-18/19/27/28/29/31），已在队列内注明；若核实 daluo 已具备应降为 P1。
