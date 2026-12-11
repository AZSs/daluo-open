/**
 * 非交互 stdout 的卫生守卫（`G9-06`，`spec/cli-stdout-guard.md`）。
 *
 * 为什么要有它：`G9-02` 之后 stdout 的「只有 JSON」是**约定**而不是**性质** —— 它取决于
 * 「这个进程里没有别的代码往 stdout 写字」，而那不受 `run.ts` 控制（依赖库 / 插件 / 将来某次
 * 改动里新加的 `console.log`）。一行非 JSON 会让下游「逐行 `JSON.parse`」当场报废，而错的位置
 * 离元凶（某个依赖库）隔着整个进程。实测：本仓自家写入点只有两处且都是 JSON、`core`/`server` 里
 * `console.log` 0 命中 ⇒ 脏行**只可能来自外部**，所以在出口上加这道兜底。
 *
 * 做什么：把 stdout 的 `write` 包一层，**按行**判定 —— 是 JSON **对象**就原样透传，其余改道
 * stderr 并在行首打 `[stdout-guard]`。**不丢**任何一行，只改它的去向（人仍看得到）。
 *
 * 三条不许漂的口径：
 * ① 只包 stdout，**不碰 stderr**（stderr 是人读面，随便写）；
 * ② 透传是**逐字**的（不 trim、不重排）⇒ `spec/cli-structured-output.md` §3 的「流 ≡ 日志」不受影响；
 * ③ **不是安全边界**：守卫与它要拦的代码**同进程**，后者能绕过它。它解的是「无意的噪声」，
 *    「防依赖库的 `console.log`」这七个字就是它的全部射程。
 */

/** 被改道的那一行在 stderr 上的前缀标记（与上游 `streamJsonStdoutGuard` 逐字相同）。 */
export const STDOUT_GUARD_MARK = '[stdout-guard]'

/**
 * 一行是不是「合法的 NDJSON 行」—— 即能 `JSON.parse` 成**对象**。
 *
 * ⚠️ 比上游严一格：出处只要求「能 `JSON.parse`」，那样裸 `42` / `"hi"` / `[1,2]` 也算合法。
 * 本仓的两条合法行（事件对象 / `result` 对象）**只可能是对象**，所以这里收成「**对象且非数组**」——
 * `null` 与数组的 `typeof` 都是 `'object'`，两个都要显式排掉（只写 `typeof === 'object' && !== null`
 * 会把数组一起放行，判据当场抓过）。对本仓只会更安全。
 */
export function isJsonObjectLine(line: string): boolean {
  const trimmed = line.trim()
  if (trimmed === '') return false
  try {
    const value: unknown = JSON.parse(trimmed)
    return typeof value === 'object' && value !== null && !Array.isArray(value)
  } catch {
    return false
  }
}

/** 守卫只依赖 `write` 这一个方法：真 `process.stdout` / `stderr` 与测试替身都满足它。 */
export interface GuardSink {
  // `this` 声明成 `any`：守卫必须**原样**调用传进来的那个函数（真 stdout 的 `write` 依赖 `this`）。
  write(this: any, chunk: string, encoding?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void): boolean
}

function 写回调(encoding: unknown, callback: unknown): ((error?: Error | null) => void) | undefined {
  return typeof encoding === 'function'
    ? encoding as (error?: Error | null) => void
    : typeof callback === 'function'
      ? callback as (error?: Error | null) => void
      : undefined
}

export interface StdoutGuard {
  /** 把还没成行的尾巴按一行处理（幂等）。 */
  flush(): void
  /** `flush()` + 把 `write` 还原成安装时那个函数（幂等）。 */
  uninstall(): void
}

/**
 * 装上守卫，返回 `{ flush, uninstall }`。
 *
 * 调用方负责在**结构化档**才装、并在收尾时 `uninstall()`（`run.ts` 的 `finally`）。
 * `text` 档不许装 —— 那一档的人读输出必须原样留在 stdout。
 */
/** 把 stdout 的**所有**写操作改道 stderr（用于“整段 JSON 文档”类命令：离开前只允许调用方最后写一次）。 */
export function installStdoutQuarantine(streams: { stdout: GuardSink; stderr: GuardSink }): StdoutGuard {
  const original = streams.stdout.write
  let live = true
  streams.stdout.write = function (this: any, chunk: string, encoding?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void): boolean {
    const cb = 写回调(encoding, callback)
    streams.stderr.write(`${STDOUT_GUARD_MARK} ${String(chunk)}`)
    // 我们同步消化了这次 write；callback 必须异步兑现，否则用 `write(..., cb)` 的 SDK 会挂住。
    if (cb) process.nextTick(() => cb())
    return true
  }
  return {
    flush(): void {},
    uninstall(): void {
      if (!live) return
      streams.stdout.write = original
      live = false
    },
  }
}

/** 逐行守卫：合法 JSON 对象行透传，其余改道 stderr。 */
export function installStdoutGuard(streams: { stdout: GuardSink; stderr: GuardSink }): StdoutGuard {
  const original = streams.stdout.write
  let pending = ''
  let live = true

  const routeLine = (line: string): void => {
    if (isJsonObjectLine(line)) original.call(streams.stdout, line + '\n')
    else streams.stderr.write(`${STDOUT_GUARD_MARK} ${line}\n`)
  }

  streams.stdout.write = function (this: typeof streams.stdout, chunk: string, encoding?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void): boolean {
    const cb = 写回调(encoding, callback)
    // 按 `\n` 切分：最后一段可能不是完整行（外部代码一次只写半行）⇒ 留到下次或 `flush`。
    // 这也顺带保证「分片写入的合法 JSON 行」不会被误判成噪声。
    const parts = (pending + String(chunk)).split('\n')
    pending = parts.pop() ?? ''
    for (const line of parts) routeLine(line)
    if (cb) process.nextTick(() => cb())
    return true // 守卫同步消化完（不排队、不产生背压）⇒ 恒「可继续写」
  }

  const flush = (): void => {
    if (!live || pending === '') return
    const tail = pending
    pending = ''
    routeLine(tail)
  }

  return {
    flush,
    uninstall(): void {
      if (!live) return
      flush() // 先把自己的尾巴交代掉，再撒手（不静默吞半行）
      streams.stdout.write = original
      live = false
    },
  }
}
