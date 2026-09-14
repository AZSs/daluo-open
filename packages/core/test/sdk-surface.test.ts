import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { computeSurface } from '../../../scripts/api-surface.ts'

/**
 * 公开面策展的**结构与不丢失**门（spec/sdk-surface.md）。
 *
 * `api-surface.test.ts` 管「策展面变了没」；本文件管另外两条不许退让的性质：
 * ① **策展入口不许出现 `export *`**——一旦回退，收窄白做（这是最容易被顺手破坏的一条）；
 * ② **策展面 ⊆ 内部面**——策展过程中不许有任何符号「从包里消失」（降级到 internal 是有意的，
 *    凭空丢掉是无意的）。谁删错了，这条会红。
 */

const here = dirname(fileURLToPath(import.meta.url))
const coreSrc = resolve(here, '..', 'src')
const indexFile = join(coreSrc, 'index.ts')
const internalFile = join(coreSrc, 'internal.ts')

/** 去掉块注释与行注释（策展入口的说明里就写着 `export *` 这个词，不能算违规）。 */
function stripComments(source: string): string {
  // 先归一换行：CI 的 Windows runner 检出为 CRLF，而下面的「每条导出」断言用 `$` 锚定行尾——
  // `$` 不把 `\r` 当行尾（首版就在 CI 上红了，本机 LF 看不出来）
  const normalized = source.replaceAll('\r\n', '\n')
  return normalized.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

describe('策展入口结构（spec/sdk-surface.md）', () => {
  it('★ index.ts 不许出现 `export *`（回退即收窄白做）', () => {
    const code = stripComments(readFileSync(indexFile, 'utf8'))
    expect(code).not.toMatch(/export\s*\*/)
  })

  it('index.ts 的每条导出都是显式列举（有 from，且不是星号）', () => {
    const code = stripComments(readFileSync(indexFile, 'utf8'))
    const exportLines = code.split('\n').filter((l) => l.trim().startsWith('export '))
    expect(exportLines.length).toBeGreaterThan(0)
    for (const line of exportLines) {
      expect(line.trim(), line).toMatch(/^export (type )?\{[^}]+\} from '[^']+'$/)
    }
  })

  it('★ 策展面 ⊆ 内部面（收窄不许丢符号：降级可以，消失不行）', () => {
    const curated = computeSurface(indexFile).map((e) => e.name)
    const internalable = new Set(computeSurface(internalFile).map((e) => e.name))
    const lost = curated.filter((n) => !internalable.has(n))
    expect(lost, `这些符号既不在策展面也不在内部面（凭空消失）：${lost.join(', ')}`).toEqual([])
  }, 30_000) // 同 api-surface：起 TS compiler，全量并发下 5s 默认上限会抖

  it('策展面确实是**收窄**过的（不是把 368 个原样搬过来）', () => {
    const curated = computeSurface(indexFile).length
    const internalable = computeSurface(internalFile).length
    expect(curated).toBeLessThan(internalable)
    expect(curated).toBeGreaterThan(100) // 也不能窄到把嵌入方要用的砍掉
  }, 30_000) // 同族：起 TS compiler（两条用例各自调用 computeSurface ×2），并发下 5s 默认上限会抖
})
