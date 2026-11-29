/**
 * `spec/im-channels.md` 的文档判据（`L-01` 立项）。
 *
 * 第一版这里全是「字符串出现过就过」的断言——审查抓到两条真问题：①文档写了一个**仓库里不存在的**
 * `allowFrom`（还按它写了验收）；②五个判据只要出现「被拒形态」四个字就过。所以这一版加了三类硬检查：
 * **引用路径必须真实存在**、**每条前置必须同时有「结论：」与「落点：」**、**验收必须分成确定性与冒烟两栏**。
 *
 * 它仍然只能证明文档结构完整，证明不了决策正确——正确性由对抗审查负责（`spec/adversarial-log.json` 的 `L-01`）。
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const 根 = join(import.meta.dirname, '..', '..', '..', '..')
const 文档 = readFileSync(join(根, 'spec', 'im-channels.md'), 'utf8')

/** 取某个二级节的正文（到下一个 `## ` 为止）。 */
function 节(标题: string): string {
  const 起 = 文档.indexOf(`## ${标题}`)
  expect(起, `缺少「## ${标题}」节`).toBeGreaterThanOrEqual(0)
  const 余 = 文档.slice(起 + 3)
  const 下 = 余.indexOf('\n## ')
  return 下 === -1 ? 余 : 余.slice(0, 下)
}

describe('IM 渠道立项（L-01）的文档判据', () => {
  it('[AC-1] 三前置各有结论与落点，且没有「待定」；并写明 POPO 本无访问控制', () => {
    const 前置 = 节('三前置')
    for (const 项 of ['前置 1：身份', '前置 2：会话归属', '前置 3：权限边界']) {
      const 块 = 前置.slice(前置.indexOf(项))
      const 下一条 = 块.indexOf('### ', 1)
      const 正文 = 下一条 === -1 ? 块 : 块.slice(0, 下一条)
      expect(正文, `${项} 缺「结论：」`).toContain('结论：')
      expect(正文, `${项} 缺「落点：」`).toContain('落点：')
    }
    for (const 空话 of ['待定', '后续再定', '以后再定']) expect(前置).not.toContain(空话)
    // 事实核对：POPO 确实没有访问控制（`spec/channel.md` 原名目标），文档不得把它写成「同款」
    expect(文档).toContain('POPO 没有访问控制')
    expect(文档).toContain('首次引入')
  })

  it('[AC-2] 被拒形态的触发条件给出可判的「判据：」，且首片明确不做 webhook', () => {
    const 形态 = 节('形态选择')
    expect(形态).toContain('被拒形态')
    expect(形态, '被拒形态没有可判的判据').toContain('判据：')
    expect(形态).toMatch(/webhook 不做|不做 \*\*webhook/)
  })

  it('[AC-3] 引用的实现路径真实存在；平台行为标了「未核实」', () => {
    const 现状 = 节('现状对照')
    const 路径 = [...现状.matchAll(/`((?:packages|spec)\/[^`]+)`/g)].map((m) => m[1]!)
    expect(路径.length, '现状对照里没有引用任何实现路径').toBeGreaterThanOrEqual(3)
    // 去掉 `:行号` 后缀再查（文档里写成 `x.ts:33-48`）
    for (const p of 路径) {
      const 文件 = p.replace(/:\d+(-\d+)?$/, '')
      expect(existsSync(join(根, 文件)), `引用了不存在的路径：${p}`).toBe(true)
    }
    expect(文档, '平台行为没有标「未核实」').toContain('未核实')
  })

  it('[AC-4] 验收分成确定性 / 真实冒烟两栏，冒烟项写明结论记在哪', () => {
    const 首片 = 节('首片范围（飞书）')
    expect(首片).toContain('确定性')
    expect(首片).toContain('真实冒烟')
    expect(首片).toContain('TODO.md')
    // 确定性判据必须自带「边界」说明（去重窗口是进程内的）
    expect(首片).toContain('进程内')
  })

  it('[AC-6] 平台事实每条带出处与取证状态，且把「仍未核实」列出来', () => {
    const 取源 = 节('平台事实取源（2026-11-29）')
    const 行 = 取源
      .split('\n')
      .filter((行) => 行.startsWith('| ') && !行.startsWith('| 事实') && !行.startsWith('|---'))
    expect(行.length, '取源表为空').toBeGreaterThanOrEqual(6)
    for (const 行内容 of 行) {
      // 出处可以是官方链接，也可以是**本地已装 SDK 的类型**（后者比文档更硬，允许它）
      expect(/https:\/\/|@larksuiteoapi\/node-sdk/.test(行内容), `这行没有出处：${行内容}`).toBe(true)
      expect(/官方已读|第三方转载|已装 SDK 类型/.test(行内容), `这行没有取证状态：${行内容}`).toBe(true)
    }
    // 没取到的必须列出来（「假装已核实」是这类文档最常见的问题）
    expect(取源).toContain('仍未核实的点')
    expect(取源).toContain('被 @ 的机器人')
  })

  it('[AC-5] 「不做」每条都写了实质理由（≥20 字且带「：」）', () => {
    const 不做 = 节('不做（明确否决）')
    const 条 = 不做.split('\n').filter((行) => 行.startsWith('- '))
    expect(条.length).toBeGreaterThanOrEqual(3)
    for (const 行 of 条) {
      expect(行, `这条太短，不像理由：${行}`).toMatch(/：/)
      expect(行.replace(/^-\s*/, '').length, `这条理由不足 20 字：${行}`).toBeGreaterThanOrEqual(20)
    }
    expect(不做).not.toContain('以后再说')
  })
})
