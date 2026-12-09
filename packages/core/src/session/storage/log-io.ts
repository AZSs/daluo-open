/**
 * 事件日志的 JSONL 落盘/读取原语（**同一 IO 纪律的单一来源**）。
 *
 * 为什么存在：会话日志、记忆日志、工作区注册表是**三种独立的真相日志**（各自的 schema 与 fold 分离），
 * 但「首行版本头 + append-only + fsync + 写失败回滚不留半行 + torn tail 隔离（append 前补尾换行）」与
 * 「读侧：ENOENT → 空、超版本 fail loud、损坏行 throw、末行物理残行容忍丢弃」这两段纪律是同一套。
 * 此前记忆日志自带一份私有拷贝，其注释自述
 * 「memory 事件 schema 独立故 IO 独立」——**schema 独立是对的，IO 纪律不该各自一份**：
 * 错误文案 / fsync / 回滚任何一处漂移都是难查的静默 bug（同一模式的第三处出现时就该抽，本文件即此）。
 *
 * **2026-10-12 补**（`spec/jsonl-io-discipline.md`）：本文件此前**自己又写了一份版本头**
 * （`versionHeaderLine` 的第二份实现），且把「版本头 / 分隔换行 / 事件行」拆成最多三次 `write` ——
 * 与 `jsonl.ts` 的单次 write 形态漂移。现在版本头与 `openForAppend` 都来自 `jsonl.ts`，
 * 且本文件的写入口也是**一次 append = 一次 write**。本文件末的 `JSONL_LOGS` 是三种真相日志的
 * 纪律表态表，守卫在 `packages/core/test/session/storage/jsonl-logs.test.ts`。
 */
import { readFile } from 'node:fs/promises'

import {
  DALUO_FORMAT_VERSION,
  openForAppend,
  parseVersionHeader,
  repairTornTailRecorded,
  type TornTailInfo,
  versionHeaderLine,
  写完全,
} from './jsonl.ts'
import { requireRecord, stripBOM } from './jsonl-lines.ts'
import { truncateForRollback } from './rollback.ts'

/** append 一行 JSONL（空文件先写版本头；fsync 后返回；写失败回滚到写前大小，不留半行）。
 *
 * **一次 append = 一次 `write`**（`spec/jsonl-io-discipline.md` 决策 1）：版本头与 torn-tail 的分隔换行
 * 都并入同一个 payload —— 空文件首次 append 因此**没有**「只写了版本头就崩」的中间态
 * （崩溃要么留 0 字节、要么留「头 + 完整事件」，前者读作空日志、后者读作 1 条事件）。
 * 父目录缺失自愈由 `openForAppend` 管；`stat` 在 try 内 ⇒ open 成功后任何失败都会 close 并回滚。 */
export async function appendEventLine(file: string, line: string): Promise<void> {
  const handle = await openForAppend(file)
  let 写前 = -1 // <0 = 还没决定写盘（没写就不回滚）
  let 已写 = 0 // 本次**确认**落盘的字节（回滚判据：写前 + 已写 必须等于当前大小）
  let 写入中断 = false // 写调用自己抛 ⇒ 落了多少不可知（见 `写完全` 里的标记）
  let success = false
  try {
    const before = await handle.stat()
    let payload = ''
    if (before.size === 0) payload += versionHeaderLine()
    else {
      // torn tail 隔离（与 jsonl.ts appendLines 同纪律）：末字节非换行（上次崩溃留的残行）先补一个换行，
      // 否则新行与残行拼成一行——新事件被写坏（既非合法残行也非合法事件，且是静默的）。
      const lastByte = Buffer.alloc(1)
      await handle.read(lastByte, 0, 1, before.size - 1)
      if (lastByte[0] !== 0x0a) payload += '\n'
    }
    写前 = before.size // 到这里才置位：只有真会写盘，才记「写前 size」给 finally 回滚
    // **与 `jsonl.ts` 同一条落盘纪律**（2026-12-04 第三轮对抗）：这里此前也把 `write` 的返回值丢了，
    // 于是「写半行」被当成成功、回滚不触发。记忆/工作区/workflow 三类日志都走这个入口，
    // 三处真相一样会被静默写残。复用同一份 `写完全`，不再各写一份。
    try {
      await 写完全(handle, payload + line, (n) => {
        已写 = n
      })
    } catch (错误) {
      写入中断 = (错误 as Error & { 写入中断?: true }).写入中断 === true
      throw 错误
    }
    await handle.sync()
    success = true
  } finally {
    if (!success && 写前 >= 0) {
      // 只在「写前 + 本次已写」等于当前大小时才截：否则说明有别的写者在窗口里追加过，
      // 无条件截会把**别人成功写下的行**一起吃掉（不可恢复，比留残行糟）。
      // 写调用自己抛 ⇒ 落了多少不可知，退回无条件截断（那些字节只能当是我们自己的）；
      // 否则只在「写前 + 已写」等于当前大小时才截：对不上说明有别的写者在窗口里追加过。
      await truncateForRollback(file, 写前, handle, 写入中断 ? undefined : 写前 + 已写)
    }
    await handle.close()
  }
}

