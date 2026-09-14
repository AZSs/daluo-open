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
  },
})
