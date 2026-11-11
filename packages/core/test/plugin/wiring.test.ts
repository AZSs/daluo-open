import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * 结构门：**决策点装配只有一个入口**（`spec/plugin-system.md` 决策 6）。
 *
 * 为什么要有这条门（不是洁癖）：装配漂移在本仓**真实发生过两次**——
 * ①工具面：server 的手写版缺 LSP/MCP 工具、不认 `DALUO_SEARCH_INDEX`、记忆漏 restore `global`
 *   （`packages/core/src/agent/assembly.ts` 的头注记，收口后不可能再漏）；
 * ②决策点面：`createPolicy` / `createGuardianListener` / `applyPostExecuteDiag` 三处各写一遍
 *   （CLI `cli-shared.ts:55,203,243`、server `server.ts:532,540,541,576`、MCP `mcp.ts:48`）。
 * 收口之后改写回手写挂载，判据**必须能红**——所以本文件自带阳性对照（见最后一条）。
 */

const ROOT = process.cwd()
/**
 * **2026-11 拆 `server.ts` 第 23 刀**：web 载体的决策点装配整体搬进了 `tool-assembly.ts`
 * （纯搬运）。受检面跟着实现走——只读 `server.ts` 的话，这段装配搬走就变成假绿
 * （那里再也不会出现这些特征串），所以钉的是**实现搬去的那份文件**。
 */
const CARRIERS = ['packages/cli/src/cli-shared.ts', 'packages/cli/src/mcp.ts', 'packages/server/src/tool-assembly.ts']

/**
 * 工具面的合并同样只该有一份判定（`spec/plugin-tools.md` 决策 4）：撞名检查靠 `mergeTools`，
 * 载体不许自己拼工具表（自己拼就会漏掉撞名判定 ⇒ 插件工具悄悄覆盖内置工具 = 绕过安全面的正门）。
 */
const TOOL_CARRIERS = ['packages/cli/src/cli-shared.ts', 'packages/cli/src/mcp.ts', 'packages/server/src/tool-assembly.ts']

/** 手写挂载的**特征串**：出现即说明这个入口又自己接了一遍决策点面。 */
const HAND_WIRING = ['createPolicy(', 'createGuardianListener(', 'applyPostExecuteDiag(', 'applyDefaultPolicy(']

/** 唯一的正当入口。 */
const SHARED_ENTRY = 'assembleDecisionContext('

/** 纯函数：给定一份源码，返回它里面的手写挂载特征（便于阳性对照直接喂，不必改真文件）。 */
export function handWiringIn(source: string): string[] {
  return HAND_WIRING.filter((needle) => source.includes(needle))
}

describe('决策点装配同源（结构门）', () => {
  it('三个载体都不再手写决策点装配，且都走同一个入口', async () => {
    for (const rel of CARRIERS) {
      const source = await readFile(join(ROOT, rel), 'utf8')
      expect(handWiringIn(source), `${rel} 又自己接了一遍决策点面（应当经 assembleDecisionContext）`).toEqual([])
      expect(source, `${rel} 没有接共用入口`).toContain(SHARED_ENTRY)
    }
  })

  it('★ 三个载体**都不许自己 mergeTools**，且都把内置工具表交给共用入口（R24 起方向翻面）', async () => {
    for (const rel of TOOL_CARRIERS) {
      const source = await readFile(join(ROOT, rel), 'utf8')
      // 反向断言：合并只有一处（在 `assembleDecisionContext` 内）。载体再自己拼一遍 =
      // 又长出"加一个 carrier 就再漏一次"那类 drift
      expect(source, `${rel} 又在自己 mergeTools（合并只该在 assembleDecisionContext 里做一次）`).not.toContain('mergeTools(')
      expect(source, `${rel} 没把内置工具表交给共用入口`).toContain('builtinTools')
    }
  })

  it('阳性对照：这门真的拦得住（拿一段手写挂载的样本喂进去必须命中）', () => {
    expect(handWiringIn("decision.on('tools/execute', createGuardianListener(llm))")).toEqual(['createGuardianListener('])
    expect(handWiringIn('applyDefaultPolicy(decision, cwd)')).toEqual(['applyDefaultPolicy('])
    // 阴性对照：同一个检测器对**正当写法**不报
    expect(handWiringIn('const plugins = await assembleDecisionContext({ cwd, env })')).toEqual([])
  })
})
