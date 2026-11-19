# 05 · 工程与测试

> 只读静态分析：未跑 pytest / vitest / npm 任何命令。所有数字给出取数方式；取不到的写「未核实」。

## 0. 一句话结论

**大罗强一档，差距性质是「机制 vs 纪律」**：若存的全部质量门 = mypy + ruff + pytest 三件第三方工具（`pyproject.toml:33-57`），仓内没有任何 hook、CI 或「闸要自证会红」的机制（`ls tools` 只有 `run.py`；无 `.husky/`、无 `.pre-commit-config.yaml`、无 `.github/`）；大罗有 15 个静态闸 + 一个每次真跑它们、核验「塞违规样本必须变红」的元闸（`scripts/check-gates.ts:9-14`），并由 git pre-commit 强制（`.husky/pre-commit:1`）。
反向有两块大罗确实缺：**① 对外可核查的成绩单**（若存 89 题逐题 CSV/JSON + 口径声明，`docs/benchmark/results.csv` 90 行 = 表头 + 89 题）；**② 发布物/依赖闭包的可复现形态**（若存 hash 锁 + 平台标签 wheel + 发行版元数据判据）；大罗这两项是「未做 / 未首发」，不是「不会做」。另大罗自认没有 lint（`spec/gate-red-proof.md:111`）。

## 1. 若存怎么做（证据）

### 1.1 测试分层与真实数量口径

- 测试文件：`find tests -name '*.py'` = **34**，其中 `test_*.py` **32** 个，另 2 个是支持模块（`tests/support/ruocun_acceptance/{__init__,environment}.py`）。BRIEF 第 2 节的「34 个测试文件」实为「34 个 .py」。
- 用例数静态口径：顶层 `def test_` **271** 个；23 处 `@pytest.mark.parametrize` 展开合计 +**65**（AST 静态解析每个装饰器的列表字面量）⇒ **336**，与 README 徽章「v1.0.0 离线测试 336 项通过」（`README.md:14`）逐个吻合。**未跑 pytest 验证**，这是「仓内静态可复算」而非「跑过的记录」。
- 规模：`src/` 291 文件 45,673 行、`tests/` 4,912 行（`cat | wc -l` 同口径）⇒ 测试/源码行比 ≈ **0.11**。
- 分层是结构性的：四档 marker `oracle/live/terminal/install`（`pyproject.toml:36-41`），默认套件 addopts 直接排除这四档（`pyproject.toml:35`）——重套件不可能被默认 `pytest` 跑到。
- **但仓内没有一条用例使用这四个 marker**（`grep -rn 'mark\.\(oracle\|live\|terminal\|install\)' tests src tools` 零命中）⇒ 这个分层今天恒真，等于回退守卫；仓内也不存在 live / terminal / install 档的用例。
- 平台跳点是裸的：3 处 `pytestmark = skipif(sys.platform != "win32")`（`tests/test_deepseek_compaction_archive.py:12`、`tests/test_deepseek_child_compaction.py:16`、`tests/test_advanced_conversation.py:9`）+ 1 处运行时 `pytest.skip`（`tests/test_n4_memory_consolidate.py:95`），**没有跳过台账**——哪一面从未真跑过靠人肉回忆。
- 模型面用夹具替身：`tests/test_mvp_loop.py:31` `class Model`、`:41` `class Registry`；环回合成服务（`docs/development.md:30`）。`subprocess` 在测试里只出现 10 行 / 5 个文件（`grep -rn subprocess tests`）⇒ 编排验证以进程内为主。

### 1.2 测试打的是「装出来的产品」

