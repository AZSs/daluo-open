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
  },
})
