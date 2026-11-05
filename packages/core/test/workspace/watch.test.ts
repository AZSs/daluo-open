import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { 文件订阅集, 被忽略, 缺省忽略, 真实监听, type 起监听, type 文件变更 } from '../../src/workspace/watch.ts'

/**
 * 工作区文件变更订阅（`G2-40`，spec/file-watch.md）。
 *
 * 判据钉五句：①**盘面级忽略**（.git/node_modules 的抖动不进待定表）；②**去抖**（一串原始事件
 * 合成一次投递，且静默窗口内不投）；③**多订阅者按 taskId 隔离**（各带各的 taskId、各有各的
 * seq 游标，关一个不影响另一个）；④**一个根一条 OS 监听**（扇出，不是每个订阅者各挂一条）；
 * ⑤`kind` 由**投递那一刻的磁盘状态**定（写一半又删掉 = unlink，别报成 change）。
 *
 * 驱动方式：假监听（确定性）+ 一段真监听（`真实监听` 真跑内核，但只钉「收得到」这件事）。
 */

const dirs: string[] = []
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'daluo-watch-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  dirs.length = 0
})

const 等 = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** 假盘面：判据自己决定什么时候「内核报了个事件」，于是去抖与扇出都是确定性的。 */
function 造假盘面(): { watch: 起监听; 收到: (root: string, 相对: string) => void; 根们: Map<string, { 关过: boolean }> } {
  const 回调们 = new Map<string, (相对: string) => void>()
  const 根们 = new Map<string, { 关过: boolean }>()
  const watch: 起监听 = (root, 收到) => {
    回调们.set(root, 收到)
    const 句 = { 关过: false }
    根们.set(root, 句)
    return { close: () => { 句.关过 = true }, mode: '递归', dirs: 1, truncated: false }
  }
  return { watch, 根们, 收到: (root, 相对) => { 回调们.get(root)?.(相对) } }
}

describe('忽略清单：按段匹配', () => {
  it('★ 段相等 + 段内通配（`*.class` 命中 `.class`，不命中 `.classes`）', () => {
    expect(被忽略('node_modules/x/y.js', 缺省忽略)).toBe(true)
    expect(被忽略('.git/index', 缺省忽略)).toBe(true)
    expect(被忽略('build/a.class', 缺省忽略)).toBe(true)
    expect(被忽略('build/a.classes', 缺省忽略)).toBe(false)
    expect(被忽略('src/node_modules', 缺省忽略)).toBe(true) // 「叫这个名字的目录」在哪一层都算
    expect(被忽略('src/main.ts', 缺省忽略)).toBe(false)
    expect(被忽略('', 缺省忽略)).toBe(false) // 「根上有事但没名字」不能被清单掐掉
  })
})

