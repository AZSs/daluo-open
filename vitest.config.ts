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

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts'],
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
     * 用满核：本套件的**墙钟由最长文件决定**（单文件内的用例只能串行）。
     * 实测 12 核机器上 20.75s → 18.42s；下面 team-service 拆分后再降一截。
     * 注意与上面的 30s 超时是一对：并发更高 ⇒ 负载更高，故超时留得宽（不是放松断言，是去负载抖动）。
     */
    maxWorkers: '100%',
    /**
     * 清掉上游 git 导出的定位变量（`GIT_INDEX_FILE` 等）。**只有挂在 pre-commit 下才看得出**：
     * `git commit <路径>` / `--only` 导出的是**绝对路径**的临时索引（本仓库的 .git 里那个），
     * 测试 spawn 的 git 一继承就会拿它当临时仓库的索引 ⇒ `invalid object …` / `Error building trees`，
     * 三条判据必红（2026-09-20 实测），而直跑 `npm run check` 恒绿。细节与边界见该文件头部。
     */
    setupFiles: ['packages/core/test/vitest-setup.ts'],
  },
})
