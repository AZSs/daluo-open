import { describe, expect, it } from 'vitest'
import { computeWaves, validateWorkflow, runWorkflow, WORKFLOW_MAX_NODES, type WorkflowSpec } from '../../src/agent/workflow/orchestrator.ts'
/** workflow 确定性调度器（spec/workflow.md）：拓扑分波 + 并行 + 失败传播 + 硬闸。 */

const node = (id: string): WorkflowSpec['nodes'][number] => ({ id, task: `task ${id}` })

describe('validateWorkflow', () => {
  it('合法 DAG → ok', () => {
    expect(validateWorkflow({ nodes: [node('a'), node('b')], dependsOn: { b: ['a'] } }).ok).toBe(true)
    expect(validateWorkflow({ nodes: [node('a')], dependsOn: {} }).ok).toBe(true)
  })

  it('重复 node id → error', () => {
    expect(validateWorkflow({ nodes: [node('a'), node('a')], dependsOn: {} })).toMatchObject({ ok: false })
  })

  it('依赖不存在的 node → error', () => {
    expect(validateWorkflow({ nodes: [node('a')], dependsOn: { a: ['x'] } })).toMatchObject({ ok: false })
    expect(validateWorkflow({ nodes: [node('a')], dependsOn: { x: ['a'] } })).toMatchObject({ ok: false })
  })

  it('环 → error（fail loud 不静默）', () => {
    expect(validateWorkflow({ nodes: [node('a'), node('b')], dependsOn: { a: ['b'], b: ['a'] } })).toMatchObject({ ok: false })
    expect(validateWorkflow({ nodes: [node('a')], dependsOn: { a: ['a'] } })).toMatchObject({ ok: false })
  })

  it('空 nodes → error（工具/注册表都拒；直调导出函数同一口径，避免返回「空跑成功」）', () => {
    expect(validateWorkflow({ nodes: [], dependsOn: {} })).toMatchObject({ ok: false })
  })

  it('node id 超长 → error（它要进子会话日志文件名，超 NAME_MAX 会 ENAMETOOLONG）', () => {
    const verdict = validateWorkflow({ nodes: [node('x'.repeat(129))], dependsOn: {} })
    expect(verdict).toMatchObject({ ok: false })
    expect(verdict.ok === false ? verdict.error : '').toContain('超长')
  })

  it('node 数超限 → error', () => {
    const nodes = Array.from({ length: WORKFLOW_MAX_NODES + 1 }, (_, i) => node(`n${i}`))
    expect(validateWorkflow({ nodes, dependsOn: {} })).toMatchObject({ ok: false })
  })

  it('node id 叫 toString / constructor（撞 Object 原型）⇒ 依赖边照常校验为合法 DAG', () => {
    expect(validateWorkflow({ nodes: [node('a'), node('toString')], dependsOn: { toString: ['a'] } }).ok).toBe(true)
    expect(validateWorkflow({ nodes: [node('a'), node('constructor')], dependsOn: { constructor: ['a'] } }).ok).toBe(true)
    // 没声明 dependsOn 的 toString 节点不能被「继承来的函数」当成有环/有依赖
    expect(validateWorkflow({ nodes: [node('toString')], dependsOn: {} }).ok).toBe(true)
  })

  it('node id 为 __proto__ ⇒ fail loud（不静默污染原型、不误报有环）', () => {
    // 模型输入经 JSON.parse 到达时 `__proto__` 是**自有属性**——parseSpec 若用普通对象赋值会撞 setter
    const dependsOn = JSON.parse('{"__proto__":["a"]}') as Record<string, string[]>
    const verdict = validateWorkflow({ nodes: [node('a'), node('__proto__')], dependsOn })
    expect(verdict).toMatchObject({ ok: false })
    expect(verdict.ok === false ? verdict.error : '').toContain('__proto__')
    expect(verdict.ok === false ? verdict.error : '').not.toContain('环')
  })
})

