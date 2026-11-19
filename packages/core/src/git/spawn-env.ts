/**
 * daluo 跑 git 时用的环境：**摘掉上游（调用方）导出的「仓库定位」变量**。
 *
 * 这些变量决定 git 去**哪个仓库**、读**哪个索引**、往**哪个对象库**写。它们经常是被外层 git 传下来的：
 * `.husky/pre-commit` 这类钩子会拿到 `GIT_INDEX_FILE`（`git commit <路径>` 导出的是**绝对路径**
 * `<仓库>/.git/next-index-<pid>.lock`，不带路径时是相对 `.git/index`），子模块 / 独立工作树里
 * `GIT_DIR`/`GIT_WORK_TREE` 也是常客。而 daluo 的 git 面读的必须是**项目目录自己的那个仓库**
 * ——界面上那个项目、提示词里那一行、变更面板、`git_commit` 的目标，都指的是它。
 *
 * 实测（2026-09-20）：测试套件挂在 pre-commit 下跑时，临时仓库里的 `git add/commit` 因为继承了这个
 * 变量而报 `invalid object 100644 7898192… for 'a.txt'` / `Error building trees`（同一条缝隙先在测试侧露头，
 * 见 `packages/core/test/vitest-setup.ts`）；产品侧同样中招：daluo 从钩子/子模块里被拉起时，
 * 它的 git 面会去读另一个仓库。
 */
import { scrubbedParentEnv } from '../agent/env-scrub.ts'

export const GIT_LOCATION_ENV = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_COMMON_DIR',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_PREFIX',
  'GIT_CEILING_DIRECTORIES',
] as const

/**
 * 给 git 子进程用的 env：先摘掉上面那些，再叠加调用方要加的（如 `GIT_TERMINAL_PROMPT=0`）。
 * 不摘 `GIT_AUTHOR_*`/`GIT_EDITOR`/`GIT_CONFIG_*` 之类：它们不决定「去哪个仓库」，而且可能正是调用方想要的。
 */
export function gitSpawnEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  // **先走与 bash 同一份脱敏**（issue #61）：git 会执行仓库自己的 hooks（`.husky/pre-commit`、
  // `.git/hooks/*`），不可信仓库的 hook 能直接读父进程环境 ⇒ `DALUO_LLM_API_KEY` 等必须在交给
  // git 之前摘掉。`DALUO_BASH_ENV_PASSTHROUGH` 的显式放行语义由 `scrubbedParentEnv` 原样保留。
  const env = scrubbedParentEnv()
  for (const name of GIT_LOCATION_ENV) delete env[name]
  return { ...env, ...extra }
}
