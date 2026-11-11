#!/usr/bin/env python3
"""SWE-bench Lite 单实例执行器（arm64 本机，自建环境，不用官方 amd64 镜像）。

每个实例：
  clone → checkout base_commit → pip install -e . → 应用 test_patch → 跑基线
  → daluo run <problem_statement> --trust → 取 git diff → 重置 → 重放 test_patch+模型 patch → 重跑

判定只看两次测试：
  baseline: FAIL_TO_PASS 必须全红、PASS_TO_PASS 必须全绿（否则「环境不通」）
  after:    FAIL_TO_PASS 转绿且 PASS_TO_PASS 不红 → 改对

证据目录：.scratch/bench-swe/<instance_id>/
  readings.txt / baseline.txt / after.txt / model-patch.diff / daluo-stdout.txt / daluo-session.jsonl
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path("/Users/zhangzhi/Documents/myproject/daluo/.scratch/bench-swe")
ENV_FILE = Path("/tmp/daluo-eval.env")
PY_IMAGE = "python:3.11-slim"
PLATFORM = "linux/arm64"

# 每个仓库的额外依赖（`pip install -e .` 之外）。SWE-bench 官方 spec 里也是这么补的。
EXTRA_PIP = {
    "psf/requests": "urllib3 chardet idna certifi",
    "pallets/flask": "click==8.1.7 werkzeug==2.3.7 python-dotenv",
    "pytest-dev/pytest": "",
    "sphinx-doc/sphinx": "",
    "sympy/sympy": "",
    "mwaskom/seaborn": "numpy pandas matplotlib",
}


def load_env() -> dict[str, str]:
    out = {}
    for raw in ENV_FILE.read_text().splitlines():
        line = raw.strip()
        if line.startswith("export "):
            line = line[7:].strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        v = v.strip()
        if len(v) >= 2 and v[0] == v[-1] and v[0] in "\"'":
            v = v[1:-1]
        out[k.strip()] = v
    return out


ENV = load_env()
GW_HOST = urlparse(ENV["DALUO_LLM_BASE_URL"]).netloc


def sanitize(text: str) -> str:
    text = text.replace(ENV["DALUO_LLM_BASE_URL"], "<被测网关>")
    if GW_HOST:
        text = text.replace(GW_HOST, "<被测网关>")
    text = text.replace(ENV["DALUO_LLM_API_KEY"], "<已脱敏>")
    return text


def sh(cmd: list[str], timeout: int = 1800) -> tuple[int, str]:
    p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    out = (p.stdout or "") + (p.stderr or "")
    return p.returncode, sanitize(out)


class Inst:
    def __init__(self, row: dict):
        self.row = row
        self.id = row["instance_id"]
        self.name = "swe-" + re.sub(r"[^a-z0-9]", "-", self.id.lower())
        self.dir = ROOT / self.id
        self.dir.mkdir(parents=True, exist_ok=True)
        self.f2p = sorted(set(self._lst(row["FAIL_TO_PASS"])))
        self.p2p = sorted(set(self._lst(row["PASS_TO_PASS"])))

    @staticmethod
    def _lst(x) -> list[str]:
        return x if isinstance(x, list) else json.loads(x)

    def start(self) -> None:
        sh(["docker", "rm", "-f", self.name])
        code, out = sh(
            [
                "docker", "run", "-d", "--name", self.name, "--platform", PLATFORM,
                "-w", "/repo", PY_IMAGE, "sleep", "infinity",
            ],
            timeout=900,
        )
        if code != 0:
            raise RuntimeError(out)

    def stop(self) -> None:
        sh(["docker", "rm", "-f", self.name], timeout=120)

    def exec(self, cmd: str, timeout: int = 1800, env: dict[str, str] | None = None) -> tuple[int, str]:
        args = ["docker", "exec", "-w", "/repo"]
        for k, v in (env or {}).items():
            args += ["-e", f"{k}={v}"]
        args += [self.name, "bash", "-lc", cmd]
        return sh(args, timeout=timeout)

    def log(self, name: str, text: str) -> None:
        (self.dir / name).write_text(sanitize(text))

    def run_tests(self, tag: str) -> tuple[int, str]:
        """按「测试文件」粒度跑，不直接传 node id。

        原因：SWE-bench 的 PASS_TO_PASS / FAIL_TO_PASS 里有大量参数化用例不带 `[param]` 后缀，
        直接当 node id 传给 pytest 会 `found no collectors`（flask-5063 实测）。官方 harness 同样是
        跑整个测试文件再解析 `-rA` 输出，这里对齐。
        """
        files = sorted({t.split("::")[0] for t in self.f2p + self.p2p})
        script = (
            "cat > /tmp/files.txt <<'ID_EOF'\n" + "\n".join(files) + "\nID_EOF\n"
            "mapfile -t FILES < /tmp/files.txt\n"
            'echo "n_files=${#FILES[@]}"\n'
            'python -m pytest -rA -q -p no:cacheprovider "${FILES[@]}" > /tmp/test.log 2>&1; '
            'echo "PYTEST_EXIT=$?"\n'
            "tail -c 600000 /tmp/test.log\n"
        )
        code, out = self.exec(script, timeout=5400)
        self.log(f"{tag}.txt", out)
        return code, out


def run_instance(row: dict) -> dict:
    ins = Inst(row)
    started = time.time()
    rec: dict = {"instance_id": ins.id, "repo": row["repo"], "verdict": "", "evidence": ""}
    try:
        ins.start()
        code, out = ins.exec("uname -m; python -V", timeout=300)
        ins.log("00-platform.txt", out)
        if "aarch64" not in out:
            rec["verdict"] = "环境不通"
            rec["evidence"] = f"容器架构不是 arm64：{out.strip()[:40]}"
            return rec

        code, out = ins.exec(
            "apt-get update -qq && apt-get install -y -qq git ca-certificates >/dev/null 2>&1; git --version",
            timeout=1800,
        )
        ins.log("00-setup.txt", out)
        if code != 0:
            rec["verdict"] = "环境不通"
            rec["evidence"] = "apt 装 git 失败"
            return rec

        code, out = ins.exec(
            f"git clone --quiet https://github.com/{row['repo']}.git /repo && "
            f"git checkout -q {row['base_commit']} && git rev-parse HEAD",
            timeout=2400,
        )
        ins.log("01-clone.txt", out)
        if code != 0:
            rec["verdict"] = "环境不通"
            rec["evidence"] = "clone 或 checkout base_commit 失败"
            return rec

        extra = EXTRA_PIP.get(row["repo"], "")
        # pytest 9 拆走了 `_pytest.monkeypatch.notset`，这批 2023–2024 的仓库测试全都 import 它
        # ⇒ 统一钉 8.0.2（pytest 自己的仓库装的是自身，不去覆盖）。
        pin = "" if row["repo"] == "pytest-dev/pytest" else "pip install -q 'pytest==8.0.2' 2>&1 | tail -3; "
        code, out = ins.exec(
            "pip install -q -e . 2>&1 | tail -15; "
            + (f"pip install -q {extra} 2>&1 | tail -5; " if extra else "")
            + pin
            + "python -m pytest --version 2>&1 | head -2; "
            + "python -c 'import sys;print(sys.version.split()[0])'",
            timeout=3600,
        )
        ins.log("02-install.txt", out)
        if code != 0:
            rec["verdict"] = "环境不通"
            rec["evidence"] = "依赖安装失败"
            return rec

        (ins.dir / "test-patch.diff").write_text(row["test_patch"])
        code, out = ins.exec(
            "cat > /tmp/test.patch <<'PATCH_EOF'\n" + row["test_patch"] + "\nPATCH_EOF\n"
            "git apply -v /tmp/test.patch && echo APPLIED",
            timeout=600,
        )
        ins.log("03-apply-test-patch.txt", out)
        if "APPLIED" not in out:
            rec["verdict"] = "环境不通"
            rec["evidence"] = "test_patch 应用失败"
            return rec

        # 基线
        _, out = ins.run_tests("baseline")
        f2p_red = sum(1 for t in ins.f2p if _fail(out, t))
        p2p_green = sum(1 for t in ins.p2p if _pass(out, t))
        n_files = re.search(r"n_files=(\d+)", out)
        rec["baseline"] = {
            "files_sent": int(n_files.group(1)) if n_files else None,
            "f2p_total": len(ins.f2p), "f2p_failed": f2p_red,
            "p2p_total": len(ins.p2p), "p2p_passed": p2p_green,
        }
        if f2p_red != len(ins.f2p) or (ins.p2p and p2p_green != len(ins.p2p)):
            rec["verdict"] = "环境不通"
            rec["evidence"] = (
                f"基线不达标（F2P 红 {f2p_red}/{len(ins.f2p)}，P2P 绿 {p2p_green}/{len(ins.p2p)}）"
            )
            return rec

        # node + daluo
        code, out = ins.exec(
            "python3 - <<'PY'\n"
            "import io,platform,tarfile,urllib.request\n"
            "arch={'aarch64':'arm64','x86_64':'x64'}[platform.machine()]\n"
            "url='https://nodejs.org/dist/v22.20.0/node-v22.20.0-linux-'+arch+'.tar.xz'\n"
            "data=urllib.request.urlopen(url,timeout=300).read()\n"
            "tarfile.open(fileobj=io.BytesIO(data),mode='r:xz').extractall('/opt/node')\n"
            "print('node-unpacked')\n"
            "PY\n"
            "NB=/opt/node/node-v22.20.0-linux-arm64/bin\n"
            "ln -sf $NB/node /usr/local/bin/node; ln -sf $NB/npm /usr/local/bin/npm\n"
            "export PATH=$NB:$PATH; node --version && npm i -g @daluo/cli@0.2.1 --silent 2>&1 | tail -3; daluo --version",
            timeout=2400,
        )
        ins.log("04-install-agent.txt", out)
        if "daluo 0.2.1" not in out:
            rec["verdict"] = "环境不通"
            rec["evidence"] = "容器内 daluo 安装失败"
            return rec

        prompt = row["problem_statement"]
        (ins.dir / "problem_statement.txt").write_text(prompt)
        code, out = ins.exec(
            "cat > /tmp/prob.txt <<'PROB_EOF'\n" + prompt + "\nPROB_EOF\n"
            "export PATH=/opt/node/node-v22.20.0-linux-arm64/bin:$PATH\n"
            "timeout 1500 daluo run \"$(cat /tmp/prob.txt)\" --trust --output-format json",
            timeout=1800,
            env=ENV,
        )
        ins.log("05-agent-stdout.txt", out)
        res = None
        for line in reversed(out.splitlines()):
            line = line.strip()
            if line.startswith("{") and '"type":"result"' in line:
                try:
                    res = json.loads(line)
                    break
                except json.JSONDecodeError:
                    continue
        if res is None:
            rec["verdict"] = "没跑起来"
            rec["evidence"] = f"无 result JSON（exec exit={code}）"
            return rec
        rec["usage"] = res.get("usage")
        rec["turns"] = res.get("turns")
        rec["agent_duration_ms"] = res.get("duration_ms")
        ins.log("05-agent-result.json", json.dumps(res, ensure_ascii=False, indent=2))
        logf = res.get("log_file")
        if isinstance(logf, str) and logf:
            c, o = ins.exec(f"cat {logf} 2>/dev/null | head -c 8000000", timeout=300)
            if c == 0 and o:
                ins.log("daluo-session.jsonl", o)

        # 取 patch：先把 test_patch 动过的文件还原，否则模型 diff 会混进测试改动，
        # 重放时「test_patch + 含 test_patch 的模型 patch」必然冲突（pytest-11143 实测）。
        test_files = sorted(set(re.findall(r"^\+\+\+ b/(.+)$", row["test_patch"], re.M)))
        tf = "".join(f"{f}\n" for f in test_files)
        code, out = ins.exec(
            "cat > /tmp/tf.txt <<'TF_EOF'\n" + tf + "TF_EOF\n"
            "mapfile -t TF < /tmp/tf.txt\n"
            'git checkout -- "${TF[@]}" 2>/dev/null || true\n'
            "git status --porcelain | head -60\n"
            # 连「新增文件」一起算进 patch（daluo 自建的 .daluo 状态目录排除）
            "git add -A -- . ':(exclude).daluo' ':(exclude).pytest_cache' 2>/dev/null || true\n"
            "git diff --cached > /tmp/model.diff; git diff --cached --stat | tail -5; wc -l /tmp/model.diff\n"
            "git reset -q\n",
            timeout=300,
        )
        ins.log("06-git-status.txt", out)
        c2, diff = ins.exec("cat /tmp/model.diff", timeout=300)
        (ins.dir / "model-patch.diff").write_text(sanitize(diff))
        if diff.strip() == "":
            rec["verdict"] = "没改对"
            rec["evidence"] = "daluo 未产生任何已跟踪文件改动（git diff 为空）"
            return rec

        # 重置必须连「模型新增的未跟踪文件」一起清掉：只 `git checkout -- .` 时，
        # 模型新建的 changelog 片段会让 `git apply` 报 already exists（pytest-11143 实测）。
        code, out = ins.exec(
            "git checkout -q -- . && git clean -qfd -e .daluo && "
            "git apply -v /tmp/test.patch && git apply -v /tmp/model.diff && echo REPLAYED",
            timeout=600,
        )
        ins.log("07-replay.txt", out)
        if "REPLAYED" not in out:
            rec["verdict"] = "没改对"
            rec["evidence"] = "模型 patch 无法干净应用到基线（conflict）"
            return rec

        _, out = ins.run_tests("after")
        f2p_green = sum(1 for t in ins.f2p if _pass(out, t))
        p2p_red = [t for t in ins.p2p if _fail(out, t)]
        rec["after"] = {
            "f2p_passed": f2p_green, "f2p_total": len(ins.f2p),
            "p2p_failed": len(p2p_red), "p2p_total": len(ins.p2p),
        }
        if f2p_green == len(ins.f2p) and not p2p_red:
            rec["verdict"] = "改对"
            rec["evidence"] = f"F2P 全绿（{f2p_green}/{len(ins.f2p)}），P2P 无回归"
        elif p2p_red:
            rec["verdict"] = "打坏"
            rec["evidence"] = f"F2P 绿 {f2p_green}/{len(ins.f2p)}，但 P2P 红 {len(p2p_red)} 条"
        else:
            rec["verdict"] = "没改对"
            rec["evidence"] = f"F2P 仍未全绿（{f2p_green}/{len(ins.f2p)}）"
        return rec
    except subprocess.TimeoutExpired as e:
        rec["verdict"] = "环境不通"
        rec["evidence"] = f"命令超时：{str(e)[:80]}"
        return rec
    except Exception as e:  # noqa: BLE001
        rec["verdict"] = "环境不通"
        rec["evidence"] = f"驱动异常：{type(e).__name__}: {e}"
        return rec
    finally:
        rec["elapsed_sec"] = round(time.time() - started, 1)
        ins.stop()


def _status(out: str, nodeid: str) -> str | None:
    """按 `-rA` 短摘要行判定某用例：fail 优先于 pass。

    匹配要求「用例名边界」（行尾 / 空格 / `[` 参数化起点）——否则
    `::test_prepend_prolog_with_roles_in_sections` 会把它的两个 F2P 兄弟也吞进 PASS_TO_PASS
    （sphinx-11445 实测）。
    """
    pat = re.compile(re.escape(nodeid) + r"(?=$|[\[\s])")
    state = None
    for line in out.splitlines():
        if not pat.search(line):
            continue
        if line.startswith(("FAILED ", "ERROR ")):
            return "fail"
        if line.startswith("PASSED "):
            state = "pass"
    return state


def _pass(out: str, nodeid: str) -> bool:
    return _status(out, nodeid) == "pass"


def _fail(out: str, nodeid: str) -> bool:
    return _status(out, nodeid) == "fail"


def main() -> None:
    rows = json.load(open("/tmp/swe-lite-all.json"))
    want = sys.argv[1:]
    order = {w: i for i, w in enumerate(want)}
    picked = sorted([r for r in rows if r["instance_id"] in want], key=lambda r: order[r["instance_id"]])
    results = []
    for row in picked:
        print(f"[{time.strftime('%H:%M:%S')}] start {row['instance_id']}", flush=True)
        rec = run_instance(row)
        print(f"[{time.strftime('%H:%M:%S')}] {rec['instance_id']} => {rec['verdict']} / {rec['evidence']}", flush=True)
        (ROOT / row["instance_id"] / "readings.txt").write_text(json.dumps(rec, ensure_ascii=False, indent=2) + "\n")
        results.append(rec)
        (ROOT / "readings.json").write_text(json.dumps(results, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps(results, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
