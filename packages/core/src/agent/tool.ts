/**
 * Tool 接口（spec/tools.md 决策 1）。在 core——内核定义抽象，tool-dispatch step 调用/注册，不反向依赖实现。
 * 工具错误是结果不是崩溃：run 失败返回 {kind:'error'} 而非 throw（回 LLM 决策）。
 */

export interface Tool {
  name: string
  description: string
  /** 参数 JSON schema（OpenAI tools 格式 parameters 部分，喂 LLM 用）。 */
  parameters: Record<string, unknown>
  run(input: Record<string, unknown>): Promise<ToolOutcome>
}

/** 工具执行结果（区别于 schema.ts 的 ToolResult——那是 tool/result 事件类型）。 */
export type ToolOutcome =
  | { kind: 'success'; output: unknown }
  | { kind: 'error'; message: string }
