import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { configDefaults, defineConfig } from 'vitest/config'

/**
 * 单元/集成测试配置——**pre-commit 用的确定性套件**（`npm test`）。
 *
 * 刻意**排除** `*.smoke.test.ts`：真实 LLM 测试本质非确定（同一断言会随模型
 * 是否自主选某个工具而飘），当「每次提交」的硬闸会随机误拦合法提交。真实冒烟
 * 走独立的 `npm run test:smoke`（见 vitest.smoke.config.ts）。
 *
 * 这里加载 .env 只是为普通测试提供 env（存在才加载，CI/干净 checkout 无 .env 不受影响）。
 */
const envPath = fileURLToPath(new URL('.env', import.meta.url))
if (existsSync(envPath)) process.loadEnvFile(envPath)

/**
 * 测试并发上限（见下方 `maxWorkers` 的长注释）：缺省 **50% 核**，`DALUO_TEST_MAX_WORKERS` 可覆盖。
 *
 * 为什么做成 env 而不是写死：同一个仓库在**两类机器**上跑——闲置的 12 核（想用满）与
 * 被 Codex app / 别的会话 / 文件监听占着的共享机（要用少）。写死任一值都会在另一类场景里吃亏，
 * 而「并发多少」是**运行环境**的属性，不是代码的属性。
 *
 * 非法值 **fail loud**（与 `DALUO_LLM_*` 那批 env 同款口径）：静默回落缺省会把「我以为我设了 100%」
 * 变成「其实一直是 50%」，而这种事只会在下一次负载事故里才暴露。
 */
function readMaxWorkers(): string | number {
  const raw = process.env.DALUO_TEST_MAX_WORKERS?.trim()
  if (raw === undefined || raw === '') return '50%'
  if (/^\d+%$/.test(raw)) return raw
  if (/^\d+$/.test(raw) && Number(raw) > 0) return Number(raw)
  throw new Error(`DALUO_TEST_MAX_WORKERS 非法：${JSON.stringify(raw)}——要百分比（如 100%）或正整数（如 6）`)
}

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts'],
    /**
     * setup 两份，顺序有意义：
     * 1) `vitest.setup.ts`：测试环境隔离（不读开发者真实的 `~/.config/daluo`——装过大罗插件的机器上
     *    否则会把真插件/真凭据带进测试，2026-11-20 实测暴露）；
     * 2) `packages/core/test/vitest-setup.ts`：清掉上游 git 导出的定位变量（见下方原注释）。
     */
    setupFiles: ['./vitest.setup.ts', 'packages/core/test/vitest-setup.ts'],
    exclude: [...configDefaults.exclude, '**/*.smoke.test.ts'],
    /**
     * 单测超时放宽到 30s（默认 5s）。**这不是放松断言，是去负载抖动**：
     * 本套件里有一批「重生」用例（各自起一次 `tsc` 编译器：`api-surface`/`sdk-surface`；
     * 或 spawn 真进程/LSP/MCP：`grep-glob`/`bash-escape`/`lsp-*`），单跑 0.7–4s、
     * 但 `npm run check`（并发 + 机器忙）下曾**三次**撞 5s 默认上限（同一批用例单跑恒绿）。
     * 真被这件事绊过：两轮提交被 pre-commit 钩子拦下（第二次拦的是同文件**另一条**用例）。
     * 闸因负载变红会逼人 `--no-verify`——比没有闸更糟（CLAUDE.md 的原话），故按证据放宽超时；
     * 真正挂死的用例仍会失败（只是晚 25 秒），判定不变。
     */
    testTimeout: 30_000,
    /**
     * **并发上限**：缺省 50% 核（12 核机器 = 6 worker），可用 `DALUO_TEST_MAX_WORKERS` 覆盖
     * （百分比或整数，非法值 fail loud）。
     *
     * 为什么从「用满核」改回 50%（2026-09-22 实测）：本套件的墙钟**由最长文件决定**，用满核的收益很小
     * （当时实测 20.75s → 18.42s，约 11%），而代价是**把机器塞满**——本仓测试大量起真子进程
     * （CLI/server/terminal/bash e2e、各起一次 `tsc` 的 api-surface/sdk-surface…），12 worker × 各自子进程
     * 在**共享机器**上会与 Codex app、编辑器的文件监听、以及别的会话的重脚本叠乘：当次实测 load 冲到 18–28，
     * 全量 vitest 出现**成批** `Test timed out in 30000ms`（同一批用例单跑恒绿，跨 core/cli/server 的无关文件），
     * 提交前两次失败的代价远大于那 2 秒。50% 是「够快且留出余量」的折中：
     * 空闲机器想换回满核就 `DALUO_TEST_MAX_WORKERS=100% npm run check`。
     *
     * 与上面的 30s 超时是一对：并发更低 ⇒ 负载更低 ⇒ 抖动更少（超时保持宽是为了兜未知形态，不是常态依赖）。
     */
    maxWorkers: readMaxWorkers(),
    /**
     * **单文件内** concurrent 用例的并发上限（缺省 vitest 给 5）。
     *
     * 只影响显式写了 `describe.concurrent` 的文件（当前就 `tui-interactive-e2e.test.ts` 一个），
     * 普通文件仍是「文件级并行 + 文件内串行」，所以这个旋钮不会改变其余文件的负载画像。
     * **不写死文件数**：它随测试增长而漂——历史教训正是这里曾写死一个数字，几个月后与实测对不上；
     * 要数字请跑 `npm test` 看输出（研究 P2 末项：注释里不写会漂的计数）。
     *
     * **定 4 而不是更高，是 flake 实测定的**（2026-10-21）：
     * - 5 并发：单文件 40s，全量绿；
     * - 8 并发：单文件 30s，但**在整仓负载下**两次 `npm run check` 各红一条不同的 TUI 用例——
     *   `刀19 /theme`（取到的还是启动日志，没有主题色）与 `刀46 46 列整帧行数`（23 ≠ 24，少画了一行）。
     *   两条单跑都 3/3 绿，重跑全量也绿 ⇒ 不是逻辑错，是「帧还没画完就取帧」：
     *   8 路并发 × 每路一个 TUI 进程 + 一个 mock 进程，与另外 5 个 worker 叠加后把这台机器压过头。
     * - 4 并发：单文件 **5/5 全绿**（51.7–56.8s），只比 8 并发慢 20s 左右。
     *
     * 这个仓库的硬约束是「闸不能因负载变红」——红了就会逼人 `--no-verify`，比没有闸更糟。
     * 所以宁可要 4 并发的 52s，也不要 8 并发 + 偶发红的 30s。要更快就减总负载，不是加并发。
     */
    maxConcurrency: 4,
    /**
     * 清掉上游 git 导出的定位变量（`GIT_INDEX_FILE` 等）。**只有挂在 pre-commit 下才看得出**：
     * `git commit <路径>` / `--only` 导出的是**绝对路径**的临时索引（本仓库的 .git 里那个），
     * 测试 spawn 的 git 一继承就会拿它当临时仓库的索引 ⇒ `invalid object …` / `Error building trees`，
     * 三条判据必红（2026-09-20 实测），而直跑 `npm run check` 恒绿。细节与边界见该文件头部。
     */
  },
})
