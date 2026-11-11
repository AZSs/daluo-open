# Postmortem 0002 — 写黑名单被符号链接吃掉：两条规则一直是空转

> 体例见 `spec/postmortem.md`。时间线的证据都是 `file <path>:<line>` 与 `commit <sha>`；
> 那次**原始探针是一次性 shell 命令、没有留档** ⇒ 它的结论以**判据注释与断言**的形式进了仓。

## Executive summary

macOS seatbelt 的写黑名单里，`/etc` 与 `/var` 两条**从来没生效过**：SBPL 的 `subpath` 比对发生在
**解析符号链接之后**，而这两个路径都指向 `/private/*`。实测同一份 profile：`(subpath "/var")` 下写
`/var/tmp/x` **成功**；换成 `(subpath "/private/var")` 才被拒。危害不止「有个洞」——它还让**判据假绿**：
旧判据写 `/etc`（root 所有），非 root 本来就被普通权限挡住 ⇒ 断言被**操作系统权限**满足，与沙箱无关。

## Impact

- **保护面比声称的窄**：`spec/sandbox.md` 的黑名单写着「禁写 /etc、/var」，实际只有 `/Users` 与
  `/System` 在起作用。
- **假绿判据**：`packages/core/test/agent/tools/sandbox.test.ts:145` 那条「写 /etc 被拒」在**去掉整条
  deny 规则**的变异下也照样绿 —— 它证明的是「Unix 权限」，不是「沙箱」。
- **enforcement 档位没有被错标**：黑名单档本就如实标 `partial`（`sandbox.ts:48`）⇒ 这不是「把 partial
  当 full 卖」，而是「partial 里那两条根本没参与」。
- **没有用户受损**：本仓尚未发布（`G10-16` 裁定），窗口期只存在于开发机。

## Timeline

- 2026-09-14 同类先例：SBPL 是**后写覆盖**，曾把 `allow workspace` 排在 `deny /Users` 之前 ⇒ 工作区写全被拒（连 `touch` 都 EPERM） [证据: file spec/sandbox.md:52]
- 2026-10-14 一次只读深审的真跑探针：同一份 profile 只换 deny 路径，测 `/var/tmp/x` 的写 —— 未解析形态**成功**、解析形态被拒 [证据: file packages/core/test/agent/tools/sandbox.test.ts:117]
- 2026-10-14 把「只有沙箱挡得住」的那条写成判据：写**世界可写**的 `/var/tmp/...` 必须被拒 [证据: file packages/core/test/agent/tools/sandbox.test.ts:151]
- 2026-10-14 修法三处：规则一律走 `解析路径()`、空转的两条删掉、`$TMPDIR` 必须豁免 [证据: file packages/core/src/agent/tools/sandbox.ts:572]
- 2026-10-14 `$TMPDIR` 豁免（它 = `/private/var/folders/<u>/.../T`，落在 `deny /private/var` 之内） [证据: file packages/core/src/agent/tools/sandbox.ts:575]
- 2026-10-14 **改的人自己又踩了一次**：第一版豁免写的是 `tmpdir()` 的**未解析**形态 ⇒ 豁免自身空转、`$TMPDIR` 仍被拒（判据当场红） [证据: file packages/core/test/agent/tools/sandbox.test.ts:157]
- 2026-10-14 变异复核：`/private/var` 改回 `/var` ⇒ 3 红；去掉 `$TMPDIR` 豁免 ⇒ 2 红 [证据: file spec/sandbox-history.md:512]

## Root cause

1. **把「路径字符串」当成了「文件系统对象」**。`subpath` 比对的是**解析后**路径，规则里写符号链接的名字
   等于写了个永不匹配的模式 —— 在 deny 方向上是**静默失效**（最坏的那种：没有任何报错）。
2. **判据挑错了靶子**。`/etc` 是 root 所有：非 root 写它本身就 EPERM ⇒ 这条判据**天然无法**区分
   「沙箱挡了」与「权限挡了」。要验黑名单，必须挑**普通权限拦不住**的位置（世界可写的 `/var/tmp`）。
3. **同一条陷阱对 allow 一样成立**，而且更不显眼：allow 空转 = 该放行的没放行。我在同一次修复里
   就复现了它（`tmpdir()` 的未解析形态）。

## Guardrails added

- **规则路径单一出口**：`解析路径()`（`sandbox.ts:537`）包住 workspace / `$TMPDIR` / `readOnlyRoots`
  三处插值 —— 新增规则没有别的写法可走 [证据: file packages/core/src/agent/tools/sandbox.ts:576]
- **判据换成「只有沙箱能挡」的位置**：世界可写的 `/var/tmp` 必须被拒 + `$TMPDIR` 必须放行（正控） [证据: file packages/core/test/agent/tools/sandbox.test.ts:151]
- **不留空转条目**：未解析的 `/etc`、`/var` 两条**删掉**（留着会给人「覆盖了两处」的错觉），并用纯函数判据钉住「解析后形态在、空转形态不在」 [证据: file packages/core/test/agent/tools/sandbox.test.ts:117]
- 契约同步：`spec/sandbox.md` 的 profile 示例与口径按实测改写（含 `$TMPDIR` 豁免的必要性） [证据: file spec/sandbox-history.md:499]

## Lessons

1. **安全边界的判据必须挑「只有它挡得住」的靶子** —— 否则普通权限会替它把断言满足掉（与 `G5-48`
   假绿检测同一条：**判据绿 ≠ 机制在**）。
2. **路径类规则：先解析，再写进规则**。deny 空转 = 静默少防；allow 空转 = 静默拒用。
3. **别留「听着像防护」的空转条目**：删掉比留着诚实。
4. **改的人也会踩同一个坑**：探针发现的问题，修复时要再跑一次同样的探针（这次是判据替我抓到）。

## 后续（如实记）

- **未做**：`buildBwrapProfileArgs` 用 `--bind`/`--ro-bind`（bwrap 自己解析路径），本轮**没有**对
  Linux 侧做同类探针 ⇒ **Linux 侧是否存在同形陷阱未核实**（本机无 Linux）。
- **未做**：`/System` 不在符号链接上（真目录）⇒ 无需改；但**没有**为它补「只有沙箱挡得住」的判据
  （它是 root 所有，同 `/etc` 的困境）。
