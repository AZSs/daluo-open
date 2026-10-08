/**
 * 会话日志**引用**（spec/embedding-sdk.md，`G9-14`）：一个字符串，要么是**文件路径**，
 * 要么是**内存标签**。造标签 / 认标签的**唯一一处**。
 *
 * 为什么值得把它变成一个概念：`RunInput.logFile` 是必填的 `string`，而此前「日志去哪」只有一条路——
 * 真的去读盘（`EventLog.restore`）+ 真的在盘上落一把写者锁（`claimWriterLock`）。想「不落盘跑一轮」
 * （测试、嵌入式、试跑）只能拿 `mkdtemp` 造临时目录绕，而且绕不干净（日志与锁都真的落了盘）。
 *
 * **零位移**：`logFile` 仍是 `string`，内存会话只是「那个字符串是标签」——`RunInput` / `RunOutput` /
 * `AgentRunner` 一个字都不用改（全仓 `runner.ts:<行号>` 的引用一处不动）。
 *
 * 前缀是**保留命名空间**：以它开头的字符串都不是路径（既不会去读它，也不会往它写）。
 */
export const MEMORY_LOG_PREFIX = 'memory:'

/** 造一个内存会话标签（`memory:<id>`）。`id` 通常就是会话 id（`createAgentSession` 的缺省用法）。 */
export function memoryLogRef(id: string): string {
  return `${MEMORY_LOG_PREFIX}${id}`
}

/**
 * 这个引用是不是内存标签。**只有前缀不够**：`'memory'` / `'memory-s1.jsonl'` 是普通文件名——
 * 认错了会让**真会话静默不落盘**（数据只活在内存里，进程一退就没了），故要求前缀之后还有 id。
 */
export function isMemoryLogRef(file: string): boolean {
  return file.startsWith(MEMORY_LOG_PREFIX) && file.length > MEMORY_LOG_PREFIX.length
}
