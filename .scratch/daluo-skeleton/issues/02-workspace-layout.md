# 02 · monorepo 布局与依赖契约

Type: grilling
Status: resolved
Blocked by: 01

## Question

钉死 npm workspaces monorepo 的精确形状（用户已选 npm workspaces；参考 01 报告的事实来定细节，禁止照搬前代结构）：

- **workspaces 成员与放置**：顶层 `cordis/` `cosmokit/` 是保留为 workspace 成员，还是收进 `packages/`？内核包（`@daluo/core`? 命名待定）放 `packages/<slug>`？根 package.json 是否 `private: true`？
- **根 scripts 契约**：根 test/typecheck/check 如何委托全 workspace（sirius-base 式 `-w` 委托 vs 别的）；三包各自脚本。
- **依赖解析**：fork 改名 `@daluo/*` 后以 `workspace:^` 互引；`@standard-schema/spec` 为唯一真包依赖；cordis 用不到的 peer（cordis-plugin-include / cordis-plugin-loader）如何清理。
- **源码直跑**：`moduleResolution: bundler` + vitest/tsx 吃 TS 源；`exports` 指向 `src` 而非预构建 `lib`（tech-stack 已定「不依赖预构建 lib」）。

## 交付

决策结论 → 落 spec（`spec/`）+ 落地工程代码（根 package.json、workspaces、各包 package.json 契约）+ **单独 commit**。

## Answer

**全收 `packages/*`**（用户确认）：
- `git mv`：cordis → `packages/cordis`、cosmokit → `packages/cosmokit`（改名 `@daluo/cordis` / `@daluo/cosmokit`），内核 → `packages/core`（`@daluo/core`，当前最小 src 起步，SessionEvent 从这里长）。
- 根 `package.json` = 私有协调壳（`name: @daluo/daluo`、`workspaces: ["packages/*"]`、`private: true`），scripts 委托到包。
- 依赖解析：cordis 的 `@deepseek-ai/cosmokit` dep → `@daluo/cosmokit: workspace:*`；`@standard-schema/spec` 保留为唯一 npm 真包依赖；peerDeps 的 `cordis-plugin-include` / `cordis-plugin-loader` **删除**（不 fork，按需再加）。
- 源码直跑：exports/main 指向 `src/*.ts`，`moduleResolution: bundler` + `allowImportingTsExtensions`，不预构建 lib。
- CLAUDE.md「目录（起步）」图随同 commit 更新。