- 公开测试的流程是：先 `pip install` 产品 wheel（`docs/development.md:23-25`），再 `pytest --basetemp`（`:27`），并明说「公开测试使用已安装的 wheel」（`:30`）。pyproject 无 `pythonpath` 配置（`pyproject.toml:33-41` 仅 `testpaths/addopts/markers`）⇒ 源码树直跑 import 不到 `ruocun`。**「测的是发布物」这条在若存是默认行为**。
- 发行版元数据本身有判据：`tests/test_package.py:8-33` 断言版本号 == `metadata.version`、运行期依赖集合逐字相等、包内含 `help.zh-CN.txt` 与三份许可、且**不含** `tests/ oracle/ ruocun_acceptance/ .scratch/`。

### 1.3 静态闸强度

- `mypy strict = true`，但受检面 = `["src/ruocun", "tests/support/ruocun_acceptance", "tools"]`（`pyproject.toml:53-56`）——**`tests/test_*.py` 不在类型检查内**。
- `ruff required-version == "0.17.3"`（`pyproject.toml:44`），规则面只有 `E4,E7,E9,F,I`（`:51`）：pycodestyle 子集 + pyflakes + isort，无 bugbear / 安全类规则。
- 没有「闸自证」：仓内没有「塞违规样本 → 变红」的构造器、注册表或记录（`ls tools` 只有 `run.py`；`scripts/` 不存在）。

### 1.4 环境隔离与凭证防泄漏（若存的亮点）

- 每条工程命令都走 `tools/run.py`：为子进程造合成 `HOME / USERPROFILE / APPDATA / LOCALAPPDATA / TEMP / TMP` 与净化 pip 环境（`tools/run.py:35-51`），卸载父进程继承的配置面。
- 更硬的一条：把父进程里名字匹配 `KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL` 的值拿去在子进程 stdout/stderr 里搜；命中则**原始输出不落盘**，退出码固定 **90**（`tools/run.py:68-87`）；每次运行留 `command.json` 收据（`:80-85`）。这是「证据归档不得带出密钥」的机器判据。

### 1.5 依赖闭包与发布形态

- 依赖全 exact pin（`pyproject.toml:13`），`requires-python == "3.11.*"`（`:10`）；wheel 平台标签由 build hook **强制**为 `py311-none-win_amd64`（`hatch_build.py:11-12`，`pure_python = False`）。
- 三份 hash 锁（`requirements-{runtime,dev,observation}-win311.lock`），下载与安装都带 `--require-hashes`（`docs/development.md:13-14`、`:25-27`）；离线 wheelhouse 安装写进用户文档（`docs/install-and-recovery.md:22-28`）。
- 发布级许可清单：`license-files = ["LICENSE", "NOTICE.md", "THIRD-PARTY-LICENSES.txt"]`（`pyproject.toml:12`）打进 wheel，并被 `tests/test_package.py:29-31` 逐条断言；`NOTICE.md:9` 明记压缩策略参考 dsh 的**固定 commit**。
- CHANGELOG 只写用户可见变化并给三处链接（`CHANGELOG.md:3-10`）。

### 1.6 评测可复现（若存的强项）

- 89 题成绩三种形态齐发：CSV（`docs/benchmark/results.csv` 90 行）、JSON、xlsx，README 有下载与口径（`docs/benchmark/README.md:5`）。
- 口径交代到位：每题一个最终有效结果、18 题 0 分（`docs/benchmark/README.md:3`）；89 题里 87 题来自 2026-11-15 版、2 题来自历史 v0.9.0（`:9`）；4,927 次请求 / 4,922 次有确认用量（`:23`）；与官方榜对照同时给百分点与折算题数（`:13`），并明确「自测 ≠ 官方榜」（`README.md:95`）。
- 五题缓存对照给了公式与「两边模型/试次/币种不同」的边界（`docs/benchmark/README.md:29-39`）——**没有把不可比的东西写成可比**。
- 代价口径也给了：89 题低峰 ¥31.07 / 高峰 ¥62.15，并折算成榜单费用的百分比（`README.md:103`）。

## 2. 大罗怎么做（证据）

### 2.1 提交级强制 + 唯一 typecheck 入口

