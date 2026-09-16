# 设置底座 + 项目（工作区）选择与切换

> 状态：**proposed（2026-09-16）**。用户口径：「需要客户自己选项目，他选哪个，就存哪个，这个其他项目有参考的」。
> 上游证据：dsh `packages/api/workspace-controller/src/directory-picker.ts`（174 行，**逐字实读**）。
> 本片把 `spec/web-desktop.md` §7/§8 里**归属=宿主**的两行（目录选择器、设置的持久化层）落成实现。

## Problem Statement

页面现在只会用**启动时的工作目录**：头部那颗 chip 是死的，用户没法换项目。换项目的唯一办法是
杀掉服务、换个目录重启——这与「一个 agent 产品该有的样子」差得远。而 dsh 的模型里，
**工作区是会话的属性**（`WorkspaceFileScope` 由 header 的 `cwd` 解析出来），所以它天然能换。

我们要在**不改会话模型**的前提下给出这条路：让用户自己选目录、选中的**登记进注册表并记住**、
当场生效（不必重启）。

## Solution

### 决策 1：设置另起一个文件 `<configHome>/settings.json`（**不是**塞进 config.json）

`config.json` 由凭证那条路拥有（`daluo config`、LLM 三键），而它的读写实现**只认已知字段**：
`loadUserConfig` 只挑 `baseUrl/apiKey/model/contextWindowTokens/trustedDirs`，`saveUserConfig` 也只写这几个。
若把设置混进同一个文件，**下一次 `daluo config` 保存就会把设置静默抹掉**——这不是风格偏好，是等着发生的丢数据。

所以：

- 设置落 `<configHome>/settings.json`，形状 `{ version: 1, values: { "<namespace>.<key>": <JSON 值> } }`；
- **读写都保留未知键**（与上面那条教训相反的做法：新版本或别的工具写的键不许被抹掉）；
- 命名空间用点分键（`workspace.activeRoot`、`workspace.pickerRoots`），值必须是 JSON 可表达的值；
- 文件损坏 → 当空设置（**不抛**，与 `loadUserConfig` 同一条容错纪律）。

> **如实记**：两个配置文件是当前实现的产物，不是终态。归宿应是「一个文件 + 保留未知键的读写」，
> 但那要求先把 `user-config.ts` 的读写改成保留未知键；本片不顺手改凭证那条路（它牵着 onboarding/trust），
> 记为后续。**不隐瞒**：这条取舍写在这里，而不是让后来者自己撞见两个文件猜为什么。

### 决策 2：浏览面 `GET /fs-dirs`——**只列目录、限定在允许根内**

上游 `directoryPicker.list(path)` 的语义照借：初始 = home，返回该层 + 祖先链；**能力缺失明拒而不是近似**
（`refuse rather than approximated`）。我们的形态：

- **只列目录**（`entries` 里只有目录名）：选项目只要目录，**列文件等于把整个文件系统的目录树白送出去**——
  那是 `/files` `/file` 那条面的事，不该在这里再开一次。
- 初始路径 = `$HOME`；`path` 必须在**允许根**内（缺省 `[realpath($HOME)]`，可由设置
  `workspace.pickerRoots` 加宽）。判定与 `/files` 同款：realpath 解析后必须落在某个允许根之内 ⇒
  工作区外的软链与 `..` 都出不去。
- **这一条面按设计会回吐绝对路径**（选项目要的就是路径），与 `/files`「绝不回绝对路径」的纪律**不冲突**：
  那条纪律的目的是「别把工作区根白送给页面」，而这里路径就是产品本身。两者都在 spec 里写清，
  免得后来者以为是笔漏。
- 有界：一层最多回 `MAX_DIRS=500` 个目录并如实报 `truncated`。

### 决策 3：切换 `GET /workspace` + `POST /workspace {path}`——**选中即登记 + 记住 + 当场生效**

