/**
 * 跑评测用例集（`G8-16`，spec/eval-harness.md）。
 *
 * 为什么是一个脚本而不是 vitest 里的一个测试文件：这条面要能**当回归基线用** —— 改完一件事，跑它，
 * 看 transcript/usage 有没有变；报告要能贴给人看（表），也要能喂给机器（`--json`）。
 * 而 `npm test` 那条路只回答「断言过不过」，不回答「这次跑出来的 transcript 长什么样」。
 *
 * 用法：
 *   node scripts/run-evals.ts --suite eval/suites/core                 # 脚本模式（离线、可复现）
 *   node scripts/run-evals.ts --suite eval/suites/core --json
 *   node scripts/run-evals.ts --suite eval/suites/real --real          # 真模型（本地 spawn `daluo run`）
 *   node scripts/run-evals.ts --suite eval/suites/real --real --ssh ubuntu@1.2.3.4 --env-file ~/.eval.env
 *   node scripts/run-evals.ts --suite eval/suites/memory --real --ablate  # 消融：同一批任务跑两遍，只差自动召回
 *
 * `--real` 是**进程外**真跑：spawn `daluo run`（本地）或 SSH 到另一台机器（`--ssh`）——
 * 与用户摸到的产品同一个装配。判据（`eval/suites/*.json`）永远留在本地，远端只有工作目录的副本。
 *
 * `--ablate`（`G4-56`）把每条用例跑两遍，只差**一个开关**，按「开过关不过」判分辨力：
 * `DALUO_AUTO_RECALL=1` / `=0` 比「注不注入」。关组**不铺记忆库**，否则 `recall` 工具还能把
 * 同一份记忆取回来，对照组不成立。
 * **必须配 `--real`**：脚本模式的 runner 由 harness 自己装配、不装 `autoRecall`、也不走
 * `restoreMemoryStores`，在那里关开关是关一个不存在的东西（见 `eval/harness.ts`）。
 *
 * 退出码：`0` 全过 / `1` 有用例失败（消融下：有用例坏、反向、污染或开关失效）/ `2` 闸门自身失效
 * （用例集读不出来 / 一条用例都没有 / `--real` 却连不上 provider；消融下：**一条有分辨力的都没有** ——
 * 那不是「差异为零」，是这台仪器测不出东西）。
 *
 * 消融下 `漏召回` / `未取用` **不算失败**（不进 `1`）：它们是读数 —— 前者是召回器没选中那条记忆，
 * 后者是常驻索引已经列出了它、模型没顺着去取。都不是「用例写错了」。见 `eval/ablate.ts` 的 `分辨力` 说明。
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { 跑用例集, 跑用例, type 用例结果 } from './eval/harness.ts'
import { 本地执行器, SSH执行器, type 执行器 } from './eval/executor.ts'
import { 读用例集 } from './eval/case.ts'
import { 判分辨力, 汇总消融, 结论, 拼注入面, 没跑起来, 取消融维度, 消融维度们, type 判定, type 注入面, type 消融维度 } from './eval/ablate.ts'
import { buildArchive } from './eval/archive.ts'
import { render缓存行 } from './eval/cache-report.ts'

const 参数s = process.argv.slice(2)
const 取值 = (名: string): string | undefined => {
  const i = 参数s.indexOf(名)
  return i >= 0 ? 参数s[i + 1] : undefined
}

/** 真模式缺不得的三个键（`EnvSchema` 里同样是必填——这里先判，好给人话而不是一串 zod 报错）。 */
const 真模式必需键 = ['DALUO_LLM_BASE_URL', 'DALUO_LLM_API_KEY', 'DALUO_LLM_MODEL'] as const

/**
 * 本地真跑能不能起来：要么 env 三个键齐，要么有 `~/.config/daluo/config.json`
 * （产品自己的凭证落点 —— `daluo run` 会读它，这里是提前给人话，不是自己解析）。
 */
function 本地配置就绪(): boolean {
  if (真模式必需键.every((k) => (process.env[k] ?? '') !== '')) return true
  return existsSync(join(homedir(), '.config', 'daluo', 'config.json'))
}

