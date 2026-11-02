import { describe, expect, it } from 'vitest'

import { searchRowOf } from '../../src/core/search.ts'

/**
 * 全量按名搜索的**行拆解纯函数**（候选 → 行）：直接 import 页面用的同一份模块（迁移自
 * `packages/server/test/ui-dsh-metrics.test.ts` 与 `packages/server/test/ui.test.ts` 中的纯函数断言；
 * 旧判据按 `search-core` 标记切 `page.js` 源码再 `new Function` 求值——断言与输入一字未改）。
 *
 * 2026-09-17 翻面：treeMatch（客户端只过滤已渲染行）已随全量搜索退场——打字走 /refs（BFS 扫盘
 * + 打分），空词回树。纯函数换成 searchRowOf（候选→行的拆解）。
 */
describe('文件面板：全量按名搜索的行拆解（searchRowOf）', () => {
  it('★ 搜索行拆解：名字 / 目录（含尾斜杠）/ 是否目录 / 目录下钻提示', () => {
    expect(searchRowOf({ path: 'a/b/c.ts', kind: 'file' })).toEqual({ name: 'c.ts', dir: 'a/b/', isDir: false, drill: '' })
    expect(searchRowOf({ path: 'src', kind: 'directory' })).toEqual({ name: 'src', dir: '', isDir: true, drill: 'src/' })
    expect(searchRowOf({ path: '', kind: 'file' })).toEqual({ name: '', dir: '', isDir: false, drill: '' })
  })
})

/**
 * 全量按名搜索行拆解的第二组输入（迁移自 `packages/server/test/ui.test.ts` 的「全量按名搜索」
 * 那一条；旧判据按 `search-core` 标记切**发出去的** `ui.js` 源码再 `new Function` 求值——
 * 断言与输入一字未改）。
 */
describe('文件面板：搜索行拆解（deep / 目录）', () => {
  it('★ 搜索行拆解：深处路径 / 单层目录', () => {
    expect(searchRowOf({ path: 'packages/deep/a.ts', kind: 'file' })).toEqual({ name: 'a.ts', dir: 'packages/deep/', isDir: false, drill: '' })
    expect(searchRowOf({ path: 'src', kind: 'directory' })).toEqual({ name: 'src', dir: '', isDir: true, drill: 'src/' })
  })
})
