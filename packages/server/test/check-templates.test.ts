import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

/**
 * 闸：`check:templates`（`scripts/check-embedded-templates.ts`）——嵌入模板里的游离反引号。
 *
 * **为什么值得有这条闸**：`packages/server/src/ui.ts` 把 CSS / HTML / 页面 JS 装在模板字面量里，
 * 注释里随手一个没转义的反引号就会把模板**当场截断**。我在那一个文件上一天踩了 9 次，
 * 每次的症状都是「tsc 报一个几百行之外的语法错」——**找错行比修错贵**。
 *
 * 这条判据同时是**闸的自证**（仓库硬要求「规则必红过」）：拿两个与现场同形的样本喂给闸的
 * 纯函数，必须是「提前闭合」；再拿转义过的正当写法喂进去，必须不报（否则闸会挡住合法写法）。
 */

const 脚本 = 'scripts/check-embedded-templates.ts'

async function runGate(file?: string): Promise<{ code: number; out: string }> {
  try {
    const out = execFileSync('node', file === undefined ? [脚本] : [脚本, file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return { code: 0, out }
  } catch (error) {
    const e = error as { status?: number; stdout?: string; stderr?: string }
    return { code: e.status ?? -1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` }
  }
}

describe('闸：嵌入模板的游离反引号', () => {
  it('★ 当前树上干净：退出码 0（零误报是这条闸能进 check 的前提）', async () => {
    const r = await runGate()
    expect(r.code, '健康树必须绿（闸误报会挡住提交，比漏报更糟）').toBe(0)
    expect(r.out).toContain('都是正常闭合')
    expect(r.out, '报出扫了几段（防「空集上的真命题」）').toContain('已扫 2 段嵌入模板')
  }, 60_000)

  it('★ 纯函数：提前闭合判据对**真源码**给出正确区间', async () => {
    const { probeEmbedded } = await import('../../../scripts/check-embedded-templates.ts') as typeof import('../../../scripts/check-embedded-templates.ts')
    const src = await readFile('packages/server/src/ui.ts', 'utf8')
    for (const [anchor, 至少] of [['return `<!doctype html>', 1500], ['export const UI_JS = `(function () {', 5000]] as const) {
      const p = probeEmbedded(src, anchor)
      expect(p.found, `找得到：${anchor}`).toBe(true)
      expect(p.lines, `区间够长：${anchor}`).toBeGreaterThan(至少)
    }
    // 锚点不存在 ⇒ 明确回 found:false（调用方据此判「闸门失效」而不是「干净」）
    expect(probeEmbedded(src, 'return `这个锚不存在').found).toBe(false)
  })

  it('★ 自证会红：单游离反引号 = 提前闭合（就是踩过 9 次那个形状）', async () => {
    const 坏 = [
      'function f() {',
      '  return `(function () {',
      '    var a = 1',
      '    // 说明：`isConnected` 那个判断是承重的',
      '    var b = 2',
      '  `',
      '}',
    ].join('\n')
    const { probeEmbedded } = await import('../../../scripts/check-embedded-templates.ts') as typeof import('../../../scripts/check-embedded-templates.ts')
    const p = probeEmbedded(坏, 'return `(function () {')
    expect(p.found).toBe(true)
    expect(p.endLine, '闭合在第 4 行那个没转义的反引号上').toBe(4)
    expect(p.endText, '报出的正是那一行原文').toContain('isConnected')
  })

  it('★ 阴性对照：转义过的写法不许报（否则闸会拦住正当写法）', async () => {
    const 好 = [
      'function f() {',
      '  return `(function () {',
      '    var a = 1',
      '    // 说明：\\`isConnected\\` 那个判断是承重的',
      '    var b = 2',
      '  `',
      '}',
    ].join('\n')
    const { probeEmbedded } = await import('../../../scripts/check-embedded-templates.ts') as typeof import('../../../scripts/check-embedded-templates.ts')
    const p = probeEmbedded(好, 'return `(function () {')
    expect(p.endLine, '闭合在真正的收尾行（第 6 行）').toBe(6)
  })

  it('★ 端到端：往真文件里塞一个游离反引号 ⇒ 闸红（退出码 1）且指出那一行', async () => {
    // **在副本上做，不改真源码**：第一版直接改 `packages/server/src/ui.ts`，而 vitest 是并行跑的
    // ——同刻读那个文件的判据（ui / ui-dsh-metrics / theme-tokens…）会读到被改坏的内容，当场造成一次假红。
    // 闸支持 `node scripts/check-embedded-templates.ts <file>`，正是为这条判据留的口。
    const 原文 = await readFile('packages/server/src/ui.ts', 'utf8')
    const 锚 = '   * 两档都是真视图：数据同一份'
    const at = 原文.indexOf(锚)
    expect(at, '锚在（对不上说明源码变了，这条判据要跟着改）').toBeGreaterThan(0)
    const dir = await mkdtemp(join(tmpdir(), 'daluo-gate-'))
    const 副本 = join(dir, 'ui.ts')
    try {
      await writeFile(副本, 原文.slice(0, at) + '   * 记在 `localStorage` 里：两档都是真视图：数据同一份' + 原文.slice(at + 锚.length))
      const r = await runGate(副本)
      expect(r.code, '发现提前闭合 ⇒ 退出码 1（与「闸门失效」的 2 区分）').toBe(1)
      expect(r.out, '要说清是「提前闭合」').toContain('提前闭合')
      expect(r.out, '要指出漏转义那一行（整行，不是被截断的半行）').toContain('localStorage')
      // 阴性对照：同一副本换成**转义过的**写法 ⇒ 闸绿（证明上面红的确实是那个反引号，不是别的）
      await writeFile(副本, 原文.slice(0, at) + '   * 记在 \\`localStorage\\` 里：两档都是真视图：数据同一份' + 原文.slice(at + 锚.length))
      expect((await runGate(副本)).code, '转义过 ⇒ 绿（闸不误伤正当写法）').toBe(0)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 120_000)
})