- pre-commit 内容 = 根 `npm run check`（`.husky/pre-commit:1`），check 链 = `typecheck` + **15 个**`check:*` + `npm test`（`package.json:18`）；与 spec 决策同源（`spec/engineering-skeleton.md:20-23`、`CLAUDE.md:69`）。
- typecheck 是唯一入口且带跨进程锁：两条 `tsc` 并发会把共享 buildinfo 写坏（`scripts/typecheck.ts:1-14`）；抢不到锁**超时报错、退出码 3**，不静默降级（`:8-9`）。
- 严格档 `strict + noUncheckedIndexedAccess + verbatimModuleSyntax + erasableSyntaxOnly`（`tsconfig.base.json:12-17`），include 含 `packages/*/test`（`tsconfig.json:16-19`）⇒ **测试也被类型检查**（若存恰好相反，`pyproject.toml:55`）。

### 2.2 测试分层与规模

- 确定性套件显式排除 smoke（`vitest.config.ts:37-38`）；真实 LLM 冒烟独立 config（`vitest.smoke.config.ts:20`）且**不挂 pre-commit**（`:8-13`），纪律写进 `CLAUDE.md:89`；`check:blind-spots` 的 P5 进一步禁止 `check` 链出现 smoke（`spec/test-blind-spots.md:63-67`）——冒烟「被承认不稳 ⇒ 只能当证据」是**机器守卫**的。
- 规模（静态计数，未跑）：`packages/**/*.test.ts` **585** 个 + smoke **11** 个；命名用例 **6,452** 条（`grep -rE "^\s*(it|test)(\.each)?\(\s*['\"]"`）；测试代码 118,910 行 / 594 个 `.ts`，自有 src 94,240 行 / 484 文件（含 web 前端；不含 web 为 91,040 / 457；同为 `cat | wc -l`）⇒ 测试/源码行比 ≈ **1.26**。
- 负载抖动是显式工程问题而非「跑不过重试」：30s 超时附三次事故记录（`vitest.config.ts:39-48`）；`maxWorkers` 缺省 50% 核且非法值 fail loud（`:27-33`、`:49-63`）；`maxConcurrency: 4` 是 flake 实测定的（`:64-81`）。理由同一句：**闸因负载变红会逼人 `--no-verify`，比没有闸更糟**（`:78`）。
- pre-commit 下的 git 定位变量污染有专门 setup（`packages/core/test/vitest-setup.ts:1-25`），且列表与被测产品共用（`:18-21`）——测试与产品同源，不维护第二份清单。

### 2.3 静态闸：自证 + 「闸的闸」

- `check` 链 15 个闸；其中 **14** 个登记进注册表（`scripts/gate-registry.ts:73-322`），每条含「脚本 / npm 脚本名 / 违规退出码 / 失效退出码 / **能真造出违规的夹具构造器**」（`:39-53`）。`check:gates` 自己是元闸、不登记（`scripts/check-gates.ts:44-48`）。
- 元闸每次 `npm run check` **真跑**每条闸：G1 三向穷尽（`scripts/check-*.ts` 文件集 ⇄ 注册表 ⇄ check 链命令集）/ **G2 违规样本 ⇒ 必须拿到该闸声明的非 0 退出码，且同一份填充不注入违规 ⇒ 必须 0（正控，排掉「永远红的闸」）** / G3 违规码 ≠ 失效码 / G4 注册表下限 14（`scripts/check-gates.ts:9-14`、`:34`、`:201-228`、`:248-252`）。
- 元闸先自检再干活：注入一个「永远放行」的判定必须当场被抓到，否则 `exit 2`（`:285-308`、`:315-320`）；退出码 **0 通过 / 1 有闸没红过 / 2 闸门自己坏了**（`:22`）——「闸坏了」与「发现违规」不同码。
- 闸的判据自身有测试：`packages/core/test/scripts/` 下 **20** 个测试文件（含 `gate-red-proof.test.ts`、`postmortems.test.ts`）。
- 扫描面塌陷一律当闸门失效：`MIN_注册表 = 14`（`scripts/check-gates.ts:34`）、`MIN_测试文件 = 200 / MIN_盲区点 = 20`（`scripts/check-blind-spots.ts:35-36`）、`MIN_SCANNED_FILES = 150`（`scripts/check-completeness.ts:26`）——「空集上的零违规是真命题」被写进多个闸。

