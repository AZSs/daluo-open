/**
 * 插件自己的 JSON 文件读写（配置、会话映射共用）。
 *
 * **为什么单独一个文件**：`config.ts` 与 `state.ts` 都要「原子写 + 0600 + 坏文件不覆盖」，
 * 抄两遍必然漂（本仓的既有教训：手抄字段表/门早晚分叉）。这里只做两件事：
 * 读成 `Record<string, unknown>`（读不懂就给 null + 原因，不抛给调用方）与整文件原子写。
 *
 * 语义出处（不能 import，理由见 `config.ts` 头注）：`packages/core/src/session/storage/atomic-file.ts`
 * 的「同目录 `wx` tmp → write → fsync → rename；tmp 创建即 0600」。
 */
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, open, rename, unlink } from 'node:fs/promises'
import { dirname } from 'node:path'

/** 读 JSON 对象：文件不存在 ⇒ `found:false`；读不懂 ⇒ `error` + `value:null`（调用方回退，不覆盖）。 */
export interface ReadJsonResult {
  value: Record<string, unknown> | null
  found: boolean
  error?: string
}

export function readJsonObject(file: string): ReadJsonResult {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { value: null, found: false }
    return { value: null, found: true, error: `读不到（${(error as NodeJS.ErrnoException).code ?? String(error)}）` }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { value: null, found: true, error: '不是合法 JSON' }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { value: null, found: true, error: '不是 JSON 对象' }
  }
  return { value: parsed as Record<string, unknown>, found: true }
}

/**
 * 整文件原子写（同目录 `wx` tmp → write → fsync → rename，tmp 创建即 0600）。
 * 崩溃语义：rename 前崩 ⇒ 目标还是旧内容；rename 后崩 ⇒ 新内容已完整落盘。
 */
export async function writeJsonAtomically(file: string, value: unknown): Promise<void> {
  const content = `${JSON.stringify(value, null, 2)}\n`
  const dir = dirname(file)
  await mkdir(dir, { recursive: true })
  const temp = `${file}.${randomBytes(4).toString('hex')}.tmp`
  const handle = await open(temp, 'wx', 0o600)
  try {
    await handle.writeFile(content, 'utf8')
    await handle.sync()
  } finally {
    await handle.close()
  }
  try {
    await rename(temp, file)
  } catch (error) {
    try {
      await unlink(temp)
    } catch {
      // 清理失败不吞原始 rename 错误。
    }
    throw error
  }
}
