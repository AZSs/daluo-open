"""Terminal-Bench adapter for daluo CLI (terminal-bench 0.2.x).

设计要点
--------
1. 凭证不进容器磁盘：宿主侧读 env 文件，解析成 dict，作为 `exec_run(environment=...)`
   传给容器内进程；不写任何文件、不打印值。
2. node 不依赖 apt：直接用镜像里的 python3 下载官方 arm64 tarball，用 `tarfile` 解 xz
   （镜像里没有 curl，也不一定装得上 xz-utils）。
3. 一次 `daluo run` = 一次 exec；不经过 tmux，避免 TUI 干扰。`timeout` 在容器内兜底。
4. 落盘三件套：stdout（含 result JSON）/ daluo 会话日志 / 脱敏后的 env 摘要，
   全部写进 trial 的 agent-logs 目录，宿主侧按 host 与 key 做替换，杜绝网关地址外泄。
"""

from __future__ import annotations

import json
import re
import shlex
import time
from pathlib import Path
from typing import Any

from terminal_bench.agents.base_agent import AgentResult, BaseAgent
from terminal_bench.agents.failure_mode import FailureMode
from terminal_bench.terminal.tmux_session import TmuxSession

NODE_DIST_URL = "https://nodejs.org/dist/{ver}/node-{ver}-linux-{arch}.tar.xz"
NODE_PREFIX = "/opt/node"


def _parse_env_file(path: Path) -> dict[str, str]:
    out: dict[str, str] = {}
    for raw in path.read_text().splitlines():
        line = raw.strip()
        if line.startswith("export "):
            line = line[len("export ") :].strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        v = v.strip()
        if len(v) >= 2 and v[0] == v[-1] and v[0] in "\"'":
            v = v[1:-1]
        out[k.strip()] = v
    return out