### 2.4 盲区与「真跑面」台账

- `check:blind-spots`：用 TypeScript AST 只认真正的 `CallExpression`（`skipIf(...)` / `ctx.skip()`，注释与字符串不算），双向穷尽——未登记跳过点（P1）/ 僵尸认领（P2）/ 空表态与闭集（P3）/ 落点不存在（P4）/ smoke 混进 check 链（P5）（`spec/test-blind-spots.md:34-53`、`:63-67`）；每条登记必须写「挡住的 / 为什么此刻挡 / 触发条件 / 落点」（`:25-32`）；登记表当前 **8** 条（`grep -c '^    类: ' scripts/blind-spot-registry.ts` = 8；落地时 6 条见 `spec/test-blind-spots.md:77`），覆盖平台、凭证、外部 git、环境能力等盲区（`scripts/blind-spot-registry.ts:53-137`）。
- `check:real-paths` 治另一种假覆盖：10 个关键域必须表态「真跑 / 条件真跑」，因为「一个域有一百条单测但全 mock 掉」在真实世界变脸时一条都不会红（`spec/test-blind-spots.md:108-120`、`scripts/real-path-registry.ts:56-127`）。

### 2.5 证据纪律的机器化

- postmortem：固定六段 + **每条时间线恰一个**证据标记，四种标记逐条可机验（`log <path>#<seq>` 文件在且 seq 在 / `commit <sha>` 在历史里 / `file <path>:<line>` 行号在界内 / `[证据缺失: <理由>]` 理由非空）（`spec/postmortem.md:26-42`），由 `packages/core/test/scripts/postmortems.test.ts` 钉住（`:46-47`）；仓内 **10** 篇 + 证据日志入库（`postmortem/logs/`）。
- spec ↔ 代码符号漂移闸：spec 里「同一行既点真源码文件、又点符号」时，符号必须真存在（`scripts/check-spec-symbols.ts:2-12`、`:14-29`），允许表双向穷尽（`:20-22`）。这是若存「`源码路径#L行号` 锚点」的替代形态——**锚符号而不是行号**，行号会漂、符号改名会被这一闸抓住。
- 文档站引用闸：`X.ts:NN` 必须文件在、行号在界内，且**摘录正文与出处相符**、对着页面声明的基准 commit 判（`scripts/check-docs-site.ts:18-22`、`:24-30`）。
- 体例反模式被抬成硬规则：「阴性断言必须配对阳性前提」（`spec/gate-red-proof.md:165-183`），来自一周内三次假绿。
- 工作账也有闸：`TODO.md` 只放活跃项、历史按月归档（`TODO.md:3-8`），`check:ledger` 按行重算条目数/勾选数/族分布，五条判定不认「声称的数字」（`scripts/check-ledger.ts:2-22`）。若存对应物只有 10 行 CHANGELOG（`CHANGELOG.md:3-10`），没有「账本自洽」这一层。

### 2.6 评测与装包验收