/**
 * 消融：每条用例跑两遍（自动召回 开 / 关），只比这条任务**自己的**判据过不过（`G4-56`）。
 *
 * 两处刻意的选择：
 * - **按用例交替**（同一条任务先开后关），而不是「整套跑两遍」：后者会让先跑的那组独占
 *   机器回暖 / provider 缓存的状态，而那个偏差与开关无关。交替把它压进一条任务内部。
 * - A 组**显式**设 `=1` 而不是留空：留空就把「缺省是开」这个事实藏进代码，哪天默认翻面，
 *   两组会静默变成都关 —— 而报告上看起来仍是一次成功的消融。
 *
 * 未抵消的偏差（如实写在报告里）：所有用例都是「先开后关」，所以「后跑占便宜 / 吃亏」
 * 这类漂移会系统性地算进「关」那一组。要抵消得跑反向一遍，成本翻倍 —— 先不做，但要说出来。
 */
async function 跑消融(套件目录: string, 执行器实例: 执行器, 要JSON: boolean, 维度: 消融维度): Promise<void> {
  let 集
  try {
    集 = 读用例集(套件目录)
  } catch (error) {
    console.error(`✗ eval --ablate：用例集读不出来 —— ${error instanceof Error ? error.message : String(error)}`)
    process.exit(2)
  }
  const 条s: { name: string; 开: 用例结果; 关: 用例结果; 注入面?: 注入面; 判定: 判定 }[] = []
  for (const 用例 of 集.用例s) {
    if (!要JSON) process.stderr.write(`  … ${用例.name}（开 / 关 各一遍）\n`)
    const 开 = await 跑用例(用例, { 执行器: 执行器实例, 额外env: 维度.开 })
    // 关组连记忆库都不铺：只关自动注入的话，`recall` 工具仍能把同一份记忆取回来（见
    // `跑用例选项.不带记忆库` 的实测证据）—— 那样的「关组」不是对照组。
    const 关 = await 跑用例(用例, {
      执行器: 执行器实例,
      额外env: 维度.关,
      ...(维度.关组不铺记忆库 ? { 不带记忆库: true } : {}),
    })
    /**
     * 有一组**根本没跑起来**就立刻停：消融的每个读数都是「过 / 不过」的差，而一次都没答过的
     * 那一组在报告里跟「答错了」长得一样 —— 会被读成 `坏` 或 `漏召回`，都是假读数。
     * 不能等整套跑完再说：这类故障（余额 / 鉴权 / 网络）会让后面每条都同样失败，
     * 继续跑只是把同一笔错误重复记进表里，还白花钱。
     */
    const 没跑 = 没跑起来(开, 关)
    if (没跑 !== undefined) {
      console.error(`✗ eval --ablate：「${用例.name}」${没跑}`)
      console.error('  消融读数作废：一次请求都没成功的一组，会被读成「模型做不对」。先修环境（凭证 / 余额 / 网络）再重跑这一批。')
      process.exit(1)
    }
    // 两边都读到日志才算「有账」；缺一边就退回旧的三布尔判定，不拿缺账当「没注入」。
    const 注入读数 = 拼注入面(开, 关, 用例)
    const 判定 = 判分辨力(开.ok, 关.ok, 关.读过的记忆文件 === true, 注入读数)
    条s.push({ name: 用例.name, 开, 关, ...(注入读数 !== undefined ? { 注入面: 注入读数 } : {}), 判定 })
    if (!要JSON) process.stderr.write(`    ${开.ok ? '✓' : '✗'} 开 / ${关.ok ? '✓' : '✗'} 关 ⇒ ${判定.分辨力}\n`)
  }
  const 汇 = 汇总消融(条s.map((x) => x.判定.分辨力))
  if (要JSON) {
    console.log(JSON.stringify({
      suite: 集.name,
      模式: 'ablate',
      执行器: 执行器实例.名称,
      开关: `${维度.名}（${Object.keys(维度.开).join(',')}=1 / =0）`,
      汇总: 汇,
      用例: 条s.map((x) => ({
        name: x.name, 开: x.开.ok, 关: x.关.ok, 分辨力: x.判定.分辨力, 说明: x.判定.说明,
        关组读过记忆: x.关.读过的记忆文件 === true,
        注入: x.注入面 ?? null,
        失败: { 开: x.开.失败, 关: x.关.失败 },
      })),
    }, null, 2))
  } else {
    // 注入面是这一批新加的读数：`无` 和 `开关失效` 在报告上长得一样（都注入了），只有这行能分开。
    const 描述注入 = (keys: readonly string[]): string =>
      keys.length === 0 ? '无' : `${keys.length} 条（${[...new Set(keys)].join(', ')}）`
    console.log(`消融用例集：${集.name}（${条s.length} 条 × 2 组）`)
    console.log(`执行器：${执行器实例.名称}`)
    console.log(`开关：${维度.名}=1 / =0（同一条任务先跑开、再跑关；顺序未反向抵消，见脚本头）`)
    console.log(`关组形态：${维度.关组说明}`)
    console.log('')
    for (const x of 条s) {
      console.log(`- 开${x.开.ok ? '过' : '失败'} / 关${x.关.ok ? '过' : '失败'} ⇒ ${x.判定.分辨力}  ${x.name}`)
      console.log(`      ${x.判定.说明}`)
      if (x.注入面 !== undefined) {
        console.log(`      注入：开组 ${描述注入(x.注入面.开组注入)} / 关组 ${描述注入(x.注入面.关组注入)}` +
          `${x.注入面.期望注入 !== undefined ? `；这条靠「${x.注入面.期望注入}」才做对` : ''}`)
        // 索引单独一行：正文一条都没注入而开组照样过时，只有这行能说清「绿是哪来的」
        // （`memory-index` 是 2026-11-12 的常驻目录，一行一条 key、不要 query）。
        if (x.注入面.开组索引 !== undefined) {
          console.log(`      索引：开组 ${描述注入(x.注入面.开组索引)}`)
        }
      } else {
        console.log('      注入：这一轮没读到日志（缺账，判定已退回「只看过不过」）')
      }
      for (const f of x.开.失败) console.log(`      开组✗ ${f}`)
      for (const f of x.关.失败) console.log(`      关组✗ ${f}`)
    }
    console.log('')
    console.log(结论(汇))
  }
  process.exit(汇.退出码)
}