- `GET /workspace` → `{ root, name, registered }`（页面头部据此显示项目名）。
- `POST /workspace {path}` 一次做三件、每件都有判据：
  1. **登记**（`WorkspaceLog.create({ root: realpath(path), title: basename })`，M1-2 的注册表，**幂等**）
     ——「他选哪个，就存哪个」；
  2. **记住**（写设置 `workspace.activeRoot`）——下次启动/刷新还是它；
  3. **当场生效**：切换本进程的活动根，并**作废并关闭缓存的工具装配**（装配里捕获了旧的 cwd：
     policy 白名单、会话索引、repo_graph 都按旧根建过）。
- **旧会话不迁移也不丢**：会话日志住在各自工作区的 `.daluo/sessions/`。切过去看不到它们，
  切回来就还在——这条要写在 spec 里，因为它就是「活动根」这个语义的推论。
- 校验：路径必须存在、必须是目录、realpath 必须落在允许根内；否则 `400`（`bad-request`/`outside-workspace`）。
- 认 cookie（与其它端点同一道信任围栏）。

### 决策 4：呈现（下一笔提交）——头部项目名可点，弹层浏览 + 「选中此目录」

选完 `POST /workspace` 成功后 `location.reload()`：最省状态、最不容易出现「界面说切了、底下没切」。

## Testing Decisions

1. **设置读写**（core）：未知键**保留**（写回后仍在——这条直接钉住决策 1 的教训）；损坏文件当空不抛；
   缺目录自动建；namespace 读值/列表值的类型校验（错类型当没设）。
2. **浏览面**：初始 = HOME（不传 `path`）；只回目录不回文件（造一个文件，断言不在 `dirs` 里）；
   越界（`..`、HOME 外的绝对路径、指向外部的软链）→ 400 且不回吐内容；一层超上限 → `truncated: true`；
   无 cookie → 401。
3. **切换**：`POST` 后 `GET /workspace` 返回新根；**注册表里真有这条**（读回注册表文件核对 root/title）；
   设置文件里 `workspace.activeRoot` 真的写成新根；`/files` 立刻按新根列（例如新根里放一个标记目录，
   切换后能列到）——**「当场生效」必须有这条端到端证据**，不能只看返回值。
4. **作废装配**：切换后 `sessionIndex`/policy 跟着新根（用「新根里造一个标记文件，`/search` 或 `/files` 能反映」来证）。
5. **拒绝口径**：不存在的路径、非目录、越界路径各 400 且**注册表与设置都不变**（失败不能留半截状态）。
6. **变异**：①浏览面连文件一起列 ②越界判定去掉 realpath 那道 ③切换不写设置 ④切换不登记注册表
   ⑤切换不作废装配。
7. **活体**：真服务上切到一个临时项目目录 → 头部/`/files` 都变；重启后仍是它（设置生效）。
   再把项目切回来。

## Out of Scope（本片不做，附理由）

1. **原生目录选择器**（`native` 档）：上游那个是给桌面壳的 OS 弹窗；Web 载体没有这个能力，
   而按上游的规矩「能力缺失就明拒，不近似」——故本片只做 `browse` 档。
2. **新建目录**（上游 `createDirectory`）：它是一条**写**面，要走 policy 与审批（`spec/c1-permission-ask.md`），
   与本片的只读浏览不是一件事。需要时另片。
3. **每个会话各自的 cwd**（dsh 的模型）：我们是「活动根 = 进程属性」，切根只影响**新**会话与文件/检索面。
   改成会话级要动 `SessionEvent`（会话头存 cwd）+ 侧栏按工作区分组，是另一个量级的改动。
4. **多工作区并排 / 跨工作区检索**：同 3 的推论，另片。
5. **设置的 UI 面板**（字体、字号、主题写进用户配置等）：本片只做「项目」这一个消费者，
   其余等有真实需求；**不铺空面板**（`CLAUDE.md:12`）。