class DaluoAgent(BaseAgent):
    @staticmethod
    def name() -> str:
        return "daluo"

    def __init__(
        self,
        env_file: str | None = None,
        cli_version: str = "0.2.1",
        node_version: str = "v22.20.0",
        instruction_timeout_sec: int = 900,
        install_timeout_sec: int = 600,
        **kwargs: Any,
    ) -> None:
        super().__init__(**kwargs)
        if env_file is None:
            raise ValueError("daluo agent 需要 env_file（KEY=VALUE 文件）")
        self._env_file = Path(env_file)
        self._env = _parse_env_file(self._env_file)
        for key in ("DALUO_LLM_BASE_URL", "DALUO_LLM_API_KEY", "DALUO_LLM_MODEL"):
            if not self._env.get(key):
                raise ValueError(f"env 文件缺少 {key}")
        self._cli_version = cli_version
        self._node_version = node_version
        self._instruction_timeout = instruction_timeout_sec
        self._install_timeout = install_timeout_sec
        self._node_bin = ""

    # ---------- 内部工具 ----------

    def _sanitize(self, text: str) -> str:
        """把网关地址与密钥替换成占位符，证据可入库。"""
        host = ""
        try:
            from urllib.parse import urlparse

            host = urlparse(self._env["DALUO_LLM_BASE_URL"]).netloc
        except Exception:
            host = ""
        out = text
        if host:
            out = out.replace(host, "<被测网关>")
        out = out.replace(self._env["DALUO_LLM_BASE_URL"], "<被测网关>")
        key = self._env["DALUO_LLM_API_KEY"]
        if key:
            out = out.replace(key, "<已脱敏>")
        return out

    def _exec(
        self,
        session: TmuxSession,
        cmd: str,
        timeout_sec: int | None = None,
        env: dict[str, str] | None = None,
    ) -> tuple[int, str]:
        wrapped = cmd
        if timeout_sec is not None:
            wrapped = f"timeout {int(timeout_sec)} bash -c {shlex.quote(cmd)}"
        res = session.container.exec_run(["bash", "-lc", wrapped], environment=env)
        raw = res.output
        if isinstance(raw, (bytes, bytearray)):
            text = raw.decode("utf-8", "replace")
        else:
            text = str(raw)
        return int(res.exit_code), text

    def _arch(self, session: TmuxSession) -> str:
        _, out = self._exec(session, "uname -m")
        m = out.strip().splitlines()[-1] if out.strip() else ""
        return {"aarch64": "arm64", "x86_64": "x64", "arm64": "arm64"}.get(m, "")

    def _ensure_node(self, session: TmuxSession) -> tuple[bool, str]:
        code, out = self._exec(session, "command -v node && node --version || true")
        if code == 0 and "v" in out:
            m = re.search(r"v(\d+)\.(\d+)\.(\d+)", out)
            if m and (int(m.group(1)), int(m.group(2))) >= (22, 18):
                # 已存在：把它的 bin 目录记下来（npm -g 的落点也在这儿）
                _, which = self._exec(session, "dirname $(command -v node)")
                self._node_bin = which.strip().splitlines()[-1] if which.strip() else ""
                return True, f"已存在 node {out.strip().splitlines()[-1]}"
        arch = self._arch(session)
        if arch == "":
            return False, "无法识别架构"
        url = NODE_DIST_URL.format(ver=self._node_version, arch=arch)
        script = f"""
set -e
python3 - <<'PY'
import io, tarfile, urllib.request
url = "{url}"
data = urllib.request.urlopen(url, timeout=300).read()
tarfile.open(fileobj=io.BytesIO(data), mode="r:xz").extractall("{NODE_PREFIX}")
print("downloaded", len(data))
PY
node_bin={NODE_PREFIX}/node-{self._node_version}-linux-{arch}/bin
ln -sf $node_bin/node /usr/local/bin/node
ln -sf $node_bin/npm /usr/local/bin/npm
ln -sf $node_bin/npx /usr/local/bin/npx
export PATH=$node_bin:$PATH
node --version
"""
        code, out = self._exec(session, script, self._install_timeout)
        self._node_bin = f"{NODE_PREFIX}/node-{self._node_version}-linux-{arch}/bin"
        return code == 0, out

    def _ensure_daluo(self, session: TmuxSession) -> tuple[bool, str]:
        prefix = f"export PATH={self._node_bin}:$PATH; " if self._node_bin else ""
        code, out = self._exec(session, prefix + "command -v daluo && daluo --version || true")
        if code == 0 and self._cli_version in out:
            return True, out.strip()
        code, out = self._exec(
            session,
            prefix
            + f"npm i -g @daluo/cli@{self._cli_version} --silent 2>&1 | tail -5; "
            + "daluo --version",
            self._install_timeout,
        )
        return code == 0 and self._cli_version in out, out

    def _copy_log_out(self, session: TmuxSession, container_path: str, dest: Path) -> bool:
        code, out = self._exec(session, f"cat {shlex.quote(container_path)} 2>/dev/null")
        if code != 0 or out == "":
            return False
        dest.write_text(self._sanitize(out))
        return True

    # ---------- 主流程 ----------

    def perform_task(
        self,
        instruction: str,
        session: TmuxSession,
        logging_dir: Path | None = None,
    ) -> AgentResult:
        logs = logging_dir if logging_dir is not None else Path("/tmp")
        logs.mkdir(parents=True, exist_ok=True)

        ok, info = self._ensure_node(session)
        (logs / "install-node.log").write_text(self._sanitize(info))
        if not ok:
            return AgentResult(failure_mode=FailureMode.AGENT_INSTALLATION_FAILED)

        ok, info = self._ensure_daluo(session)
        (logs / "install-daluo.log").write_text(self._sanitize(info))
        if not ok:
            return AgentResult(failure_mode=FailureMode.AGENT_INSTALLATION_FAILED)

        started = time.time()
        cmd = f"daluo run {shlex.quote(instruction)} --trust --output-format json"
        if self._node_bin:
            cmd = f"export PATH={self._node_bin}:$PATH; {cmd}"
        exit_code, out = self._exec(
            session, cmd, timeout_sec=self._instruction_timeout, env=self._env
        )
        elapsed = time.time() - started
        (logs / "daluo-stdout.txt").write_text(self._sanitize(out))

        result: dict[str, Any] | None = None
        for line in reversed(out.splitlines()):
            line = line.strip()
            if line.startswith("{") and '"type":"result"' in line:
                try:
                    result = json.loads(line)
                except json.JSONDecodeError:
                    result = None
                if result is not None:
                    break

        meta = {
            "exit_code": exit_code,
            "elapsed_sec": round(elapsed, 1),
            "has_result_json": result is not None,
            "cli_version": self._cli_version,
            "model": self._env.get("DALUO_LLM_MODEL", ""),
        }
        if result is not None:
            meta["result"] = {
                k: result.get(k)
                for k in ("subtype", "is_error", "turns", "duration_ms", "usage")
            }
            log_file = result.get("log_file")
            if isinstance(log_file, str) and log_file:
                copied = self._copy_log_out(session, log_file, logs / "daluo-session.jsonl")
                meta["session_log_copied"] = copied
        (logs / "daluo-meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2))

        if exit_code == 124:
            return AgentResult(failure_mode=FailureMode.AGENT_TIMEOUT)
        if result is None:
            return AgentResult(failure_mode=FailureMode.UNKNOWN_AGENT_ERROR)

        usage = result.get("usage") or {}
        return AgentResult(
            total_input_tokens=int(usage.get("promptTokens") or 0),
            total_output_tokens=int(usage.get("completionTokens") or 0),
            failure_mode=(
                FailureMode.UNKNOWN_AGENT_ERROR if result.get("is_error") else FailureMode.NONE
            ),
        )