describe('文件订阅集（假盘面驱动）', () => {
  it('★ 盘面级忽略：`.git`/`node_modules` 的事件**不进待定表**，别的内容照发', async () => {
    const 根 = tempDir()
    mkdirSync(join(根, 'src'), { recursive: true })
    writeFileSync(join(根, 'src/a.ts'), 'x')
    const 假 = 造假盘面()
    const 集 = new 文件订阅集({ watch: 假.watch, debounceMs: 15 })
    const 甲 = 集.订阅({ root: 根, taskId: 's-1' })
    const 收到: 文件变更[] = []
    甲.on((e) => 收到.push(e))
    假.收到(根, 'node_modules/react/index.js')
    假.收到(根, '.git/index')
    假.收到(根, 'src/a.ts')
    await 等(60)
    expect(收到.map((e) => e.path)).toEqual(['src/a.ts'])
    expect(收到[0]!.kind).toBe('change')
  })

  it('★ 盘面级过滤**独立于**投递清单：`ignores: []` 也拿不回 node_modules 的抖动', async () => {
    const 根 = tempDir()
    writeFileSync(join(根, 'a.txt'), 'x')
    const 假 = 造假盘面()
    const 集 = new 文件订阅集({ watch: 假.watch, debounceMs: 15 })
    const 甲 = 集.订阅({ root: 根, taskId: 's-1', ignores: [] })
    const 收到: 文件变更[] = []
    甲.on((e) => 收到.push(e))
    假.收到(根, 'node_modules/pkg/x.js')
    假.收到(根, 'a.txt')
    await 等(60)
    expect(收到.map((e) => e.path)).toEqual(['a.txt'])
  })

  it('★ 去抖：静默窗口内**不投**，最后一响之后合成一次（同一路径只报一条）', async () => {
    const 根 = tempDir()
    mkdirSync(join(根, 'src'), { recursive: true })
    writeFileSync(join(根, 'src/a.ts'), 'x')
    writeFileSync(join(根, 'src/b.ts'), 'y')
    const 假 = 造假盘面()
    const 集 = new 文件订阅集({ watch: 假.watch, debounceMs: 60 })
    const 甲 = 集.订阅({ root: 根, taskId: 's-1' })
    const 收到: 文件变更[] = []
    甲.on((e) => 收到.push(e))
    // 一次保存 = macOS 给来的一串事件（a 三次、b 一次），逐条转发就是把抖动灌给前端
    假.收到(根, 'src/a.ts')
    await 等(20)
    假.收到(根, 'src/a.ts')
    假.收到(根, 'src/b.ts')
    await 等(20)
    假.收到(根, 'src/a.ts')
    expect(收到, '窗口内一条都不许投').toEqual([])
    await 等(120)
    expect(收到.map((e) => `${e.path}`)).toEqual(['src/a.ts', 'src/b.ts'])
    expect(收到.map((e) => e.seq)).toEqual([1, 2]) // 订阅内单调
  })

  it('★ kind 取**投递那一刻**的磁盘状态：窗口里被删掉 ⇒ unlink（不报 change）', async () => {
    const 根 = tempDir()
    const 假 = 造假盘面()
    const 集 = new 文件订阅集({ watch: 假.watch, debounceMs: 20 })
    const 甲 = 集.订阅({ root: 根, taskId: 's-1' })
    const 收到: 文件变更[] = []
    甲.on((e) => 收到.push(e))
    假.收到(根, '半截.txt')           // 从没存在过（模拟写完就删）
    writeFileSync(join(根, '在.txt'), 'x')
    假.收到(根, '在.txt')
    await 等(80)
    expect(收到.map((e) => [e.path, e.kind])).toEqual([['半截.txt', 'unlink'], ['在.txt', 'change']])
  })

  it('★ 多订阅者同根：**一条 OS 监听扇出**，各带各的 taskId 与 seq，关一个不影响另一个', async () => {
    const 根 = tempDir()
    writeFileSync(join(根, 'a.txt'), 'x')
    const 假 = 造假盘面()
    let 挂过 = 0
    const 数着挂: 起监听 = (root, 收到, 忽略) => { 挂过 += 1; return 假.watch(root, 收到, 忽略) }
    const 集 = new 文件订阅集({ watch: 数着挂, debounceMs: 15 })
    const 甲 = 集.订阅({ root: 根, taskId: 's-1' })
    const 乙 = 集.订阅({ root: 根, taskId: 's-2' })
    const 甲收: 文件变更[] = []
    const 乙收: 文件变更[] = []
    甲.on((e) => 甲收.push(e))
    乙.on((e) => 乙收.push(e))
    expect(挂过, '一个根只挂一条').toBe(1)
    expect(集.根数()).toBe(1)
    假.收到(根, 'a.txt')
    await 等(60)
    expect(甲收.map((e) => [e.taskId, e.seq, e.path])).toEqual([['s-1', 1, 'a.txt']])
    expect(乙收.map((e) => [e.taskId, e.seq, e.path])).toEqual([['s-2', 1, 'a.txt']])
    甲.close()
    假.收到(根, 'b.txt')
    await 等(60)
    expect(甲收, '关掉的收不到新的').toHaveLength(1)
    expect(乙收.map((e) => e.path)).toEqual(['a.txt', 'b.txt'])
    expect(集.根数(), '还有人订着，监听不撤').toBe(1)
    乙.close()
    expect(集.根数(), '最后一个走了 ⇒ 收监听').toBe(0)
    expect(假.根们.get(根)!.关过).toBe(true)
  })

  it('★ 游标是**订阅内**的：重连 = 新订阅 ⇒ 旧游标一律报断档（除了正好等于它的水位）', async () => {
    const 根 = tempDir()
    writeFileSync(join(根, 'a.txt'), 'x')
    const 假 = 造假盘面()
    const 集 = new 文件订阅集({ watch: 假.watch, debounceMs: 10 })
    const 甲 = 集.订阅({ root: 根, taskId: 's-1' })
    假.收到(根, 'a.txt')
    await 等(40)
    const 乙 = 集.订阅({ root: 根, taskId: 's-1' }) // 同一会话重连 = 新订阅，水位从 0 起
    expect(乙.取(3).断档, '拿着上一次的游标来 ⇒ 断档').toBe(true)
    expect(乙.取(0).断档, '从 0 取一条都还没有的新订阅 ⇒ 不算断档（本来就没有）').toBe(false)
    expect(乙.取(0).events).toEqual([])
  })

  it('★ 根隔离：A 根的事件不会漏给订 B 根的人', async () => {
    const 甲根 = tempDir()
    const 乙根 = tempDir()
    writeFileSync(join(甲根, 'a.txt'), 'x')
    writeFileSync(join(乙根, 'b.txt'), 'y')
    const 假 = 造假盘面()
    const 集 = new 文件订阅集({ watch: 假.watch, debounceMs: 15 })
    const 甲 = 集.订阅({ root: 甲根, taskId: 's-1' })
    const 乙 = 集.订阅({ root: 乙根, taskId: 's-2' })
    const 甲收: 文件变更[] = []
    const 乙收: 文件变更[] = []
    甲.on((e) => 甲收.push(e))
    乙.on((e) => 乙收.push(e))
    假.收到(乙根, 'b.txt')
    await 等(60)
    expect(甲收).toEqual([])
    expect(乙收.map((e) => e.path)).toEqual(['b.txt'])
  })

  it('★ 自定义忽略只掐**自己**这一路：甲忽略 docs/，乙照样收得到', async () => {
    const 根 = tempDir()
    mkdirSync(join(根, 'docs'), { recursive: true })
    writeFileSync(join(根, 'docs/x.md'), 'x')
    writeFileSync(join(根, 'src.ts'), 'y')
    const 假 = 造假盘面()
    const 集 = new 文件订阅集({ watch: 假.watch, debounceMs: 15 })
    const 甲 = 集.订阅({ root: 根, taskId: 's-1', ignores: [...缺省忽略, 'docs'] })
    const 乙 = 集.订阅({ root: 根, taskId: 's-2' })
    const 甲收: 文件变更[] = []
    const 乙收: 文件变更[] = []
    甲.on((e) => 甲收.push(e))
    乙.on((e) => 乙收.push(e))
    假.收到(根, 'docs/x.md')
    假.收到(根, 'src.ts')
    await 等(60)
    expect(甲收.map((e) => e.path)).toEqual(['src.ts'])
    expect(乙收.map((e) => e.path)).toEqual(['docs/x.md', 'src.ts'])
  })

  it('★ 取增量：按 seq 续取；起点滑出保留窗口 ⇒ 如实报**断档**（不把够得着的当全量）', async () => {
    const 根 = tempDir()
    writeFileSync(join(根, 'a.txt'), 'x')
    const 假 = 造假盘面()
    const 集 = new 文件订阅集({ watch: 假.watch, debounceMs: 1 })
    const 甲 = 集.订阅({ root: 根, taskId: 's-1' })
    for (let i = 0; i < 520; i += 1) { 假.收到(根, `f${i}.txt`); await 等(2) }
    await 等(40)
    const 全 = 甲.取(0)
    expect(全.断档, '0 已经滑出窗口').toBe(true)
    expect(全.seq).toBe(520)
    const 尾 = 甲.取(518)
    expect(尾.断档).toBe(false)
    expect(尾.events.map((e) => e.seq)).toEqual([519, 520])
    expect(尾.mode).toBe('递归')
    expect(尾.dirs).toBe(1)
  })
})

