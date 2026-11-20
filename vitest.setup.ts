/**
 * 测试环境隔离（2026-11-20 立规）：**测试绝不能读到开发者真实用户目录里的插件**。
 *
 * 暴露经过：把 popo-channel 插件装进用户 profile（`~/.config/daluo/plugins.ts`）后，server 测试的
 * 装配会加载它并**真建 POPO 长连接**（定时器泄漏 ⇒ `server.test.ts`「客户端断开后定时器归零」间歇红；
 * 还会打真网络）。根因不是插件坏，是测试依赖了机器状态。
 *
 * 做法只做**最小一件事**：把 `DALUO_PLUGINS_FILE` 指向一个空插件配置（`export default []`）。
 * 于是：
 * - 用户级 / cwd 级插件发现被显式配置压过（spec/plugin-system.md 决策 1 的优先级）；
 * - 需要真插件的用例照旧**自己设 env**（它们会覆盖并 afterEach 还原回本文件）；
 * - **不动 HOME / XDG**：本仓大量用例依赖「真实 HOME 语义」（/Users、/tmp 判定、工作区登记等），
 *   全局改 HOME 会造出一批与插件无关的假红（2026-11-20 实测 19 条）。
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll } from 'vitest'

const 目录 = mkdtempSync(join(tmpdir(), 'daluo-vitest-plugins-'))
const 空配置 = join(目录, 'plugins.ts')
writeFileSync(空配置, 'export default []\n')
process.env.DALUO_PLUGINS_FILE = 空配置

afterAll(() => {
  rmSync(目录, { recursive: true, force: true })
})