- eval harness：用例是 JSON 数据（不是 TS 函数），未知键一律报错（`scripts/eval/case.ts:1-8`）；九种声明式断言全部对着日志/落盘现算（`:32-67`、`spec/eval-harness.md:17-27`）；脚本模式真 runner 假模型，测的是管道与「提示规模上限」（`spec/eval-harness.md:29-42`）；真模式**进程外** spawn `daluo run`，避免「评测评的不是用户摸到的东西」（`:44-47`、`:49-80`）。用例 **30** 条（core 3 / memory 16 / memory-index 6 / real 5）。
- 外部 benchmark 有实测但**拒绝报通过率**：TB 7 条可读 ⇒ 4 解出 / 2 未解 / 1 安装失败，SWE Lite 5 实例 ⇒ 3 改对，标题写明「样本极小，不报通过率」（`spec/eval-harness.md:106-111`），并记两套超时口径不可混用（`:113-118`）。
- 装包验证有真力气：真 `npm pack` → **从 tarball 内部**读 manifest → 仓库外一次性 consumer + 净环境安装 → 断言 files 白名单、无 `src/`/`.map`、LICENSE 在内（`scripts/verify-install.ts:1-12`、`:27-60`）。
- 但**装包验收不在 check 链**：`release:verify` 才串 `verify:install`/`verify:sdk`（`package.json:25`），`check` 链（`:18`）不含它；而 6,452 条用例跑的是源码直跑（`spec/engineering-skeleton.md:11`、`tsconfig.json:16-19`）。
- 规格里如实登记的缺口：发布工程化延迟到首发（`spec/engineering-skeleton.md:34-41`）、lint/format 未定（`:30`；`spec/gate-red-proof.md:111` 记「本仓根本没有 lint 脚本」）、覆盖率/重复度门 out of scope（`spec/gate-red-proof.md:110`）、CI 已撤销（`:159`）。

## 3. 对照表

| 关注点 | 若存 | 大罗 | 判定 |
|---|---|---|---|
| 提交前强制 | 无 hook、无 CI，靠 `docs/development.md:19-28` 教人跑 | `.husky/pre-commit:1` = `npm run check`（15 闸 + 全量测试） | **大罗优**（机制 vs 自觉） |
| 静态闸自证 | 无此概念（mypy/ruff 是黑盒第三方） | 14 闸登记 + 元闸真跑「违规必红 / 合法必绿」+ 退出码分档（`scripts/check-gates.ts:9-14`） | **大罗优**（代差） |
| 类型检查覆盖面 | strict 但不含 `tests/test_*.py`（`pyproject.toml:55`） | `tsconfig.json:16-19` 含 `packages/*/test` | **大罗优** |
| lint / format | ruff 钉版本，规则面窄（`pyproject.toml:44,51`） | **完全没有 lint**（`spec/gate-red-proof.md:111`） | **若存优**（大罗缺一条常规闸） |
| 用例数量口径 | 336，静态可复算（271 + 65） | 6,452 命名用例静态计数；注释里的文件数已漂（`vitest.config.ts:68` 写 478，实测 585） | 打平（口径各自成立，大罗的「注释数字」无闸守） |
| 测试/源码密度 | 4,912 / 45,673 行 ≈ **0.11** | 118,910 / 94,240 行 ≈ **1.26** | **大罗优**（约 11 倍） |
| 跳过点治理 | 4 处 skip 裸奔，无台账 | AST 抽取 + 双向穷尽登记表 + 下限（`spec/test-blind-spots.md:34-67`） | **大罗优**（若存无此能力） |
| 真跑面（反 mock 假覆盖） | 无 | 10 域「真跑/条件真跑」强制表态（`scripts/real-path-registry.ts:56-127`） | **大罗优** |
| 测试对象 | **已安装 wheel**（`docs/development.md:27-30`）+ 发行版元数据断言（`tests/test_package.py:8-33`） | 源码直跑（`spec/engineering-skeleton.md:11`）；装包验收只在 `release:verify`（`package.json:25`） | **若存优**（大罗「测的不是发布的那个东西」） |
| 环境隔离 / 凭证泄漏 | 合成 HOME + 父进程凭证比对、命中 exit 90 且不落盘（`tools/run.py:35-87`） | 测试同进程继承 `.env`（`vitest.config.ts:14-15`）；真跑验收还会去读真实 `~/.config/daluo/config.json`（`scripts/run-evals.ts:54-57`） | **若存优** |
| 依赖闭包 | exact pin + 3 份 `--require-hashes` 锁 + 强制平台标签（`pyproject.toml:10-13`、`hatch_build.py:12`） | `package-lock.json`（有 integrity）+ engines `>=22.18` + devDeps caret（`package.json:49-55`） | **若存优**（更紧） |
| 发布物形态 | v1.0.0 已发布、离线安装路径、许可清单入包（`docs/install-and-recovery.md:22-28`、`pyproject.toml:12`） | 未首发；发布脚本有意延后（`spec/engineering-skeleton.md:34-41`） | **若存优**（未做 ≠ 不会） |
| 对外成绩单 | 89 题逐题 CSV/JSON/xlsx + 口径 + 成本（`docs/benchmark/README.md:3-39`） | TB n=7 / SWE n=5 只在 `.scratch`，且明确不报通过率（`spec/eval-harness.md:106-111`） | **若存优**（可核查性）；大罗更诚实 |
| 内部回归基线 | 336 项离线；无「提示规模 / transcript 基线」 | JSON 用例 + 九种断言 + 提示规模上限（`spec/eval-harness.md:17-42`） | **大罗优** |
| 失败叙事 | 只 CHANGELOG（`CHANGELOG.md:3-10`） | 六段体例 + 证据标记可机验 + 语料测试（`spec/postmortem.md:26-47`） | **大罗优** |
| 工作账自洽 | 无（只有 CHANGELOG 与三份用户文档） | `check:ledger` 五条按行重算 + TODO 活跃/归档分离（`scripts/check-ledger.ts:2-22`、`TODO.md:3-8`） | **大罗优** |
| 覆盖率 | 无配置 | 明确 out of scope（`spec/gate-red-proof.md:110`） | **双方都缺** |
| CI | 无 `.github/` | 已撤销（`spec/gate-red-proof.md:159`） | **双方都缺** |

