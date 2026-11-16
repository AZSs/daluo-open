/**
 * JSONL **行级基础**（格式版本 / 校验和 / 行形状守卫）——spec/jsonl-store.md。
 *
 * 为什么单独一层：真相日志的读入口有两个（`jsonl.ts` 的会话日志、`log-io.ts` 的记忆/工作区日志），
 * 它们各自切行、各自 `JSON.parse`，于是**同一类缺陷要在两处各修一遍**（issue #16 / #21 / #26 就是
 * 三处都中招）。这里放的是「一行 JSONL 意味着什么」的全部判断：版本头怎么认、校验和怎么验、
 * 非对象行怎么拒。读路径与解析顺序仍各自留在原文件，本层不碰文件、不碰状态。
 */
import { createHash } from 'node:crypto'

/** 当前 JSONL 文件格式版本。**三种真相日志共用这一份**——别在别处再写一份。 */
export const DALUO_FORMAT_VERSION = 1

/** 截断通知（spec/agent-complete.md G3）：末行物理写一半被容忍时的信号——不静默吞。 */
export interface TornTailInfo {
  file: string
  /** 1-based 行号（含版本头行）。 */
  line: number
  reason: string
}

/** 被跳过的未知事件（P0-6）：它是**更新版本**写的、且声明了「可以安全跳过」。 */
export interface IgnoredEventInfo {
  file: string
  /** 1-based 行号（含版本头行）。 */
  line: number
  /** 那条事件的 type（非字符串时给占位说明）。 */
  type: string
  /** 那条事件的 seq（拿得到就给——seq 空档要靠它保持连续，见 EventLog.lastSeq）。 */
  seq?: number
}

/**
 * 剥掉文件首行的 UTF-8 BOM（`EF BB BF` → U+FEFF）。
 *
 * 为什么要有（issue #26）：Windows 编辑器 / PowerShell 的 `>` 重定向会在文件开头写 BOM，
 * 而 `JSON.parse` 把它当非法字符（`Unexpected token '\uFEFF'`）⇒ 一份**健康**的日志被判成损坏。
 * fail loud 的方向是对的，但那份报告把责任指错了地方（使用者会去"修"一份没坏的日志）。
 * 只剥**文件首行**的首个 BOM：BOM 只可能出现在文件开头，中间的 U+FEFF 可能是载荷正文，不能碰。
 */
export function stripBOM(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

/**
 * **真相日志损坏**——具名类，供上层**按类**分类，而不是解析文案（issue #28）。
 *
 * 为什么加类：服务端此前把「会话日志坏了」与「服务端 bug」一起映射成 `500 internal`，产品要分支只能
 * 去读 `error` 那句中文（正是 `spec/web-errors.md` R3 要消除的事）；文案是给人读的、会改，类名是给
 * 机器认的。前缀仍由调用方给（`corrupt session log` / `corrupt memory log`）——本类只承担「这是哪一类
 * 故障」，不承担「坏的是哪份日志」。
 */
export class CorruptLogError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CorruptLogError'
  }
}

/**
 * 把一行 `JSON.parse` 的结果断言成「对象」。
 *
 * 为什么要有（issue #21）：`JSON.parse` 对 `null` / `123` / `"x"` / `[]` / `true` 全都**成功**，
 * 而下游一律按对象取字段 ⇒ 要么塌成 `TypeError: Cannot read properties of null`（使用者读到的是一句
 * JS 内部错误，不是「哪份日志第几行坏了」），要么被数组的下标语义糊过去。
 * 这是**逻辑脏数据**、不是崩溃残行 ⇒ 必须 fail loud，且与其它损坏行同一套具名文案。
 *
 * `前缀` 由调用方给（`corrupt session log at <file>:<line>` / `corrupt memory log at <file>:<line>`）——
 * 日志种类是调用方的知识，本函数不猜。
 */