/**
 * Windows 上跳过「真监听」：本机实测 fs.watch({ recursive: true }) 会对临时目录打出**事件风暴**
 * （单次写入触发数千条 rename），vitest worker 直接被打死（Channel closed）。这是本机盘面/安全软件
 * 与 ReadDirectoryChangesW 的环境差异，不是被测行为；macOS（FSEvents）与 Linux（inotify）上恒跑。
 */
describe.skipIf(process.platform === 'win32')('真实监听（真跑内核，只钉「收得到」）', () => {
  /**
   * 盘面要「武装」需要一点时间（FSEvents 后端实测几十毫秒到几百毫秒），而 `fs.watch` 是**只看之后**
   * 的。所以第一次写入要**重试**——这不是把判据放宽，是别让判据跟武装窗口赛跑（本仓在「探针比事件早」
   * 这类竞态上吃过的亏不止一次）。
   */
  async function 重试直到(数: () => number, 条: number, 动作: (i: number) => void, 上界 = 12): Promise<void> {
    for (let i = 0; 数() < 条 && i < 上界; i += 1) { 动作(i); await 等(150) }
  }

  it('★ 真写盘 → 真收到：新出现 / 改内容 / 删掉，`unlink` 认得出来', async () => {
    const 根 = tempDir()
    const 集 = new 文件订阅集({ watch: 真实监听, debounceMs: 40 })
    const 甲 = 集.订阅({ root: 根, taskId: 's-1' })
    const 收到: 文件变更[] = []
    甲.on((e) => 收到.push(e))
    await 重试直到(() => 收到.length, 1, (i) => writeFileSync(join(根, '新.txt'), `v${i}`))
    await 重试直到(() => 收到.filter((e) => e.kind === 'change').length, 2, (i) => writeFileSync(join(根, '新.txt'), `w${i}`))
    await 重试直到(() => 收到.filter((e) => e.kind === 'unlink').length, 1, () => rmSync(join(根, '新.txt'), { force: true }))
    expect(收到.every((e) => e.path === '新.txt')).toBe(true)
    /**
     * 判据是「**两类都看到过**」，不是「最后一条必须是 unlink」——第一版这么写，在满负载下红过：
     * 删掉之后仍可能飘来一条**上一次写入**的合并事件（去抖窗口里的事件顺序不保证是用户动作的顺序），
     * 于是 `at(-1)` 是 `change`，而磁盘上文件早没了。要钉的是「改内容与删除分得开」，不是「顺序」。
     */
    expect(收到.some((e) => e.kind === 'change'), '改内容报 change').toBe(true)
    expect(收到.some((e) => e.kind === 'unlink'), '删掉报 unlink').toBe(true)
    甲.close()
  })

  it('★ 真盘面也认忽略清单：`node_modules` 里翻天，订阅者一条都收不到（负控：别的一动就收到）', async () => {
    const 根 = tempDir()
    mkdirSync(join(根, 'node_modules/pkg'), { recursive: true })
    const 集 = new 文件订阅集({ watch: 真实监听, debounceMs: 30 })
    const 甲 = 集.订阅({ root: 根, taskId: 's-1' })
    const 收到: 文件变更[] = []
    甲.on((e) => 收到.push(e))
    writeFileSync(join(根, 'node_modules/pkg/a.js'), '1')
    writeFileSync(join(根, 'node_modules/pkg/b.js'), '2')
    await 重试直到(() => 收到.length, 1, (i) => writeFileSync(join(根, '真.ts'), `3-${i}`))
    await 等(150)
    expect(收到.length, '负控：真.ts 一动就收到').toBeGreaterThan(0)
    expect(收到.every((e) => e.path === '真.ts')).toBe(true)
    甲.close()
  })
})
