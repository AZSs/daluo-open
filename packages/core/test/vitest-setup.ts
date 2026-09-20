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
 * 边界（如实记）：**产品侧没清**——`readGitFacts` / `git_commit` 仍继承进程 env（只有用户真把
 * `GIT_DIR` 之类指向别处时才与现状有区别，那是另一片的事）。这里只管测试：测试用的仓库只能由
 * 测试自己决定。不含 `GIT_EDITOR=:` / `GIT_CONFIG_PARAMETERS` / `GIT_AUTHOR_*`：它们不决定
 * 「索引/对象/工作树在哪」，而临时仓库自己会设 `user.email`。
 */
const FOREIGN_GIT_ENV = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_COMMON_DIR',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_PREFIX',
  'GIT_CEILING_DIRECTORIES',
]

for (const name of FOREIGN_GIT_ENV) delete process.env[name]