export function requireRecord(value: unknown, 前缀: string): Record<string, unknown> {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
  const 形状 = value === null ? 'null' : Array.isArray(value) ? '数组' : typeof value
  throw new CorruptLogError(`${前缀}: 该行是合法 JSON 但不是对象（${形状}）——日志行只能是事件对象或版本头`)
}

/**
 * 未知事件类型（很可能来自**更新的 harness**）——**具名错误**，与「文件损坏」区分开（P0-6）。
 *
 * 为什么要单独一个类：此前未知类型会落到 `SessionEvent.parse` 失败 → 被包成 `corrupt session log`。
 * 那是最误导的诊断——**文件没坏，是比代码新**；使用者会去"修"一份健康的日志。
 * 对齐 dsh `SessionFormatUnsupportedError`（`session-persistence/src/storage-contract.ts:66-78`）。
 */
export class SessionFormatUnsupportedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SessionFormatUnsupportedError'
  }
}

/**
 * 试解析首行为版本头；非版本头返回 undefined。
 *
 * **判据必须看形状，不能只看某个字段在不在**（issue #16）：这里曾经只查
 * `typeof $daluoFormat === 'number'`，于是一条**合法事件**只要恰好带 `$daluoFormat` 字段
 * （工具载荷、导入的外部会话都可能带）就会被当版本头**吞掉**；而它后面的 seq 从 2 起又恰好被
 * 「首条 seq 不校验」放行 ⇒ **静默少一整轮**，谁都不知道。
 *
 * 现在的判据：**有整数 `$daluoFormat`（≥1），且没有 `type`**。为什么不要求「只有这一个键」——
 * 将来的版本头可能加字段，那不该让旧 build 把新头当事件拒掉；而 `type` 是事件的必有标记
 * （schema 必填），两个判据不重叠。非整数（`1.5` / `-1`）也不是任何 build 写得出的头。
 */
export function parseVersionHeader(line: string): number | undefined {
  try {
    const raw = JSON.parse(line) as unknown
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
    const 头 = raw as { $daluoFormat?: unknown; type?: unknown }
    if (头.type !== undefined) return undefined // 有 type 就是事件：版本头不带它
    const 版本 = 头.$daluoFormat
    if (typeof 版本 === 'number' && Number.isInteger(版本) && 版本 >= 1) return 版本
  } catch {
    // 非 JSON，不是版本头
  }
  return undefined
}

/**
 * 事件行校验和（sha256 前 16 位十六进制）。
 *
 * **为什么不用 CRC32**：CRC 只防随机位翻转，防不了「合法 JSON 的有意/工具性改写」（重新排版、
 * 字段顺序调整、语义替换后仍可能碰撞）；sha256-64 足以把这类改动判成不同。
 * 取前 16 位十六进制（64 bit）是为了控制日志体积：每事件固定 +27 字节，碰撞概率对本仓
 * 的「读侧防篡改/防工具静默改写」足够；它不是密码学签名，不防有能力的攻击者重算。
 */
export function checksumOf(event: unknown): string {
  return createHash('sha256').update(JSON.stringify(event), 'utf8').digest('hex').slice(0, 16)
}

/** 校验已解析的原始事件行（老日志无 `$sha256` → 通过；有则必须匹配）。 */
export function verifyEventChecksum(raw: Record<string, unknown>, file: string, line: number): void {
  const checksum = raw['$sha256']
  if (checksum === undefined) return
  if (typeof checksum !== 'string') {
    throw new CorruptLogError(`corrupt session log at ${file}:${line}: $sha256 不是字符串`)
  }
  const { $sha256: _ignored, ...event } = raw
  const expected = checksumOf(event)
  if (checksum !== expected) {
    throw new CorruptLogError(
      `corrupt session log at ${file}:${line}: 事件校验和不匹配（记录 ${checksum}，实际 ${expected}）——` +
        `该行 JSON 合法但内容与写入时不一致`,
    )
  }
}
