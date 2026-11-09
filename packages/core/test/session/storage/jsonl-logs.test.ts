/**
 * 真相日志种类注册表 + **双向穷尽**守卫（`spec/jsonl-io-discipline.md` 决策 4）。
 *
 * 钉的性质：本仓的 JSONL 真相日志**只有**登记在 `JSONL_LOGS` 里的这几种，且每一种都把
 * 「落盘形态 / 失败路径」的纪律点**逐条表态**（不做要带理由）。
 * 本片漂移的成因正是「第二处实现出现时没人回头对照第一处」——这张表就是把「回头对照」机械化：
 * 检测器从源码实测出 `append*`/`load*` 形态的导出，注册表必须**认领正好这些**（漏一条或多一条都红）。
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { DALUO_FORMAT_VERSION, parseVersionHeader } from '../../../src/session/storage/jsonl.ts'
import { JSONL_LOGS } from '../../../src/session/storage/log-io.ts'

const 仓根 = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..')

const 存储层 = ['packages/core/src/session/storage/jsonl.ts', 'packages/core/src/session/storage/log-io.ts']

/** 去掉行注释（`export` 不会出现在块注释里——本仓 JSDoc 每行以 `*` 起头）。 */
function 去行注释(源码: string): string {
  return 源码
    .split('\n')
    .map((行) => 行.replace(/\/\/.*$/, ''))
    .join('\n')
}

function 读源码(相对路径: string): string {
  return 去行注释(readFileSync(resolve(仓根, 相对路径), 'utf8'))
}

/**
 * 检测器：从源码里实测「像 JSONL 落盘 / 读取入口」的导出。
 * 判据 = 导出的函数声明且名字是 `append*` / `load*`（本仓的落盘/读取入口命名约定）。
 */
function 提取入口(源码: string): string[] {
  const 命中 = [...去行注释(源码).matchAll(/^\s*export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/gm)].map((m) => m[1]!)
  return 命中.filter((名) => /^(append|load)[A-Z]/.test(名)).sort()
}

/** 注册表认领的全部入口名（写 + 读）。 */
const 认领的入口: string[] = JSONL_LOGS.flatMap((日志) => [...日志.writeEntries, ...日志.readEntries]).sort()

/** 七个纪律点（少一个即红）。 */
const 纪律点 = [
  'headerInSameWrite',
  'singleWritePerAppend',
  'tailSeparatorInSameWrite',
  'rollbackOnFailure',
  'closeOnAnyFailure',
  'identityCheck',
  'sizeLimit',
] as const

describe('★ 双向穷尽：源码实测的入口 ⇄ 注册表认领的入口', () => {
  it('两向相等（漏一条即红、凭空多一条也即红）', () => {
    const 实测 = 存储层.flatMap((f) => 提取入口(读源码(f))).sort()
    const 漏的 = 实测.filter((名) => !认领的入口.includes(名))
    const 多的 = 认领的入口.filter((名) => !实测.includes(名))
    expect({ 漏: 漏的, 多: 多的 }).toEqual({ 漏: [], 多: [] })
    expect(实测.length).toBeGreaterThanOrEqual(6)
  })
})

describe('★ 纪律点逐条表态（不做必须带理由）', () => {
  it('七个点齐全，且每条要么 true 要么是「无：…」的非空理由', () => {
    // 先钉「表非空」「键集正好」——否则下面的循环在空表上是**空转绿**（本仓踩过）。
    expect(JSONL_LOGS.length).toBeGreaterThan(0)
    let 表过态的条数 = 0
    for (const 日志 of JSONL_LOGS) {
      expect(Object.keys(日志.disciplines).sort(), `${日志.kind} 的纪律点键集不对`).toEqual([...纪律点].sort())
      for (const 点 of 纪律点) {
        表过态的条数 += 1
        const 值 = 日志.disciplines[点]
        if (值 === true) continue
        expect(typeof 值, `${日志.kind}.${点} 既不是 true 也不是理由字符串`).toBe('string')
        const 理由 = String(值)
        expect(理由.startsWith('无：'), `${日志.kind}.${点} 的理由必须以「无：」开头（实际：${理由}）`).toBe(true)
        expect(理由.length, `${日志.kind}.${点} 的理由太短，等于没表态`).toBeGreaterThanOrEqual(12)
      }
    }
    expect(表过态的条数).toBe(JSONL_LOGS.length * 纪律点.length)
  })
})

describe('★ 防塌陷自证（表/扫描面/闭集都不能是空的）', () => {
  it('扫描面 ≥ 2 模块、实测入口 ≥ 6、条目 = 4、kind 是闭集', () => {
    const 实测 = 存储层.flatMap((f) => 提取入口(读源码(f)))
    expect(存储层.length).toBeGreaterThanOrEqual(2)
    expect(实测.length).toBeGreaterThanOrEqual(6)
    expect(JSONL_LOGS.length).toBe(4)
    const 种类 = JSONL_LOGS.map((l) => l.kind).sort()
    expect(种类).toEqual(['memory', 'session', 'workflow', 'workspace'])
  })
})

describe('条目保真', () => {
  it('file 真存在且真含那些导出；pathSources 真在 project-paths.ts 里导出', () => {
    expect(JSONL_LOGS.length).toBeGreaterThan(0) // 空表不许空转绿
    const 路径源码 = 读源码('packages/core/src/session/project-paths.ts')
    for (const 日志 of JSONL_LOGS) {
      const 源码 = 读源码(日志.file)
      const 该模块导出 = 提取入口(源码)
      for (const 名 of [...日志.writeEntries, ...日志.readEntries]) {
        expect(该模块导出, `${日志.kind} 声明的入口 ${名} 不在 ${日志.file} 的导出里`).toContain(名)
      }
      for (const 名 of 日志.pathSources) {
        expect(路径源码, `${日志.kind} 声明的路径来源 ${名} 不在 project-paths.ts 里`)
          .toMatch(new RegExp(`export\\s+(?:async\\s+)?function\\s+${名}\\b`))
      }
      expect(日志.pathSources.length).toBeGreaterThanOrEqual(1)
    }
  })
})

describe('检测器自证（诊断脚本自身的失败要与被测对象的失败区分开）', () => {
  it('正例：合规源码 ⇒ 只认出 `append*` / `load*` 的导出', () => {
    const 源码 = [
      'export async function appendEventLine(file: string, line: string) {}',
      'export async function loadEventLines() {}',
      'export function versionHeaderLine() {}',
      'export const DALUO_FORMAT_VERSION = 1',
      '// export function appendFake() {}',
    ].join('\n')
    expect(提取入口(源码)).toEqual(['appendEventLine', 'loadEventLines'])
  })

  it('负例：多一个 `appendXxx` ⇒ **报得出**是哪一条（不会静默放过）', () => {
    const 源码 = 'export async function appendXxx() {}\nexport async function loadEventLines() {}'
    const 实测 = 提取入口(源码)
    expect(实测).toEqual(['appendXxx', 'loadEventLines'])
    expect(实测.filter((名) => !认领的入口.includes(名))).toEqual(['appendXxx'])
  })
})

describe('本文件用到的既有出口仍可用（防「顺手改了符号名」）', () => {
  it('DALUO_FORMAT_VERSION / parseVersionHeader 仍在 jsonl.ts 上导出', () => {
    expect(DALUO_FORMAT_VERSION).toBe(1)
    expect(parseVersionHeader('{"$daluoFormat":1}')).toBe(1)
    expect(parseVersionHeader('不是头')).toBeUndefined()
  })
})