describe('runWorkflow（拓扑 + 并行 + 失败传播）', () => {
  it('无依赖 node 并行执行', async () => {
    const spec = { nodes: [node('a'), node('b'), node('c')], dependsOn: {} }
    let running = 0
    let maxRunning = 0
    const results = await runWorkflow(spec, async (n) => {
      running += 1
      maxRunning = Math.max(maxRunning, running)
      await new Promise((r) => setTimeout(r, 20))
      running -= 1
      return { status: 'completed', result: n.id }
    })
    expect(maxRunning).toBe(3) // 无依赖 → 全并行
    expect(results['a']).toMatchObject({ status: 'completed', result: 'a' })
    expect(results['c']).toMatchObject({ status: 'completed', result: 'c' })
  })

  it('依赖 node 串行（依赖完成后才执行）', async () => {
    const spec = { nodes: [node('a'), node('b'), node('c')], dependsOn: { b: ['a'], c: ['a', 'b'] } }
    const order: string[] = []
    const results = await runWorkflow(spec, async (n) => {
      order.push(n.id)
      return { status: 'completed', result: n.id }
    })
    expect(order[0]).toBe('a') // a 无依赖先跑
    expect(order[1]).toBe('b') // b 依赖 a，a 完成后
    expect(order[2]).toBe('c') // c 依赖 a+b
    expect(results['c']).toMatchObject({ status: 'completed' })
  })

  it('失败传播：依赖失败 → 下游级联 skipped（不 execute，不静默丢弃）', async () => {
    const spec = { nodes: [node('a'), node('b'), node('c')], dependsOn: { b: ['a'], c: ['b'] } }
    const executed: string[] = []
    const results = await runWorkflow(spec, async (n) => {
      executed.push(n.id)
      return n.id === 'a' ? { status: 'failed', result: 'a 失败' } : { status: 'completed', result: n.id }
    })
    expect(executed).toEqual(['a']) // b、c 被 skip，不 execute
    expect(results['b']?.status).toBe('skipped')
    expect(results['c']?.status).toBe('skipped') // 级联 skip
    expect(results['a']?.status).toBe('failed')
  })

  /**
   * ① 原型污染：`results` 是普通对象时，node id 叫 `toString` 会让 `results['toString']` 命中
   * `Object.prototype.toString`（恒真）⇒ 级联 skipped 不进、末位兜底不填、中断收尾不填。
   * 判据必须落在**自有属性**上：结果里真有这个 node，状态是 skipped，而不是被当成「已完成」。
   */
  it('node id 叫 toString：上游失败 ⇒ 它被级联 skipped（自有结果，不被原型函数顶掉）', async () => {
    const spec: WorkflowSpec = { nodes: [node('a'), node('toString')], dependsOn: { toString: ['a'] } }
    const executed: string[] = []
    const results = await runWorkflow(spec, async (n) => {
      executed.push(n.id)
      return { status: 'failed', result: 'a 失败' }
    })
    expect(executed).toEqual(['a'])
    expect(Object.keys(results).sort()).toEqual(['a', 'toString'])
    expect(results['toString']).toMatchObject({ status: 'skipped' })
  })

  it('node id 叫 toString：中断收尾也要把它如实标 skipped', async () => {
    const spec: WorkflowSpec = { nodes: [node('a'), node('toString')], dependsOn: { toString: ['a'] } }
    const 控制器 = new AbortController()
    控制器.abort()
    const results = await runWorkflow(spec, async () => ({ status: 'completed' }), { signal: 控制器.signal })
    expect(Object.keys(results).sort()).toEqual(['a', 'toString'])
    expect(results['toString']).toMatchObject({ status: 'skipped' })
    expect(results['a']).toMatchObject({ status: 'skipped' })
  })

  it('node id 叫 toString：波间门必须评估（不能把它当成已有结果而跳过门）', async () => {
    const spec: WorkflowSpec = { nodes: [node('a'), node('toString')], dependsOn: { toString: ['a'] } }
    const executed: string[] = []
    const gateCalls: string[][] = []
    const results = await runWorkflow(
      spec,
      async (n) => {
        executed.push(n.id)
        return { status: 'completed', result: n.id }
      },
      {
        gate: async ({ nodeIds }) => {
          gateCalls.push([...nodeIds])
          return { ok: false, reason: '门没过' }
        },
      },
    )
    // a 完成、toString 就绪：本批之后还有 node 没跑 ⇒ 门必须评估一次并拦住 toString
    expect(gateCalls.length).toBe(1)
    expect(executed).toEqual(['a'])
    expect(results['toString']).toMatchObject({ status: 'skipped' })
  })

  it('并发上限：一波 > maxConcurrency 时受控', async () => {
    const spec = { nodes: Array.from({ length: 5 }, (_, i) => node(`n${i}`)), dependsOn: {} }
    let running = 0
    let maxRunning = 0
    const results = await runWorkflow(
      spec,
      async () => {
        running += 1
        maxRunning = Math.max(maxRunning, running)
        await new Promise((r) => setTimeout(r, 10))
        running -= 1
        return { status: 'completed' }
      },
      { maxConcurrency: 2 },
    )
    expect(maxRunning).toBe(2) // 受并发上限
    expect(Object.keys(results).length).toBe(5)
  })

  /**
   * ③ barrier 口径（2026-11-29 定案）：**批次 = 本轮派发的整批 node，`Promise.all` 跑完整批才结算**
   * ——不是「谁先完成谁先补位」的滑动窗口。这条是有意选择，不是 bug：
   * ① 波间门/逐波验收需要**确定性边界**（本批 = 波）；
   * ② 按完成时序补位会让「谁和谁同波、门验哪条命令」随调度时序变化，确定性与可重放一起失守。
   * 代价：同批里短 node 的依赖要等长 node 一起结算（实测 `{slow:1, fast:1, c:129}` 那个形态）。
   *
   * 判据用**手动闸**而不是计时：slow 不放手时，只依赖 fast 的 c 一定不能起跑；放手后必须跑到。
   * 若把 `ready.push` 提前到「单条完成即补位」（滑动窗口），本判据会红——这正是它的用途。
   */
  it('③ 同批 barrier：c 只依赖 fast，也要等同批 slow 结算后才派（不按完成时序补位）', async () => {
    const spec: WorkflowSpec = {
      nodes: [node('slow'), node('fast'), node('c')],
      dependsOn: { c: ['fast'] },
    }
    const started: string[] = []
    let 放行slow: () => void = () => {}
    const slow闸 = new Promise<void>((resolve) => { 放行slow = resolve })
    let fast完成: () => void = () => {}
    const fast结算 = new Promise<void>((resolve) => { fast完成 = resolve })

    // 显式并发 2：让「slow + fast 同批」成为写明的测试前提，而不是缺省值（8）的巧合
    const run = runWorkflow(spec, async (n) => {
      started.push(n.id)
      if (n.id === 'slow') await slow闸
      if (n.id === 'fast') fast完成()
      return { status: 'completed', result: n.id }
    }, { maxConcurrency: 2 })

    await fast结算
    // fast 已跑完、c 的就绪条件已满足，但同批 slow 未结算 ⇒ barrier 未过，c 不许起跑。
    // 用「两个宏任务」代替固定 30ms 睡眠：barrier 下 c 永远不会起（不存在慢机假失败）；
    // 若实现退化成完成即补位的滑动窗口，c 会在 fast 结算后的微任务里就起跑，两个宏任务足够抓到。
    await Promise.resolve()
    await new Promise((r) => setTimeout(r, 0))
    expect(started.sort(), 'fast 完成后 c 不许抢跑（barrier）').toEqual(['fast', 'slow'])

    放行slow()
    const results = await run
    expect(started, '本批结算后才派下一批').toContain('c')
    expect(results['c']).toMatchObject({ status: 'completed' })
  })

  it('③ 波间门看到的 nodeIds = 整批（wave 的边界是批次，不是单条完成）', async () => {
    const spec: WorkflowSpec = { nodes: [node('a'), node('b'), node('c')], dependsOn: { c: ['a'] } }
    const 门的批次: string[][] = []
    const results = await runWorkflow(
      spec,
      async (n) => ({ status: 'completed', result: n.id }),
      {
        gate: async ({ wave, nodeIds }) => {
          门的批次.push([...nodeIds])
          expect(wave).toBe(0)
          return { ok: true }
        },
      },
    )
    // 末波不评估门：只有第一波（a+b）之后、c 尚未跑时才评估，nodeIds 是整批
    expect(门的批次).toEqual([['a', 'b']])
    expect(results['a']).toMatchObject({ status: 'completed' })
    expect(results['b']).toMatchObject({ status: 'completed' })
    expect(results['c']).toMatchObject({ status: 'completed' })
  })

  it('unverified（D3）也级联 skipped：下游不基于「未核实」的产出继续', async () => {
    const spec: WorkflowSpec = { nodes: [node('a'), node('b')], dependsOn: { b: ['a'] } }
    const executed: string[] = []
    const results = await runWorkflow(spec, async (n) => {
      executed.push(n.id)
      return { status: 'unverified', result: '取不到证据' } as const
    })
    expect(executed).toEqual(['a'])
    expect(results['a']).toMatchObject({ status: 'unverified' })
    expect(results['b']).toMatchObject({ status: 'skipped' })
  })

  it('execute 抛错 → runWorkflow 抛错（fatal 不溶解，编排层不吞）', async () => {
    const spec = { nodes: [node('a')], dependsOn: {} }
    await expect(
      runWorkflow(spec, async () => {
        throw new Error('execute boom')
      }),
    ).rejects.toThrow('execute boom')
  })

  it('★ fatal 错误携带部分结果：未跑 node 标 skipped「编排致命错误」（供工具补 end）', async () => {
    const spec: WorkflowSpec = { nodes: [node('a'), node('b')], dependsOn: { b: ['a'] } }
    const err = await runWorkflow(spec, async () => { throw new Error('boom') }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(Error)
    expect((err as { partial?: Record<string, { status: string }> }).partial?.['b']).toMatchObject({ status: 'skipped' })
  })

  it('maxConcurrency < 1 → 抛错（不静默全 skip）', async () => {
    const spec = { nodes: [node('a')], dependsOn: {} }
    await expect(runWorkflow(spec, async () => ({ status: 'completed' }), { maxConcurrency: 0 })).rejects.toThrow('maxConcurrency')
  })

  it('maxConcurrency 为 NaN / 小数 → 抛错（否则「一条都不派」会伪装成成功收尾）', async () => {
    const spec = { nodes: [node('a')], dependsOn: {} }
    await expect(runWorkflow(spec, async () => ({ status: 'completed' }), { maxConcurrency: Number.NaN })).rejects.toThrow('maxConcurrency')
    await expect(runWorkflow(spec, async () => ({ status: 'completed' }), { maxConcurrency: 1.5 })).rejects.toThrow('maxConcurrency')
  })
})


describe('写集冲突自动加边（S7）', () => {
  const withWrites = (id: string, writes: string[]): WorkflowSpec['nodes'][number] => ({ id, task: `task ${id}`, writes })

  function 加边(spec: WorkflowSpec): Record<string, string[]> {
    const v = validateWorkflow(spec)
    expect(v.ok, v.ok ? '' : v.error).toBe(true)
    return v.ok ? v.spec.dependsOn : {}
  }

  it('同一文件且无既有依赖 ⇒ 后声明者多一条指向前者的边', () => {
    const deps = 加边({ nodes: [withWrites('a', ['src/a.ts']), withWrites('b', ['src/a.ts'])], dependsOn: {} })
    expect(deps['b']).toEqual(['a'])
  })

  it('目录 glob 与文件路径能判相交（src/router/** vs src/router/index.ts）', () => {
    const deps = 加边({ nodes: [withWrites('a', ['src/router/**']), withWrites('b', ['src/router/index.ts'])], dependsOn: {} })
    expect(deps['b']).toEqual(['a'])
  })

  it('★ 根锚定 ** 与目录字面量也要判相交（adv-s7f 的两个漏判）', () => {
    const 根glob = 加边({ nodes: [withWrites('a', ['**/*.ts']), withWrites('b', ['src/**'])], dependsOn: {} })
    expect(根glob['b']).toEqual(['a'])
    const 目录 = 加边({ nodes: [withWrites('a', ['src']), withWrites('b', ['src/a.ts'])], dependsOn: {} })
    expect(目录['b']).toEqual(['a'])
    const 目录glob = 加边({ nodes: [withWrites('a', ['src/**']), withWrites('b', ['src'])], dependsOn: {} })
    expect(目录glob['b']).toEqual(['a'])
  })

  it('不相交的写集不加边', () => {
    const deps = 加边({ nodes: [withWrites('a', ['src/a.ts']), withWrites('b', ['src/b.ts'])], dependsOn: {} })
    expect(deps['b']).toBeUndefined()
  })

  it('已有依赖关系（任一方向可达）⇒ 不重复加、也不加反向边', () => {
    const 正向 = 加边({
      nodes: [withWrites('a', ['x.ts']), withWrites('b', ['x.ts'])],
      dependsOn: { b: ['a'] },
    })
    expect(正向['b']).toEqual(['a'])
    const 反向 = 加边({
      nodes: [withWrites('a', ['x.ts']), withWrites('b', ['x.ts'])],
      dependsOn: { a: ['b'] },
    })
    expect(反向['a']).toEqual(['b'])
    expect(反向['b']).toBeUndefined()
  })

  it('幂等：对加边后的图再校验，dependsOn 不变', () => {
    const 一次 = 加边({ nodes: [withWrites('a', ['x/**']), withWrites('b', ['x/y.ts'])], dependsOn: {} })
    const 二次 = 加边({ nodes: [withWrites('a', ['x/**']), withWrites('b', ['x/y.ts'])], dependsOn: 一次 })
    expect(二次).toEqual(一次)
  })

  it('没声明 writes 的 node 不参与自动加边（未知写集不猜）', () => {
    const deps = 加边({ nodes: [withWrites('a', ['x.ts']), node('b')], dependsOn: {} })
    expect(deps['b']).toBeUndefined()
  })
})


describe('波次计划（S12：computeWaves 与调度/门同构）', () => {
  it('3 个独立 node + 并发 2 ⇒ waves [[a,b],[c]]（按声明序切批）', () => {
    const spec: WorkflowSpec = { nodes: [node('a'), node('b'), node('c')], dependsOn: {} }
    expect(computeWaves(spec, 2)).toEqual([['a', 'b'], ['c']])
  })

  it('★ 写集自动边改变波次（最终图，不是模型原始 dependsOn）', () => {
    const spec: WorkflowSpec = {
      nodes: [{ id: 'a', task: 't', writes: ['x.ts'] }, { id: 'b', task: 't', writes: ['x.ts'] }],
      dependsOn: {},
    }
    expect(computeWaves(spec, 8)).toEqual([['a'], ['b']])
  })

  it('★ diamond + 并发 1：waves 与真实门序列逐波一致（不只零依赖图）', async () => {
    const spec: WorkflowSpec = {
      nodes: [node('a'), node('b'), node('c'), node('d')],
      dependsOn: { b: ['a'], c: ['a'], d: ['b', 'c'] },
    }
    const waves = computeWaves(spec, 1)
    expect(waves).toEqual([['a'], ['b'], ['c'], ['d']])
    const 门的批次: string[][] = []
    await runWorkflow(spec, async (n) => ({ status: 'completed', result: n.id }), {
      maxConcurrency: 1,
      gate: async ({ nodeIds }) => { 门的批次.push([...nodeIds]); return { ok: true } },
    })
    expect(门的批次).toEqual(waves.slice(0, -1))
  })

  it('★ waves 与波间门逐波一致（末波不评门）', async () => {
    const spec: WorkflowSpec = { nodes: [node('a'), node('b'), node('c')], dependsOn: {} }
    const waves = computeWaves(spec, 2)
    const 门的批次: string[][] = []
    await runWorkflow(spec, async (n) => ({ status: 'completed', result: n.id }), {
      maxConcurrency: 2,
      gate: async ({ nodeIds }) => { 门的批次.push([...nodeIds]); return { ok: true } },
    })
    expect(门的批次).toEqual(waves.slice(0, -1))
  })
})


describe('断点续跑（S13）', () => {
  it('★ resumeFrom 里 completed 的 a 不重跑；b 拿到 a 的产出（upstream 非空）', async () => {
    const spec: WorkflowSpec = { nodes: [node('a'), node('b')], dependsOn: { b: ['a'] } }
    const executed: string[] = []
    const upstreamSeen: Record<string, Readonly<Record<string, string>>> = {}
    const results = await runWorkflow(
      spec,
      async (n, { upstream }) => {
        executed.push(n.id)
        upstreamSeen[n.id] = upstream
        return { status: 'completed', result: 'B-result' }
      },
      { resumeFrom: { a: { status: 'completed', result: 'A-result' } } },
    )
    expect(executed, 'a 已完成，不重跑').toEqual(['b'])
    expect(upstreamSeen['b']?.['a'], 'a 的产出仍喂下游').toBe('A-result')
    expect(results['a']).toMatchObject({ status: 'completed', result: 'A-result' })
    expect(results['b']).toMatchObject({ status: 'completed', result: 'B-result' })
  })

  it('★ resume 集必须向下闭合：只 resume b 却漏了上游 a ⇒ b 被忽略、重跑', async () => {
    const spec: WorkflowSpec = { nodes: [node('a'), node('b')], dependsOn: { b: ['a'] } }
    const executed: string[] = []
    const results = await runWorkflow(spec, async (n) => {
      executed.push(n.id)
      return { status: 'completed', result: `${n.id}-new` }
    }, { resumeFrom: { b: { status: 'completed', result: 'B-old' } } })
    expect(executed).toEqual(['a', 'b'])
    expect(results['b']).toMatchObject({ status: 'completed', result: 'b-new' })
  })

  it('★ completed 但没有 result ⇒ 不 resume（否则下游 upstream 饿死）', async () => {
    const spec: WorkflowSpec = { nodes: [node('a')], dependsOn: {} }
    const executed: string[] = []
    await runWorkflow(spec, async (n) => {
      executed.push(n.id)
      return { status: 'completed', result: 'fresh' }
    }, { resumeFrom: { a: { status: 'completed' } } })
    expect(executed).toEqual(['a'])
  })

  it('resumeFrom 里非 completed 的条目被忽略（重跑）', async () => {
    const spec: WorkflowSpec = { nodes: [node('a')], dependsOn: {} }
    const executed: string[] = []
    const results = await runWorkflow(spec, async (n) => {
      executed.push(n.id)
      return { status: 'completed', result: 'fresh' }
    }, { resumeFrom: { a: { status: 'failed', result: '旧失败' } } })
    expect(executed).toEqual(['a'])
    expect(results['a']).toMatchObject({ status: 'completed', result: 'fresh' })
  })
})
