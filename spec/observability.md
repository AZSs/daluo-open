# 可观测性：OTel → Langfuse（`D-26`）

> 目标：一次 run = 一条 trace；LLM 请求 = generation（耗时/TTFT/usage/finishReason/错误）；
> 工具调用 = tool span。**默认关闭、默认不上传正文、失败不影响 run**。

## 用户故事

- 作为大罗的使用者，我要把每次 run 的模型与工具调用上报到 Langfuse，以便回看「慢在模型还是工具、token/成本花在哪、哪次调用失败/被截断」，而不是逐份翻 JSONL。

## 验收场景

- AC-1：假设没有任何遥测配置，当装配服务端/客户端，则**不建立导出器**、不发任何网络请求（零开销）；假设只给了 `LANGFUSE_PUBLIC_KEY`+`LANGFUSE_SECRET_KEY`，则端点解析为 `<LANGFUSE_HOST 或 cloud.langfuse.com>/api/public/otel/v1/traces`、鉴权为 Basic、并带 `x-langfuse-ingestion-version: 4`；假设给的是标准 `OTEL_EXPORTER_OTLP_*`，则按标准端点/头解析；采样率与正文采集开关由 `DALUO_OTEL_SAMPLE_RATIO` / `DALUO_OTEL_CAPTURE_CONTENT` 控制。
- AC-2：假设一次 run 里有一次 generation 与一次工具调用，当导出到 OTLP stub，则收到 **root（`daluo run`）+ generation + tool** 三个 span；generation/tool 的 `parentSpanId` 指向 root、`traceId` 相同；generation 带 `langfuse.observation.type=generation`、`gen_ai.request.model`、`gen_ai.usage.*`、`langfuse.observation.completion_start_time`（首包时标）；默认**不带** input/output；导出端点不可达时 `flush` 不抛、run 照常返回。
- AC-3：假设给 `LlmClient` 注入 generation 遥测，当它完成 `complete`/`completeStream`，则一次请求一个 generation span，结束带 usage/finishReason/真实模型（`servedModel`）；流式首包只在第一次标 TTFT；**每次尝试（含首次与每次重试）各一个子 span**（`llm.attempt #N`，父=generation，带尝试序号与模型），重试的起止可单独看，且 generation 收尾记 `langfuse.observation.metadata.retries`；请求失败时 span 标 ERROR 且异常照旧抛给调用方；经 `withModel` 等派生出来的 client 不丢遥测。
- AC-4：假设真起 server、假 LLM 要求一次 bash 再收尾，当跑完一轮并 flush，则本地 OTLP stub 收到 root + 两次 generation + tool（工具名/状态对得上）；假设不注入遥测、只在 `<configHome>/telemetry.json` 写 `{endpoint}`，则该配置也能启用（桌面端双击启动拿不到 shell 环境变量），server 关闭时 flush 完成。
- AC-5：假设 CLI/TUI 跑一轮，当经 `跑一轮`/`带遥测工具`，则 run 包一条 trace（sessionId/模型）、工具回调出入 tool span，原 UI 回调照旧各调一次；假设没有遥测，则直接 `runner.run`、不建 span（行为与从前一字不差）。
- AC-6：假设用 Langfuse v4 的 observation 模型，当导出一次 run，则**每个** span（root / generation / attempt / tool）都带 `langfuse.session.id` 与 `langfuse.trace.name`（可按会话/名字过滤），root/generation/tool 分别带 `gen_ai.operation.name=invoke_agent/chat/execute_tool`；请求带 `x-langfuse-ingestion-version: 4`；不使用旧 SDK 与 `/api/public/ingestion`。
- AC-7：假设显式打开 `captureContent`（`telemetry.json` 或 `DALUO_OTEL_CAPTURE_CONTENT=1`），当一次 LLM 请求完成，则 generation span 带 `langfuse.observation.input`（请求 messages 的 JSON）与 `langfuse.observation.output`（回复正文；只调工具时是工具调用），截断 16k；假设关闭，则两者都不出现（且不序列化 messages，零开销）。

## 设计

### 位置与依赖

- 接口在 `packages/core/src/telemetry/types.ts`（`遥测` / `GenerationTelemetry` / `遥测Span`）；实现在 `otlp.ts`。
- **不引 `@opentelemetry/*`**：桌面 `host.mjs` 由 esbuild 打单文件，OTel SDK 的 Node 依赖与动态 require 会放大包体与构建面；OTLP/HTTP JSON 是有界协议，自研可判据化（与 LLM/SSE 传输同一条口径）。
- `LlmClient` 只认 `GenerationTelemetry`（一半接口），不依赖后端。