## 4. 大罗该学的（P0/P1/P2）

### P0-1 给「装出来的 daluo」一条常跑判据

- **学什么**：若存把「测试对象 = 安装物」做成默认（`docs/development.md:23-30`），并单独断言发行版元数据/载荷（`tests/test_package.py:8-33`）。大罗 6,452 条用例全跑源码直跑，装包只在 `release:verify` 里验一次（`package.json:25`）。
- **落点**：`scripts/verify-install.ts` 增加 `--smoke` 模式（装完后对 `daluo --version` / `daluo doctor` / 一条脚本化会话断言），并挂一条 `check:*` 或显式进 `release:verify` 的必跑清单；版本号断言放 `packages/cli/test/` 一条测试。
- **可验证判据**：故意把 `packages/cli/package.json` 的 `bin` 指向不存在的路径 ⇒ 该闸红（并用 `check:gates` 注册表登记红证明，`scripts/gate-registry.ts:73`）；`node scripts/verify-install.ts --smoke` 在干净 consumer 目录跑通一次。

### P0-2 测试输出里的凭证泄漏探针

- **学什么**：若存把「父进程 key 出现在子进程输出里」变成退出码 90 的硬判据（`tools/run.py:68-87`）。大罗测试主动 `loadEnvFile('.env')`（`vitest.config.ts:14-15`），真跑/冒烟会把模型输出、错误体带进日志与 TODO 证据，但没有任何东西检查「日志里有没有 key」。
- **落点**：`packages/core/test/vitest-setup.ts`（已存在的套件级 setup）加 reporter/afterEach 钩子，或新增 `scripts/check-evidence-secrets.ts` 扫 `*.smoke.test.ts` 产物与 `postmortem/logs/`。
- **可验证判据**：注入一个假 key（如 `DALUO_FAKE_KEY=sk-test-…`）让某测试把它打印出来 ⇒ 闸红；正常全量 ⇒ 绿。

