import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

/**
 * 真实冒烟配置（对齐 spec 的「真 key 验收」约定）——`npm run test:smoke`。
 *
 * 只跑 `*.smoke.test.ts`：真 LLM / 真网络 / 真 HTTP，验证整链（不是 mock）。
 * **不挂在 pre-commit**：真实模型有自主性，同一断言会飘（如 workflow 冒烟要求
 * 模型自主选 workflow 工具，实测 3 次过 1 次），当提交硬闸会误拦。
 * 用途 = 验收证据：改完跑一次，通过即记入 TODO（项目既有做法）。
 *
 * 无 .env（CI 未配 key）时 smoke 自带 skipIf 优雅跳过，不会红。
 */
const envPath = fileURLToPath(new URL('.env', import.meta.url))
if (existsSync(envPath)) process.loadEnvFile(envPath)

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.smoke.test.ts'],
    /** 同 `vitest.config.ts`：清掉上游 git 导出的定位变量（冒烟套件里也有 spawn 真 git 的用例）。 */
    setupFiles: ['packages/core/test/vitest-setup.ts'],
  },
})
