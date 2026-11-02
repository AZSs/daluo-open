import { describe, expect, it } from 'vitest'

import {
  dockCanClose,
  dockClose,
  dockIndexOf,
  dockInsertAt,
  dockNeighbor,
  dockOpen,
  dockReplace,
  guideShowsDesc,
} from '../../src/core/dock.ts'

/**
 * 右栏 dock 标签表的**纯函数判据**（对齐 dsh `ui-dockkit`）：直接 import 页面用的同一份模块
 * （迁移自 `packages/server/test/ui-dsh-metrics.test.ts`；旧判据按 `dock-core` 标记切 `page.js`
 * 源码再 `new Function` 求值——断言与输入一字未改）。
 *
 * 钉五条：①页类型去重（再开一次 = 同一张表）；②资源按地址 reveal（同路径不开第二份）；
 * ③引导页单独留着不可关（它是兜底页）；④关当前标签焦点落到右邻/左邻、关到最后一枚收起；
 * ⑤引导那道门 = 新页**占引导那一格**（replaceTab 语义，只插不删会两枚并存）。
 */
describe('右栏 dock：标签表规则（纯函数跑真输入）', () => {
  it('★ 标签表规则跑真输入：页类型去重 / 资源按地址 reveal / 引导单独留着不可关 / 关到最后一枚收起', () => {
    const guide = { id: 'g', kind: 'guide', address: '', title: '引导' }
    const files = { id: 'f', kind: 'files', address: '', title: '工作区文件' }
    const aTs = { id: 'p1', kind: 'preview', address: 'a.ts', title: 'a.ts' }
    const bTs = { id: 'p2', kind: 'preview', address: 'b.ts', title: 'b.ts' }

    // ① 页类型去重：同一类型再开一次 = **同一张表**（调用方只会去聚焦它）
    const one = [files]
    expect(dockOpen(one, { id: 'x', kind: 'files', address: '', title: 'x' })).toBe(one)
    expect(dockIndexOf(one, 'files', '')).toBe(0)
    // ② 资源按地址 reveal：同路径不开第二份，不同路径才加一枚
    expect(dockOpen([aTs], { id: 'y', kind: 'preview', address: 'a.ts', title: 'a.ts' })).toHaveLength(1)
    expect(dockOpen([aTs], { id: 'y', kind: 'preview', address: 'b.ts', title: 'b.ts' })).toHaveLength(2)
    // ③ 引导页单独留着时不可关（它是这栏的兜底页）；旁边还有别人时就能关
    expect(dockCanClose([guide], 'g'), '单独留着 ⇒ 关不掉').toBe(false)
    expect(dockCanClose([guide, files], 'g'), '还有别的页 ⇒ 能关').toBe(true)
    expect(dockCanClose([files], 'f'), '不可关的规则只点名引导页').toBe(true)
    expect(dockCanClose([guide], '不存在')).toBe(false)
    // ④ 关当前标签：焦点落到右邻；没有右邻就左邻；不是当前的那枚被关则焦点不动
    const three = [files, aTs, bTs]
    expect(dockClose(three, 'p1', 'p1')).toEqual({ tabs: [files, bTs], cur: 'p2', collapse: false })
    expect(dockClose(three, 'p2', 'p2')).toEqual({ tabs: [files, aTs], cur: 'p1', collapse: false })
    expect(dockClose(three, 'f', 'p1'), '关的不是当前那枚').toEqual({ tabs: [aTs, bTs], cur: 'p1', collapse: false })
    // ⑤ 关到最后一枚 ⇒ 收起（空栏不留：dsh 的 closeTab 同义）
    expect(dockClose([files], 'f', 'f')).toEqual({ tabs: [], cur: '', collapse: true })
    expect(dockClose(three, '不存在', 'p1')).toEqual({ tabs: three, cur: 'p1', collapse: false })
    // 键盘：到头上绕回另一头
    expect(dockNeighbor(three, 'p2', 1)).toBe('f')
    expect(dockNeighbor(three, 'f', -1)).toBe('p2')
    // 引导页那道门：新页**占引导那一格**，引导同时走（dsh 的 replaceTab：opens in this tab's place and
    // closes this tab in the same step）——只插不删会让两枚并存（活体抓到过）
    expect(dockReplace([guide, files], 'g', aTs)).toEqual([aTs, files])
    expect(dockReplace([files, guide], 'g', aTs), '占的是引导那一格（不是表尾）').toEqual([files, aTs])
    expect(dockReplace([files], '不存在', aTs), '没这枚就当普通插入').toEqual([files, aTs])
    expect(dockInsertAt([files, bTs], 0, aTs)).toEqual([aTs, files, bTs])
    expect(dockInsertAt([files], 9, aTs), '越界夹进表尾').toEqual([files, aTs])
    // 至多四条带描述（dsh MAX_DESCRIBED_ENTRIES = 4）
    expect(guideShowsDesc(1)).toBe(true)
    expect(guideShowsDesc(4)).toBe(true)
    expect(guideShowsDesc(5)).toBe(false)
  })
})