### P1-1 工程命令的用户配置隔离（合成 HOME）

- **学什么**：若存每条工程命令都跑在合成 HOME 里（`tools/run.py:35-51`）。大罗的 `run-evals --real` 直接读真实 `~/.config/daluo/config.json`（`scripts/run-evals.ts:54-57`），评测/装包验收会碰到用户真实配置（`spec/eval-harness.md:68-69` 已有 `隔离用户配置` 入口，但只有本地执行器实现）。
- **落点**：`scripts/npm-run.ts:18-24` 的 `cleanEnv` 扩成「工程命令环境」；`verify-install.ts` / `run-evals.ts --real` 强制 `HOME`/`XDG_CONFIG_HOME` 指向 tmpdir。
- **可验证判据**：跑完后 `~/.config/daluo` 的 mtime 不变（测试断言），且删掉真实配置后 `--real` 仍能凭 env 跑通。

### P1-2 lint / format 入闸

- **学什么**：若存有 ruff（规则面窄但存在）+ 版本钉死（`pyproject.toml:44,51`）。大罗自认没有 lint 脚本（`spec/gate-red-proof.md:111`），风格约束今天只剩 typecheck + 6,452 条测试。
- **落点**：`package.json:14-47` 加 `lint`（oxlint/biome 之一，`spec/engineering-skeleton.md:30` 已留决定口）+ 一条 `scripts/check-style.ts` 或直接复用第三方 CLI；登记进 `scripts/gate-registry.ts`。
- **可验证判据**：塞一条 `var x: any` + 未使用变量 ⇒ 闸红；红证明写进 commit message 并进注册表（现有元闸会强制它）。

### P1-3 外部 benchmark 结果的仓内归档

- **学什么**：若存的「逐题 CSV/JSON + 口径 + 成本」形态（`docs/benchmark/README.md:3-39`），而不是它的 71/89 这个数。
- **落点**：`scripts/run-evals.ts --json` 的输出沉淀到仓内（如 `eval/results/<date>.json`），配一份 `docs/benchmark/README.md` 写清模型、试次、超时口径、成本与「样本极小」。
- **可验证判据**：一条 `check:*` 或测试断言结果文件含 `case/score/口径字段`，且缺 `口径` 字段时红；`spec/eval-harness.md:113-118` 那两套超时口径必须落成字段而不是正文。

### P2-1 注释/文档里的计数收敛

- **现状**：`vitest.config.ts:68` 写「其余 478 个文件」，今天 `find packages -path '*/test/*' -name '*.test.ts' | wc -l` = **585**（差 107）。大罗的闸能抓符号漂移（`scripts/check-spec-symbols.ts:2-12`），抓不到注释里的数字。
- **学什么**：若存用「锚点 + 引用位置」让漂移可发现，但不机检；大罗该走另一条——**注释不写会漂的计数**（与 `CLAUDE.md` 「枚举/清单不复述」同源），或把该数字改成常量引用。
- **可验证判据**：`grep` 规约 + 一条轻量闸（`\b\d{3,}\s*个文件` 类形态在注释里出现即提醒/红）；先跑一次看真实误报量再定档。

### P2-2 依赖锁的验收入口

- **学什么**：若存把 `--require-hashes` 写进安装命令（`docs/development.md:13-14`）。大罗有 `package-lock.json`（含 integrity），但没有「必须 `npm ci` 而不是 `npm install`」的判据。
- **落点**：`scripts/verify-install.ts` 的宿主侧安装步骤改用 `npm ci`（`scripts/npm-run.ts:37-50` 已有跨平台封装）。
- **可验证判据**：在临时 consumer 里跑一次 `npm ci` 并断言 lockfile 未被改写。

## 5. 大罗不该学的 / 口径不同

