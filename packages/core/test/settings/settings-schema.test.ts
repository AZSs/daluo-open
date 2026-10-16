import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  设置Schema, 设置项们,
} from '../../src/settings/settings-schema.ts'
import {
  clampFontSize, normalizeGoalMode, normalizeProcessDisplay, normalizeSendWhileBusy,
  normalizeTheme, normalizeUiScale, normalizeVim, UI_FONT_SIZE_MAX, UI_FONT_SIZE_MIN, UI_SCALE_STEPS,
} from '../../src/settings/settings.ts'

/**
 * `settings.json` 的**机器可读 schema**（`G10-38`，`spec/config-guard.md` 演进节）。
 *
 * 这组判据的重点不是「schema 长得对」，而是 **schema 的每一条域声明都与运行时一致** ——
 * 拿归一化函数当尺子：schema 说 `ui.theme` 只能是 `system|light|dark`，那 `normalizeTheme`
 * 就必须对这三个值原样返回、对别的值一概不认（否则编辑器会按一份**假的**契约放行/拦截用户的配置）。
 */
describe('设置 schema 与注册表（单一来源）', () => {
  it('★ `values` 下只认登记过的键（这正是抓错别字的机制）', () => {
    const schema = 设置Schema() as { properties: { values: { additionalProperties: boolean; properties: Record<string, unknown> } } }
    expect(schema.properties.values.additionalProperties, '不额外放行未登记的键').toBe(false)
    expect(Object.keys(schema.properties.values.properties).sort()).toEqual(设置项们.map((s) => s.键).sort())
    // 反向：错别字（少一个字母）不在 properties 里 ⇒ 编辑器 / CI 能当场标出
    expect('ui.fontSiz' in schema.properties.values.properties).toBe(false)
    expect('ui.fontSize' in schema.properties.values.properties).toBe(true)
  })

  it('★ 枚举域与归一化函数一致：schema 放行的值，运行时**原样保留**', () => {
    const schema = 设置Schema() as { properties: { values: { properties: Record<string, { enum?: unknown[] }> } } }
    const 域 = (key: string): unknown[] => schema.properties.values.properties[key]?.enum ?? []
    for (const v of 域('ui.theme')) expect(normalizeTheme(v), `theme ${String(v)}`).toBe(v)
    for (const v of 域('ui.sendWhileBusy')) expect(normalizeSendWhileBusy(v), `sendWhileBusy ${String(v)}`).toBe(v)
    for (const v of 域('ui.processDisplay')) expect(normalizeProcessDisplay(v), `processDisplay ${String(v)}`).toBe(v)
    for (const v of 域('ui.goalMode')) expect(normalizeGoalMode(v), `goalMode ${String(v)}`).toBe(v)
    for (const v of 域('ui.vim')) expect(normalizeVim(v), `vim ${String(v)}`).toBe(v)
    for (const v of 域('ui.scale')) expect(String(normalizeUiScale(v)), `scale ${String(v)}`).toBe(String(v))
    // 域必须**穷尽**：运行时认的值一个不能少（少了 ⇒ 编辑器把合法配置标成非法）
    expect(域('ui.scale')).toEqual(['auto', ...UI_SCALE_STEPS])
  })

  it('★ 数值域与夹取函数一致（越界会被夹到边界，schema 声明的是**能被原样接受**的区间）', () => {
    const schema = 设置Schema() as { properties: { values: { properties: Record<string, { minimum?: number; maximum?: number }> } } }
    const 字号 = schema.properties.values.properties['ui.fontSize']
    expect(字号?.minimum).toBe(UI_FONT_SIZE_MIN)
    expect(字号?.maximum).toBe(UI_FONT_SIZE_MAX)
    expect(clampFontSize(UI_FONT_SIZE_MIN)).toBe(UI_FONT_SIZE_MIN)
    expect(clampFontSize(UI_FONT_SIZE_MAX)).toBe(UI_FONT_SIZE_MAX)
  })

  it('★ 仓里那份 schema 就是生成物（逐字节）——漂了 check:config 会红', () => {
    const 盘上 = readFileSync(join(process.cwd(), 'schema', 'settings.schema.json'), 'utf8')
    expect(盘上).toBe(`${JSON.stringify(设置Schema(), null, 2)}\n`)
  })

  it('顶层允许额外键（读侧原样保留 `extra`）；旧键标 deprecated', () => {
    const schema = 设置Schema() as { additionalProperties: boolean; properties: { values: { properties: Record<string, { deprecated?: boolean }> } } }
    expect(schema.additionalProperties, '更新版本写的文件不该被判非法').toBe(true)
    expect(schema.properties.values.properties.memoryGrants?.deprecated).toBe(true)
  })
})
