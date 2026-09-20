/**
 * 套件级 setup（两个 vitest 配置都挂它）：**清掉上游 git 导给我们的定位变量**。
 *
 * 这个套件挂在 pre-commit 上（`.husky/pre-commit` = `npm run check`），而 git 会把自身的定位变量
 * 导出给钩子：不带路径的 `git commit` 导出**相对** `.git/index`（在临时仓库里被解析成临时仓库自己的，
 * 恰好无害），而 `git commit <路径>`（含 `--only`）导出的是**绝对路径**——
 * `<本仓库>/.git/next-index-<pid>.lock`。测试里 spawn 的 git（`git/facts.test.ts`、
 * `agent/git-status-seam.test.ts`、`server/test/git.test.ts`，以及产品路径 `readGitFacts` /
 * `git_commit`）全都继承它 ⇒ 临时仓库里的 `git add/commit` 读写的其实是**本仓库的索引**，
 * 对象却写进临时仓库 ⇒ `error: invalid object 100644 7898192… for 'a.txt'` / `Error building trees`。
 *
 * 实测（2026-09-20 本机）：`GIT_INDEX_FILE=<绝对路径> npx vitest run packages/core/test/git/facts.test.ts
 * packages/core/test/agent/git-commit.test.ts` ⇒ 3 条判据必红，与「`git commit <路径>` 被钩子拦下」
 * 那次的三条逐条相同；直跑 `npm run check` 恒绿——**只在不带路径的提交下才碰巧是绿的**。
 * 真实后果不止红：用相对 `.git/index` 跑全量时实测**本仓索引被测试重写过**（md5 变了），
 * 也就是说这层隔离本来就是假的。
 *
 * 边界（如实记）：产品侧由 `core/src/git/spawn-env.ts` 的 `gitSpawnEnv()` 负责同一件事（`readGitFacts` /
 * `git_commit` 都走它）；**清单只有那一份**，这里 import 过来用。不含 `GIT_EDITOR=:` /
 * `GIT_CONFIG_PARAMETERS` / `GIT_AUTHOR_*`：它们不决定「索引/对象/工作树在哪」，
 * 而临时仓库自己会设 `user.email`。
 */
import { GIT_LOCATION_ENV } from '../src/git/spawn-env.ts'

for (const name of GIT_LOCATION_ENV) delete process.env[name]