### 映射（Langfuse）

| 我们的 span | Langfuse 属性 |
|---|---|
| root（`daluo run`） | `langfuse.trace.name`、`langfuse.session.id`、`langfuse.trace.metadata.log_file` |
| generation | `langfuse.observation.type=generation`、`gen_ai.request.model`、`gen_ai.response.model`、`gen_ai.usage.input_tokens/output_tokens/cached_tokens/reasoning_tokens`、`langfuse.observation.completion_start_time`、`langfuse.observation.metadata.finish_reason`、`langfuse.observation.metadata.retries` |
| tool | `langfuse.observation.type=tool`、`gen_ai.tool.name`、`gen_ai.tool.call.id` |
| attempt（generation 子 span） | `langfuse.observation.type=span`、`langfuse.observation.metadata.attempt`、`gen_ai.request.model`、status（失败 ERROR） |

`level=ERROR` + `status_message` 由 `end({status:'error'})` 推出；OTLP `status.code` 同步。

### Langfuse v4 兼容

- 只用 OTLP/HTTP（`/api/public/otel`）+ `x-langfuse-ingestion-version: 4`，**不用旧 SDK / 旧 ingestion**；
- v4 是 observation 为中心的：trace 级属性（`langfuse.session.id` / `langfuse.trace.name` /
  `langfuse.trace.metadata.*` / `langfuse.release`）**传播到每个 span**，否则 observation 级过滤/聚合
  查不到（只放 root 上等于没有）；
- root/generation/tool 带 `gen_ai.operation.name`（`invoke_agent` / `chat` / `execute_tool`）——v4 的
  智能 span 过滤看 `gen_ai.*`，root 不带会被当噪音；
- trace-level input/output 已废弃：v4 用 root observation 的 input/output；我们默认不采集正文，
  显式 `captureContent` 时也不写 trace 级字段。

### 配置（环境变量优先于文件）

- `LANGFUSE_PUBLIC_KEY` / `LANGFUSE_SECRET_KEY` / `LANGFUSE_HOST`（缺省 `https://cloud.langfuse.com`）；
- 或标准 `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` / `OTEL_EXPORTER_OTLP_ENDPOINT` / `OTEL_EXPORTER_OTLP_HEADERS`；
- `DALUO_OTEL_SAMPLE_RATIO`（0..1，缺省 1）、`DALUO_OTEL_CAPTURE_CONTENT`（缺省 0）、`DALUO_OTEL_SERVICE_NAME`、`DALUO_OTEL_DISABLED`；
- 桌面端：`<configHome>/telemetry.json`（`publicKey`/`secretKey`/`host` 或 `endpoint`/`headers`，加 `sampleRatio`/`captureContent`/`serviceName`）。文件里有密钥 ⇒ 建议 `chmod 600`；**密钥只进内存的 Authorization 头，不写日志**。

### 生命周期与边界

- 一次 `run` 开一条 trace（AsyncLocalStorage 管父子）；run 结束时把悬挂工具 span 标 ERROR；关闭 server 时 `shutdown()` flush（失败静默）。
- 批量发送：缺省 20 span 或 2s 一次；失败丢这一批，不重试、不告警（可观测性自身不该成为故障源）。
- **默认不上传正文**：prompt/回复/工具输入输出都不带；显式打开后截断 16k。

## Out of Scope（每条写清前置条件）

| 不做 | 为什么 | 条件 |
|---|---|---|
| 回退（换模型）的**原因** | 每次尝试已是独立子 span 且带模型；但「为什么跳过上一个模型（429/529/超时）」只在错误文本里，没有结构化分类 | 需要按原因统计时，给 attempt 加 `langfuse.observation.metadata.fallback_reason` |
| metrics / logs | Langfuse 的 OTLP 主面是 traces；本仓没有指标/日志采集需求 | 出现明确的指标看板需求 |
| gRPC / OTel Collector 内置 | Langfuse 只收 OTLP/HTTP；Collector 是部署方的事 | 有现成 Collector 时用 `OTEL_EXPORTER_OTLP_*` 指过去即可 |
| 内容默认采集 | trace 会离开本机，prompt/代码属于用户数据 | 用户显式 `DALUO_OTEL_CAPTURE_CONTENT=1` |
