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