async function main(): Promise<void> {
  const 套件目录 = resolve(取值('--suite') ?? 'eval/suites/core')
  const 要JSON = 参数s.includes('--json')
  const 要真 = 参数s.includes('--real')
  const ssh主机 = 取值('--ssh')
  if (!existsSync(套件目录)) {
    console.error(`✗ eval：用例集目录不存在：${套件目录}（用 --suite 指一个目录）`)
    process.exit(2)
  }
  let 执行器: 执行器 | undefined
  if (要真) {
    if (ssh主机 !== undefined) {
      const 环境文件 = 取值('--env-file')
      if (环境文件 === undefined) {
        console.error('✗ eval --real --ssh：还要给 --env-file <本地 env 文件>（远端要 LLM 凭证，而 ~/.config/daluo 只在本机）')
        process.exit(2)
      }
      if (!existsSync(环境文件)) {
        console.error(`✗ eval --real --ssh：env 文件不存在：${环境文件}`)
        process.exit(2)
      }
      执行器 = SSH执行器({
        主机: ssh主机,
        二进制: 取值('--daluo') ?? 'daluo',
        环境文件: resolve(环境文件),
        ...(取值('--remote-root') !== undefined ? { 远端根: 取值('--remote-root') as string } : {}),
      })
    } else {
      const 命令 = 取值('--daluo')
      执行器 = 本地执行器(命令 !== undefined ? { 命令: [命令] } : {})
      if (!本地配置就绪()) {
        console.error('✗ eval --real：本机没有 LLM 凭证 —— 要么给 DALUO_LLM_BASE_URL / _API_KEY / _MODEL，要么跑 `daluo` 配一次（写到 ~/.config/daluo/config.json）')
        process.exit(2)
      }
    }
  }
  let 报告
  if (参数s.includes('--ablate')) {
    const 维度名 = 取值('--ablate-knob') ?? 'auto-recall'
    const 维度 = 取消融维度(维度名)
    if (维度 === undefined) {
      console.error(`✗ eval --ablate-knob：不认识「${维度名}」（可选：${Object.keys(消融维度们).join(' / ')}）。` +
        '拼错的维度会让两组跑出一样的结果，而报告看起来完全正常 —— 所以在入口就红。')
      process.exit(2)
    }
    /**
     * 脚本模式下 `--ablate` 是**关一个不存在的东西**：脚本模式的 runner 由 harness 自己装配，
     * 也不装 `autoRecall`（那是 CLI/server 的装配点），所以两组必然一模一样 ——
     * 然后被读成「注入没用」。
     * 这种「写了却不生效」是本仓最贵的失败形态，所以在入口就红。
     */
    if (执行器 === undefined) {
      console.error(`✗ eval --ablate：消融比的是「${维度.名}开 / 关」，而脚本模式的 runner 由 harness 自己装配、不装这套装配 —— 在那里关它等于关一个不存在的东西。请加 --real。`)
      process.exit(2)
    }
    await 跑消融(套件目录, 执行器, 要JSON, 维度)
    return
  }
  try {
    报告 = await 跑用例集(套件目录, {
      ...(执行器 !== undefined ? { 执行器 } : {}),
      ...(要JSON ? {} : { on结果: (r) => process.stderr.write(`  ${r.ok ? '✓' : '✗'} ${r.name}\n`) }),
    })
  } catch (error) {
    console.error(`✗ eval：用例集跑不起来（装载阶段就出错）——${error instanceof Error ? error.message : String(error)}`)
    process.exit(2)
  }
  /**
   * **基准归档**（`P1-o`，spec/eval-harness.md 演进）：`--archive <path>` 把这次结果落成
   * 「可复算的成绩单」——口径字段（模型/试次/超时）缺一不可；缺了就**拒绝写**（不产出不可复算的归档）。
   */
  const 归档路径 = 取值('--archive')
  if (归档路径 !== undefined) {
    const 归档模型 = 执行器 === undefined ? 'scripted' : (取值('--model') ?? process.env.DALUO_LLM_MODEL ?? '').trim()
    if (归档模型 === '') {
      console.error('✗ eval --archive：真模式必须给 --model 或 DALUO_LLM_MODEL —— 成绩单不写跑在哪个模型上没有意义')
      process.exit(2)
    }
    const 试次 = Number(取值('--trials') ?? '1')
    if (!Number.isInteger(试次) || 试次 < 1) {
      console.error(`✗ eval --archive：--trials 须为 ≥1 的整数（收到 ${取值('--trials') ?? ''}）`)
      process.exit(2)
    }
    const 超时 = Number(取值('--timeout-ms') ?? '0')
    if (!Number.isFinite(超时) || 超时 < 0) {
      console.error('✗ eval --archive：--timeout-ms 须为 ≥0 的毫秒数（0 = 未设超时，也要显式写）')
      process.exit(2)
    }
    const 归档 = buildArchive({
      suite: 报告.suite,
      model: 归档模型,
      trials: 试次,
      timeoutMs: 超时,
      results: 报告.结果s.map((r) => ({ case: r.name, ok: r.ok, cache: r.cache })),
      cache: 报告.缓存汇总,
    })
    mkdirSync(dirname(resolve(归档路径)), { recursive: true })
    writeFileSync(归档路径, `${JSON.stringify(归档, null, 2)}\n`, 'utf8')
    console.error(`已归档基准结果：${归档路径}（model=${归档模型} trials=${试次} timeoutMs=${超时}）`)
  }
  if (要JSON) {
    // stdout 只出 JSON（非交互 stdout 卫生，spec/cli-stdout-guard.md 的同一条纪律）
    console.log(JSON.stringify({ ...报告, 执行器: 执行器?.名称 ?? '进程内（脚本化模型）' }, null, 2))
  } else {
    const 行 = (s: string): void => console.log(s)
    行(`评测用例集：${报告.suite}（${报告.结果s.length} 条）`)
    行(`执行器：${执行器?.名称 ?? '进程内（脚本化模型）'}`)
    for (const r of 报告.结果s) {
      行(`- ${r.ok ? '过' : '失败'}  ${r.name}`)
      行(`      usage：requests ${r.usage.requests}（有账 ${r.usage.withUsage}）/ prompt ${r.usage.promptTokens} / completion ${r.usage.completionTokens}` +
        `${r.usage.cachedTokens !== undefined ? ` / cached ${r.usage.cachedTokens}` : ''}；提示规模 ${r.提示规模} token` +
        // 产品自评与用例判据是两件事：`daluo run` 退非 0（如 verification-missing）不判红 ——
        // 但要把这个数摆出来，否则「产品说没完成、用例说完成了」这件事没人看得见。
        `${r.退出码 !== undefined ? `；daluo 退出码 ${r.退出码}${r.退出码 === 0 ? '' : '（产品自评未完成，不参与判过）'}` : ''}`)
      for (const f of r.失败) 行(`      ✗ ${f}`)
      行(`      cache：prompt ${r.cache.promptTokens} / cached ${r.cache.cachedTokens ?? '(无账)'}`
        + ` / 命中率 ${r.cache.hitRatePercent !== undefined ? `${r.cache.hitRatePercent}%` : '(无稳态账)'}`
        + `（稳态 ${r.cache.steadyObservations} 轮；缺账 ${r.cache.missingCachedRounds} 轮；首冷${r.cache.coldExcluded === 1 ? '已排' : '未排'}）`)
    }
    行(`合计：过 ${报告.passed} / 失败 ${报告.failed}`)
    行(render缓存行(报告.缓存汇总))
  }
  process.exit(报告.failed === 0 ? 0 : 1)
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main()
}
