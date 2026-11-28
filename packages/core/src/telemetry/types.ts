/**
 * 遥测接口（`D-26`，`spec/observability.md`）——**核心只定义形状，不引 OTel 依赖**。
 *
 * 为什么放在 core 而不是直接依赖 `@opentelemetry/*`：
 * ① 桌面端的 `host.mjs` 由 esbuild 打成单文件，OTel SDK 的 Node 依赖与动态 require 会显著放大
 *    包体与构建面；② 本仓的传输层（LLM/SSE/HTTP）本来就是自研的，OTLP/HTTP JSON 是一份**有界协议**，
 *    自己实现能把它压到 ~400 行并可判据化；③ 内核不绑定某个可观测后端。
 *
 * 语义边界：
 * - **一次 run = 一条 trace**；根 span 名 `daluo run`；
 * - LLM 请求 = `generation` span（含耗时/TTFT/usage/finishReason/错误）；
 * - 工具调用 = `tool` span（`tool/intent` → `tool/result`）；
 * - **默认不采集正文**（prompt/回复/工具输入输出）；显式打开 `DALUO_OTEL_CAPTURE_CONTENT=1` 才带，
 *   且截断。原因是 trace 会离开本机——代码与提示词属于用户数据，默认不上云。
 * - **失败不影响 run**：导出失败/队列满一律吞掉（遥测是旁路，不是真相）。
 */

/** 可写给 OTLP 的属性值（undefined = 不写）。 */
export type 遥测值 = string | number | boolean

/** 一个 span（`end` 之后不可再写；实现应幂等）。 */
export interface 遥测Span {
  setAttribute(key: string, value: 遥测值 | undefined): void
  setAttributes(values: Readonly<Record<string, 遥测值 | undefined>>): void
  /** 仅当显式开启内容采集时生效（否则 no-op）。 */
  setInput(text: string): void
  setOutput(text: string): void
  /** 首次收到模型增量时调（generation 的 TTFT）。 */
  markFirstToken(): void
  /** 传输层发生一次重试（generation 收尾落 `langfuse.observation.metadata.retries`）。 */
  markRetry(): void
  /**
   * 为**第 N 次尝试**开一个子 span（1=首次；重试=2..）。返回的子 span 在尝试结束/失败时 `end`，
   * 重试的起止于是能在 Langfuse 里单独看到（generation 仍只记次数）。
   */
  startAttempt(attemptNo: number): 遥测Span
  end(info?: {
    readonly status?: 'ok' | 'error'
    readonly message?: string
    readonly attributes?: Readonly<Record<string, 遥测值 | undefined>>
  }): void
}

/** `LlmClient` 只需要这一半（不把整个遥测塞进传输层）。 */
export interface GenerationTelemetry {
  /**
   * 是否采集正文（`telemetry.json` 的 `captureContent` / `DALUO_OTEL_CAPTURE_CONTENT`）。
   * 传输层据此决定**要不要序列化 messages/回复**——关闭时连 JSON.stringify 都不做（零开销）。
   */
  readonly capturesContent?: boolean
  startGeneration(info: { readonly model: string; readonly provider?: string }): 遥测Span
}

export interface RunTraceInfo {
  readonly sessionId: string
  readonly logFile?: string
  readonly model?: string
  /** trace 名（缺省 `daluo run`）。 */
  readonly name?: string
}

export interface ToolSpanInfo {
  readonly toolCallId: string
  readonly toolName: string
}

export interface 遥测 extends GenerationTelemetry {
  /** 一次 run = 一条 trace；`fn` 内的 generation/tool span 自动挂在这条 trace 下。 */
  run<T>(info: RunTraceInfo, fn: () => Promise<T>): Promise<T>
  startTool(info: ToolSpanInfo): 遥测Span
  endTool(toolCallId: string, info?: { readonly status?: 'ok' | 'error'; readonly message?: string }): void
  /** 立刻把队列发出去（判据/关闭路径用）；失败不抛。 */
  flush(): Promise<void>
  /** 停定时器 + 最后一次 flush（幂等）。 */
  shutdown(): Promise<void>
}
