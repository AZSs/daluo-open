import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { 设置错位出声 } from '../src/cli-shared.ts'

/**
 * `settings.json` 顶层错位的一句话出声（`spec/settings.md` 演进「顶层错位」2026-10-23）。
 *
 * 缺陷对象：外部宿主把 `{"permission.rules": [...]}` 写在**顶层**——文件在、能读、能存，
 * 但规则一个都不生效（顶层只认 `version` 与 `values`）。症状是「配了却被 policy-denied」，
 * 病灶却在「少写了一层」，两者隔着整条策略链。
 *
 * 这里钉的是**通道**：headless 入口（`run` / `chat`）真的会往 stderr 说这一句。
 */
const 临时: string[] = []
afterEach(async () => {
  for (const d of 临时.splice(0)) await rm(d, { recursive: true, force: true })
})

/**
 * 造一个**配置目录**（`globalSettingsFile(dir)` 的参数就是配置目录本身，不是 HOME——
 * 第一版判据按 HOME 写，于是「扁平写法」那条静默红成 0 行、而两条阴性对照**假绿**：
 * 它们写到了 helper 不读的路径上。阴性对照假绿比阳性对照红更危险，记在这里。）
 */
async function 造配置目录(内容?: unknown): Promise<string> {
  const 配置目录 = await mkdtemp(join(tmpdir(), 'daluo-misplaced-'))
  临时.push(配置目录)
  if (内容 !== undefined) await writeFile(join(配置目录, 'settings.json'), JSON.stringify(内容))
  return 配置目录
}

describe('设置顶层错位 ⇒ 出声（headless 入口）', () => {
  it('★ 扁平写法 ⇒ 收一行提示，点名那个键并给出正确形状', async () => {
    const 配置目录 = await 造配置目录({ version: 1, 'permission.rules': [{ action: 'allow', tool: 'mcp__x__y' }] })
    const 行: string[] = []
    设置错位出声((l) => 行.push(l), 配置目录)
    expect(行.length, '恰好一句（不是每次调用都刷屏）').toBe(1)
    expect(行[0]).toContain('permission.rules')
    expect(行[0]).toContain('values')
  })

  it('★ 阴性对照：正确形状（写在 values 下）⇒ 一个字都不说', async () => {
    const 配置目录 = await 造配置目录({ version: 1, values: { 'permission.rules': [{ action: 'allow', tool: 'mcp__x__y' }] } })
    const 行: string[] = []
    设置错位出声((l) => 行.push(l), 配置目录)
    expect(行).toEqual([])
  })

  it('★ 阴性对照：没有设置文件 ⇒ 一个字都不说（首装不许念一句）', async () => {
    const 配置目录 = await 造配置目录()
    const 行: string[] = []
    设置错位出声((l) => 行.push(l), 配置目录)
    expect(行).toEqual([])
  })
})