| 项 | 为什么不该学 |
|---|---|
| 无 hook / 无 CI，靠文档纪律（若存形态） | 大罗已判过这条死（`CLAUDE.md:69`）；若存的 4 处裸 skip 正是「无机制」的产物 |
| Windows-only 平台标签 wheel（`hatch_build.py:12`） | 若存是 Windows 单平台产品，锁标签合理；大罗是跨平台产品，锁平台标签是自伤 |
| 全套测试跑安装物 | 若存单包 336 项可行；大罗 585 个测试文件 / 6,452 用例源码直跑是生产力选择——只学「发布物小批 e2e」（P0-1），不学「全套搬到安装物上」 |
| 声明了四档 marker 却零用例（`pyproject.toml:36-41` vs 零使用） | 空开关会给人「已分层」的错觉；大罗的分层有真实 smoke 用例（11 个）+ P5 禁入闸链 |
| 1.4MB 二进制 fixture 入库（`tests/fixtures/sqlite-dll-win-x64-3540100.zip`） | 只在「产品必须带原生 DLL」时成立；大罗 `fixtures/` 下只有 `plugins/`，没有大二进制（`ls -lh fixtures`） |
| 把自测成绩当榜单单据 | 若存自己标了「项目自测」（`README.md:95`）且给了不可比边界（`docs/benchmark/README.md:29-39`）；大罗更保守（`spec/eval-harness.md:106` 不报通过率），这一点保持 |
| SQLite/平台专用测试绑死（3 处 win32 skipif） | 大罗是跨平台产品，若存把「Windows SQLite」当默认真相；大罗若学形态应学「盲区登记」而不是「平台绑死」 |

## 6. 未核实清单

- **336 未跑 pytest 验证**：271（静态 `def test_`）+ 65（AST 解析 23 处 parametrize 的列表长度）是仓内静态可复算数，`pytest --collect-only` 未执行（BRIEF 禁跑测试）。336 若含 fixture 参数化/间接参数化会不同。
- **大罗 6,452 用例数未跑 vitest 校验**：来自 `grep -rE "^\s*(it|test)(\.each)?\(\s*['\"]"` 行数；`it.each` 的展开数、`describe.each` 未计。全量 `npm run check` 墙钟未测。
- **若存测试「必须已安装 wheel 才能跑」**：由 `docs/development.md:23-30` + pyproject 无 `pythonpath` 推断，未实跑确认；未核实是否有未入库的 `conftest.py` 做 sys.path 注入（`tests/conftest.py` 不存在，已确认）。
- **覆盖率对比**：若存仓内无 coverage 配置（`pyproject.toml:33-57` 无相关项），大罗明确 out of scope（`spec/gate-red-proof.md:110`）；「谁覆盖率更高」**未核实**。
- **若存的 live/oracle/terminal 测试是否存在于私有仓**：仓内零 marker 使用（`grep` 已做），仓外存在性未核实。
- **大罗 eval 用例里 `memory-index` 集（6 条）的用途**：仅按目录名与 `spec/eval-harness.md` 推断，未逐条读用例内容。
- **若存 89 题成绩的原始运行日志**：仓内只有汇总 CSV/JSON（`docs/benchmark/results.csv`）；336 项离线测试与发布验收记录都链去仓外的 GitHub release（`README.md:14`、`:99`），逐题/逐项可复算性未核实。
- **大罗 15 个闸的全绿状态**：未跑 `npm run check`，只做了静态结构核验（`ls scripts/check-*.ts` = 15 = 14 个登记闸 + 元闸 `check-gates.ts`，`package.json:18` 链上 15 条），**运行态绿不绿未核实**。

> 一句话可借鉴项：P0 装出来的包要有常跑 e2e 判据；P0 测试输出加凭证泄漏探针；P1 工程命令用合成 HOME 隔离用户配置；P1 lint/format 入闸（大罗自认缺）；P1 benchmark 结果仓内归档+口径；P2 注释里不写会漂的计数。
