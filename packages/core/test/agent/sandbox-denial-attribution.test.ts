import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { bashTool } from '../../src/agent/tools/index.ts'
import { sandboxAvailability, 看着像沙箱拒绝 } from '../../src/agent/tools/sandbox.ts'

/**
 * 沙箱拒绝的**归因与自愈指路**（`G2-48`，spec/sandbox.md 演进节）。
 *
 * 缺口：沙箱拒绝在模型眼里就是一句裸的 `Operation not permitted` —— **没有归因**，于是它反复重试同一条命令
 * （或以为「这台机器坏了」）。判据分两层：①纯函数识别「看着像被拒」（含反例）；②**真跑**：在真沙箱里写工作区
 * 外的路径 ⇒ 输出里必须带「谁挡的 + 白名单是什么 + 怎么走出去」；没有沙箱时的同类报错**不许**贴这行归因。
 */

const dirs: string[] = []
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'daluo-sbxdeny-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  dirs.length = 0
})

const 有沙箱 = (): boolean => sandboxAvailability().backend !== 'none'

describe('看着像沙箱拒绝（纯函数）', () => {
  it('只认明确形状：EPERM 家族 / seatbelt 痕迹 / bwrap 痕迹；普通业务报错不算', () => {
    expect(看着像沙箱拒绝('touch: /Users/x: Operation not permitted')).toBe(true)
    expect(看着像沙箱拒绝('EPERM: operation not permitted, open')).toBe(true)
    expect(看着像沙箱拒绝('sandbox-exec: deny file-write* subpath')).toBe(true)
    expect(看着像沙箱拒绝('bwrap: Permission denied (workspace)')).toBe(true)
    // 反例：普通报错不许被贴沙箱归因（归因错了比不归因更坑）
    expect(看着像沙箱拒绝('')).toBe(false)
    expect(看着像沙箱拒绝('ENOENT: no such file or directory, open /a/b')).toBe(false)
    expect(看着像沙箱拒绝('error TS2322: Type string is not assignable')).toBe(false)
    expect(看着像沙箱拒绝('grep: 没有匹配')).toBe(false)
  })
})

describe('真跑：沙箱拒绝的归因 + 自愈指路（G2-48）', () => {
  it.skipIf(process.platform === 'win32' || !有沙箱())(
    '★ 在沙箱里写工作区外的路径 ⇒ 输出带「归因 + 白名单 + escalate 指路」',
    async () => {
      const cwd = tempDir()
      // **为什么选 HOME**：沙箱 profile 明确允许 tmpdir（`/var/folders` 那类），所以在 temp 目录旁边
      // 写是**写得进去**的（第一版判据就是这么红的）；HOME 才是被 deny 的那一侧。
      const 外 = join(homedir(), `daluo-sandbox-probe-${process.pid}`)
      try {
        const r = await bashTool.run(
          // 用 `|| echo` 让退出码为 0（走成功分支）——归因不能只在失败分支出现
          { command: `touch ${外} && echo 写了 || echo 被挡`, sandbox: { workspace: cwd } },
          new AbortController().signal,
        )
        const 出 = r.kind === 'success' ? r.output : String((r as { message?: unknown }).message)
        expect(出, '被拒的痕迹要在').toContain('Operation not permitted')
        expect(出, '要点出是谁挡的').toContain('沙箱拒绝归因')
        expect(出).toContain('写白名单=')
        expect(出, '要给自愈路径（既有 escalate 工具，不新造特权面）').toContain('escalate')
      } finally {
        rmSync(外, { force: true })
      }
    },
    30_000,
  )

  it.skipIf(process.platform !== 'darwin')(
    '★ 负控：**没有沙箱**时的同类 EPERM（写 /System）⇒ 不许贴沙箱归因（我们没在沙箱里跑，归因就是假的）',
    async () => {
      const r = await bashTool.run({ command: 'mkdir /System/daluo-should-fail' }, new AbortController().signal)
      const 出 = r.kind === 'success' ? r.output : String((r as { message?: unknown }).message)
      // 先证明这次真是「被拒」形状的输出（否则负控是空的）
      // 同一件事在 macOS 上有两种内核拒绝形态：SIP 的 EPERM 与只读系统卷的 EROFS。
      // 负控要的是「确实被拒」，不是某个固定 errno 文案（CI runner 的系统卷是只读的）。
      expect(出, '这条命令本身就该报 EPERM / EROFS 家族').toMatch(/not permitted|Read-only file system/)
      expect(出, '没在沙箱里跑 ⇒ 不许贴沙箱归因').not.toContain('沙箱拒绝归因')
    },
    30_000,
  )
})
