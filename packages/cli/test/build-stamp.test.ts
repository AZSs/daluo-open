import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { buildStampWarning, 仓库根Of } from '../src/build-stamp.ts'

/**
 * **构建戳自检**（2026-11-25）：`BUILD-STAMP` 此前只有 `verify-install` 消费，运行时没人看。
 * 当天真事故：dist 是 11-20 的旧提交建的，源码已改插件行 schema ⇒ `daluo tools` exit 1，
 * 第一反应是「产品坏了」。
 *
 * 判据钉的是「**什么时候才出声**」：判不了（没有戳 / 没有 .git / HEAD 取不到）一律静默——
 * 全局安装每次启动都抱怨一句「查不到 HEAD」是噪音，不是保护。
 */
const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

/** 真建一棵「仓 + dist」的树（`.git` 用空目录就够——判据只问它在不在）。 */
async function 建树(o: { stamp?: string | null; head?: string; git?: boolean }): Promise<{ entry: string; headOf: (r: string) => string | undefined }> {
  const root = await mkdtemp(join(tmpdir(), 'daluo-stamp-'))
  dirs.push(root)
  const dist = join(root, 'packages', 'cli', 'dist')
  await mkdir(dist, { recursive: true })
  if (o.git !== false) await mkdir(join(root, '.git'), { recursive: true })
  if (o.stamp !== null) await writeFile(join(dist, 'BUILD-STAMP'), o.stamp ?? `${o.head ?? 'aaaa1111'}\n`, 'utf8')
  return { entry: join(dist, 'run.js'), headOf: () => o.head ?? 'aaaa1111' }
}

describe('buildStampWarning（只在能判且真不一致时出声）', () => {
  it('★ 一致 ⇒ 静默（正常开发流不打扰）', async () => {
    const { entry, headOf } = await 建树({ head: 'aaaa1111' })
    expect(buildStampWarning({ entry, headOf })).toBeUndefined()
  })

  it('★ 不一致 ⇒ 一句话说清两边值 + 怎么修', async () => {
    const { entry, headOf } = await 建树({ stamp: 'aaaa1111\n', head: 'bbbb2222' })
    const w = buildStampWarning({ entry, headOf })
    expect(w).toContain('旧提交')
    expect(w).toContain('aaaa1111')
    expect(w).toContain('bbbb2222')
    expect(w).toContain('npm run build')
  })

  it('★ 没有 BUILD-STAMP（源码直跑）⇒ 静默', async () => {
    const { entry, headOf } = await 建树({ stamp: null, head: 'bbbb2222' })
    expect(buildStampWarning({ entry, headOf })).toBeUndefined()
  })

  it('★ 没有 .git（全局安装）⇒ 静默（不是「查不到 HEAD 就报警」）', async () => {
    const { entry, headOf } = await 建树({ stamp: 'aaaa1111\n', head: 'bbbb2222', git: false })
    expect(buildStampWarning({ entry, headOf })).toBeUndefined()
  })

  it('★ 戳是空文件 ⇒ 静默（不是有效构建产物）', async () => {
    const { entry, headOf } = await 建树({ stamp: '\n', head: 'bbbb2222' })
    expect(buildStampWarning({ entry, headOf })).toBeUndefined()
  })
})

describe('仓库根Of（从 dist 向上找 .git）', () => {
  it('★ 找得到 / 找不到都给确定答案（不抛）', () => {
    const 存在 = (p: string) => p === '/repo/.git'
    expect(仓库根Of('/repo/packages/cli/dist', (p) => 存在(p))).toBe('/repo')
    expect(仓库根Of('/tmp/x', () => false)).toBeUndefined()
  })
})