export interface LoadEventLinesOptions {
  /** 错误文案里的日志种类（如 `memory` / `workspace`）——损坏或超版本要指得出是哪份日志。 */
  label: string
  /**
   * 末行 torn tail（进程被强杀/断电写一半）→ 丢弃容忍，缺省 **true**——与 jsonl.ts loadEvents 同纪律
   * （此前一律 throw 会让整个日志弃档）。容忍范围**严格限定**：仅「最后一个有内容的行」且
   * **JSON 解析失败**（=物理写一半）且前面已有成功解析的事件（崩溃锚点）；
   * 中间行损坏、或末行 JSON 合法但 schema 非法（=逻辑脏数据）→ 仍 fail loud。
   */
  tolerateTornTail?: boolean
  /** 截断发生时的回调（供上层提示/记录——不静默吞）。 */
  onTruncated?: (info: TornTailInfo) => void
  /** 本次读快照实际覆盖的字节数（残行被截掉时 = 有效前缀，不是读前文件大小）。 */
  onSnapshot?: (bytes: number) => void
}

/** 读全部事件行（版本头剥离 + 宽容空行 + 超版本 fail loud；ENOENT → []；损坏行 → throw）。 */
export async function loadEventLines<T>(
  file: string,
  parse: (raw: Record<string, unknown>) => T,
  options: LoadEventLinesOptions,
): Promise<T[]> {
  let raw: string
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  // 剥首行 BOM（issue #26）：记忆/工作区日志与会话日志同一格式，同一类塌陷。
  const text = stripBOM(raw)
  const lines = text.split('\n')
  // 默认快照水位 = 本次实际读到的文件字节数；若末行是 torn tail，会改成有效前缀的字节数。
  const BOM字节 = Buffer.byteLength(raw, 'utf8') - Buffer.byteLength(text, 'utf8')
  let snapshotBytes = Buffer.byteLength(raw, 'utf8')
  let startIdx = 0
  const firstLine = lines[0]
  if (firstLine !== undefined) {
    const headerVersion = parseVersionHeader(firstLine)
    if (headerVersion !== undefined) {
      if (headerVersion > DALUO_FORMAT_VERSION) {
        throw new Error(
          `${options.label} log "${file}" has format version ${headerVersion}, but this build supports up to ${DALUO_FORMAT_VERSION} — 需升级以读取该文件`,
        )
      }
      startIdx = 1
    }
  }
  // 最后一个「有内容」的行索引（torn tail 只可能出现在这里；末尾空行不算）。
  let lastContentIdx = -1
  for (let i = lines.length - 1; i >= startIdx; i--) {
    const l = lines[i]
    if (l !== undefined && l.trim() !== '') {
      lastContentIdx = i
      break
    }
  }
  const tolerate = options.tolerateTornTail ?? true
  const events: T[] = []
  for (let i = startIdx; i < lines.length; i++) {
    const line = lines[i]
    if (line === undefined || line.trim() === '') continue
    let raw: Record<string, unknown>
    try {
      // 非对象行（`null` / `[]` / `123`）是逻辑脏数据、不是崩溃残行（issue #21：此前塌成 TypeError）。
      raw = requireRecord(JSON.parse(line), `corrupt ${options.label} log at ${file}:${i + 1}`)
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error
      // 仅**末行**且**前面已有成功解析的事件**（崩溃锚点）才容忍——
      // 崩溃残行必然追加在完整日志之后；整个文件都不是 JSON（如 `not-json`）是真损坏，必须暴露。
      if (tolerate && i === lastContentIdx && events.length > 0) {
        // 快照只到残行前一行的换行为止：repairTornTail 也会把文件截到这个位置。
        snapshotBytes = BOM字节 + (i === 0 ? 0 : Buffer.byteLength(lines.slice(0, i).join('\n') + '\n', 'utf8'))
        options.onTruncated?.({
          file,
          line: i + 1,
          reason: error instanceof Error ? error.message : String(error),
        })
        break // 截断至此（其后不可能有完整事件）
      }
      throw new Error(`corrupt ${options.label} log at ${file}:${i + 1}: ${error instanceof Error ? error.message : String(error)}`)
    }
    try {
      events.push(parse(raw))
    } catch (error) {
      // JSON 合法但 schema 非法 = 逻辑脏数据（非崩溃残行）——末行也不容忍，必须暴露。
      throw new Error(`corrupt ${options.label} log at ${file}:${i + 1}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  options.onSnapshot?.(snapshotBytes)
  return events
}

/**
 * 读 JSONL 并**立即物理截掉**末行残行（torn tail），返回可解析事件。
 *
 * **为什么必须修**（② 对抗审查 B1）：只靠 `loadEventLines` 的「容忍丢弃」会留下物理残行；下一次
 * `appendEventLine` 按纪律补一个换行，残行就变成**中间坏行**——此后每次读都 throw，整份日志永久
 * 打不开（注册表/工作区都中）。会话日志在 `EventLog.restore` 里已经这么修（并留 `.repairs` 账），
 * 这里把同一套给 `loadEventLines` 的调用方：**容忍是读的事，修复是读后立刻的事**。
 *
 * 修复失败**不静默吞**（`repairTornTailRecorded` 的写账失败走旁路降级；截断本身失败会抛）——
 * 抛出去比「下次写坏整份日志」好。
 */
export async function loadEventLinesRepairing<T>(
  file: string,
  parse: (raw: Record<string, unknown>) => T,
  options: LoadEventLinesOptions,
): Promise<T[]> {
  let 残行: TornTailInfo | undefined
  const events = await loadEventLines(file, parse, {
    ...options,
    onTruncated: (info) => {
      残行 = info
      options.onTruncated?.(info)
    },
  })
  if (残行 !== undefined) await repairTornTailRecorded(file, 残行)
  return events
}

/**
 * 真相日志种类注册表（`spec/jsonl-io-discipline.md` 决策 4）。
 *
 * 本仓的 JSONL 真相日志**只有**下表这几种（`.repairs` 旁路账本有意不叫 `*.jsonl`，见 `jsonl.ts` 的
 * `repairLedgerPathOf`；派生索引不是真相，见 `spec/no-second-truth.md`）。每条把「落盘形态 / 失败路径」
 * 的七个纪律点**逐条表态**：遵守给 `true`，不做给「`无：` + 理由」。
 * `packages/core/test/session/storage/jsonl-logs.test.ts` 是它的守卫（双向穷尽 + 逐条表态 + 防塌陷自证）。
 */
export interface JsonlLogDiscipline {
  /** 版本头与首个事件在**同一次** write 里。 */
  headerInSameWrite: true | string
  /** 一次 append 只有**一次** write。 */
  singleWritePerAppend: true | string
  /** torn-tail 的分隔换行并入同一次 write。 */
  tailSeparatorInSameWrite: true | string
  /** 写失败回滚到写前 size。 */
  rollbackOnFailure: true | string
  /** `open` 成功之后任何失败都必须 `close`。 */
  closeOnAnyFailure: true | string
  /** 文件身份校验（有 / 无 + 理由）。 */
  identityCheck: true | string
  /** 单事件体积上限（有 / 无 + 理由）。 */
  sizeLimit: true | string
}

export interface JsonlLog {
  readonly kind: 'session' | 'memory' | 'workspace' | 'workflow' | 'workflow'
  /** 入口模块（仓根相对路径）。 */
  readonly file: string
  /** 该日志的路径来源（`project-paths.ts` 里的导出名）。 */
  readonly pathSources: readonly string[]
  readonly writeEntries: readonly string[]
  readonly readEntries: readonly string[]
  readonly disciplines: JsonlLogDiscipline
}

export const JSONL_LOGS: readonly JsonlLog[] = [
  {
    kind: 'session',
    file: 'packages/core/src/session/storage/jsonl.ts',
    pathSources: ['sessionsDirOf', 'makeNewSessionLogFile'],
    writeEntries: ['appendEvent', 'appendEvents'],
    // `loadRawRecords`（2026-10-15）：与 `loadEventsDetailed` **同一套校验**的读入口，交出 `$sha256` 已剔除的
    // **原始记录**——给**复制语义**用（`forkSession` 复制前缀时保真本版契约不认识的字段）。登记进本表是
    // 穷尽守卫逼出来的（`jsonl-logs.test.ts` 的 P「漏一条即红」）：它是会话日志的读入口，就得在这表态。
    readEntries: ['loadEvents', 'loadEventsDetailed', 'loadRawRecords'],
    disciplines: {
      headerInSameWrite: true,
      singleWritePerAppend: true,
      tailSeparatorInSameWrite: true,
      rollbackOnFailure: true,
      closeOnAnyFailure: true,
      identityCheck: true,
      sizeLimit: true,
    },
  },
  {
    kind: 'memory',
    file: 'packages/core/src/session/storage/log-io.ts',
    pathSources: ['projectMemoryFile', 'globalMemoryFile'],
    writeEntries: ['appendEventLine'],
    readEntries: ['loadEventLines', 'loadEventLinesRepairing'],
    disciplines: {
      headerInSameWrite: true,
      singleWritePerAppend: true,
      tailSeparatorInSameWrite: true,
      rollbackOnFailure: true,
      closeOnAnyFailure: true,
      identityCheck: '无：记忆日志的写者是一次性命令进程，没有长驻内存态可与磁盘比对（对比 EventLog 的 FileIdentity 契约）',
      sizeLimit: '无：记忆事件由 MemoryEvent 的 zod schema 天然有界，不需要 G3-34 那套控制型体积上限',
    },
  },
  {
    kind: 'workspace',
    file: 'packages/core/src/session/storage/log-io.ts',
    pathSources: ['globalWorkspaceRegistryFile'],
    writeEntries: ['appendEventLine'],
    readEntries: ['loadEventLines', 'loadEventLinesRepairing'],
    disciplines: {
      headerInSameWrite: true,
      singleWritePerAppend: true,
      tailSeparatorInSameWrite: true,
      rollbackOnFailure: true,
      closeOnAnyFailure: true,
      identityCheck: '无：工作区注册表的写者同记忆日志（一次性命令进程，无长驻内存态可比对）',
      sizeLimit: '无：注册表事件由 WorkspaceEvent 的 zod schema 天然有界',
    },
  },
  {
    kind: 'workflow',
    // 读写入口都在本文件（`appendEventLine` / `loadEventLines`，与 memory / workspace 同一条）；
    // 领域词汇表（`WorkflowDefEvent`）与 fold（`foldWorkflowDefinitions`）在 `agent/workflow/registry.ts`。
    file: 'packages/core/src/session/storage/log-io.ts',
    pathSources: ['projectWorkflowsFile'],
    writeEntries: ['appendEventLine'],
    readEntries: ['loadEventLines', 'loadEventLinesRepairing'],
    disciplines: {
      headerInSameWrite: true,
      singleWritePerAppend: true,
      tailSeparatorInSameWrite: true,
      rollbackOnFailure: true,
      closeOnAnyFailure: true,
      identityCheck: '无：流程注册表的写者同记忆日志（workflow 工具调用内读-判-写，无常驻内存态可比对）',
      sizeLimit: '无：流程定义由 WorkflowDefinitionSchema 的 zod schema 天然有界（node 数另有 WORKFLOW_MAX_NODES 上限）',
    },
  },
]
