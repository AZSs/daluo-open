# worktree 假红：`@daluo/*` 解析到主仓 ⇒ 类身份分裂

## 现象

worktree 里跑 `npx vitest run packages/server/test`：

```
FAIL packages/server/test/plugin-page.test.ts > servePluginJson 的直接判据
AssertionError: expected 500 to be 404
```

3/3 稳定复现（不是时序假红）。同一 HEAD（`25af8e2d`）在主仓跑：`6 passed (6)`。

## 根因

- worktree 里**没有** `node_modules`，Node 向上找不到，最终在 `require.resolve('@daluo/core/package.json')` 上
  解析到 **主仓** `/Users/zhangzhi/Documents/myproject/daluo/packages/core/package.json`。
- 但测试体里有一句直接的相对路径 import：`await import('../../core/src/plugin/page.ts')`
  ⇒ 加载的是 **worktree** 的 core 源码。
- 于是 `PluginPageError` 有两个类对象：`servePluginJson` 的 `instanceof PluginPageError`（worktree 那份）
  对不上抛出来的错误（worktree 那份的另一份实例…实际是 core 被加载两遍）
  ⇒ 404 分支永不命中，落到 500 兜底。

## 修法（不装依赖，只建符号链接场）

```bash
MAIN=/Users/zhangzhi/Documents/myproject/daluo
WT=<worktree>
mkdir -p "$WT/node_modules/@daluo"
for entry in "$MAIN"/node_modules/* "$MAIN"/node_modules/.bin; do
  name=$(basename "$entry"); [ "$name" = "@daluo" ] && continue
  ln -sfn "$entry" "$WT/node_modules/$name"
done
for pkg in "$WT"/packages/*/; do
  pkgname=$(node -p "try{require('$pkg/package.json').name}catch(e){''}")
  case "$pkgname" in @daluo/*) ln -sfn "${pkg%/}" "$WT/node_modules/$pkgname";; esac
done
```

验证：

```
core:   /…/.wave/worktrees/bold-weak-peak/packages/core/package.json   ← 必须是 worktree
cordis: /…/.wave/worktrees/bold-weak-peak/packages/cordis/package.json
```

`node_modules/` 已被 `.gitignore:1` 忽略，不进仓。

## 第二类假红：缺构建产物

修完模块解析后，全量 `npm run check` 仍有 1 条红：

```
FAIL packages/cli/test/serve.test.ts > ★ 不开 token 也进得去
AssertionError: expected 500 to be 200     ← GET /
```

`GET /` 要吐 Vite 产物（`packages/web/dist/index.html`），而 `dist/` 被 `.gitignore:2` 忽略，
worktree 是新目录 ⇒ 没有构建过 ⇒ 内建 UI 装配时读不到外壳 ⇒ 500。

修法（不重新构建）：

```bash
ln -sfn /Users/zhangzhi/Documents/myproject/daluo/packages/web/dist <worktree>/packages/web/dist
```

## 教训

「worktree 未 install」这类假红**不是偶发**，是**稳定**的 —— 它与时序无关，只与模块解析图有关。
判断口径：同一 HEAD 在主仓跑一遍，绿/红分叉 ⇒ 先查 `require.resolve` 落点，别先怀疑代码。
