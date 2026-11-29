import { describe, expect, it } from 'vitest'
import { validateWorkflow, runWorkflow, WORKFLOW_MAX_NODES, type WorkflowSpec } from '../../src/agent/workflow/orchestrator.ts'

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

  it('node 数超限 → error', () => {
    const nodes = Array.from({ length: WORKFLOW_MAX_NODES + 1 }, (_, i) => node(`n${i}`))
    expect(validateWorkflow({ nodes, dependsOn: {} })).toMatchObject({ ok: false })
  })

  it('node id 叫 toString / constructor（撞 Object 原型）⇒ 依赖边照常校验为合法 DAG', () => {
    expect(validateWorkflow({ nodes: [node('a'), node('toString')], dependsOn: { toString: ['a'] } })).toEqual({ ok: true })
    expect(validateWorkflow({ nodes: [node('a'), node('constructor')], dependsOn: { constructor: ['a'] } })).toEqual({ ok: true })
    // 没声明 dependsOn 的 toString 节点不能被「继承来的函数」当成有环/有依赖
    expect(validateWorkflow({ nodes: [node('toString')], dependsOn: {} })).toEqual({ ok: true })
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

  it('execute 抛错 → runWorkflow 抛错（fatal 不溶解，编排层不吞）', async () => {
    const spec = { nodes: [node('a')], dependsOn: {} }
    await expect(
      runWorkflow(spec, async () => {
        throw new Error('execute boom')
      }),
    ).rejects.toThrow('execute boom')
  })

  it('maxConcurrency < 1 → 抛错（不静默全 skip）', async () => {
    const spec = { nodes: [node('a')], dependsOn: {} }
    await expect(runWorkflow(spec, async () => ({ status: 'completed' }), { maxConcurrency: 0 })).rejects.toThrow('maxConcurrency')
  })
})
