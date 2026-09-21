/**
 * 整文件覆盖写的**原子落盘**（`spec/atomic-file.md`；G3-08）。
 *
 * 适用：配置/设置这类「一次性 JSON 快照、坏了会丢整份」的文件。
 * **不适用**：事件日志（append-only + torn-tail + 行校验和是另一套纪律），
 * 也不适用 agent 的普通 `write_file`（那是用户文件，语义由 edit/write spec 决定）。
 */
import { randomBytes } from 'node:crypto'
import { mkdir, open, readdir, rename, stat, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/** 同目录 tmp 文件的最大保留时间：超过即视为上次崩溃残留。 */
export const ATOMIC_TMP_MAX_AGE_MS = 60 * 60 * 1000

/** 生成同目录临时文件名：`<原文件名>.<8hex>.tmp`。 */
function tempPathOf(file: string): string {
  return `${file}.${randomBytes(4).toString('hex')}.tmp`
}

/** 判断是否是本模块生成的 tmp（只认 `.<8hex>.tmp` 后缀，绝不碰别的临时文件）。 */
function isAtomicTemp(name: string): boolean {
  return /\.[0-9a-f]{8}\.tmp$/.test(name)
}

/**
 * 清理上次崩溃留下的同目录 tmp（**按 mtime 超时**，不按“存在即删”）。
 *
 * 为什么不“存在即删”：另一个进程可能正在写它自己的 tmp——只看文件名会**误删活文件**。
 * 超过 1h 的才视为残留；清不掉也不让本次保存失败（下次启动/保存还会再试）。
 */
export async function cleanupAtomicTempFiles(
  dir: string,
  maxAgeMs = ATOMIC_TMP_MAX_AGE_MS,
): Promise<string[]> {
  const removed: string[] = []
  let entries: string[]
  try {
    entries = await readdir(dir)
  } catch {
    return removed
  }
  const now = Date.now()
  for (const name of entries) {
    if (!isAtomicTemp(name)) continue
    const path = join(dir, name)
    try {
      const info = await stat(path)
      if (now - info.mtimeMs < maxAgeMs) continue
      await unlink(path)
      removed.push(path)
    } catch {
      // 已被别人删/清不掉：不影响本次保存。
    }
  }
  return removed
}

/**
 * 原子写整文件：同目录 `wx` tmp → write → fsync → chmod 0600 → rename。
 *
 * - **同目录**：跨目录 rename 不保证原子（不同文件系统/挂载点会退化成 copy+unlink）。
 * - **`wx`**：tmp 名已随机；若撞到同名（几乎不可能，但不是零）则 fail loud，不覆盖。
 * - **0600**：这两个调用方（用户配置/设置）都可能含敏感值，创建即收紧；rename 后目标文件继承 tmp 权限。
 * - **目录 fsync**：尽力而为。个别平台（Windows/特殊 FS）可能不支持，不能因为这一点让保存整体失败；
 *   文件本体已 `fsync`，崩溃后至多“目录项未刷盘”，不会出现半截 JSON。
 */
export async function atomicWriteFile(file: string, content: string): Promise<void> {
  const dir = dirname(file)
  await mkdir(dir, { recursive: true })
  await cleanupAtomicTempFiles(dir)

  const temp = tempPathOf(file)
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

  try {
    const dirHandle = await open(dir, 'r')
    try {
      await dirHandle.sync()
    } finally {
      await dirHandle.close()
    }
  } catch {
    // 目录 fsync 平台差异：文件本体已 sync，不让保存失败。
  }
}
