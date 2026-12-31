"""从固定提交构建联调制品。Maven 须已缓存依赖，pip 仅为临时构建环境下载依赖。"""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
from zipfile import ZipFile


ROOT = Path(__file__).resolve().parents[1]
PLATFORM = ROOT.parent / "AgentFlow-Cloud"
REVISION = "218afc0f16771df8e7f23bd815920b58ebeaed5f"
BUILD_TOOLS = ("build==1.6.1", "setuptools==84.0.0", "wheel==0.48.0", "hatchling==1.33.0")
PACKAGES = (
    ("client", "keplith", "0.19.0", "keplith_worker"),
    ("worker", "keplith_worker", "0.2.0", "keplith"),
)


def build(target):
    if not target.is_absolute():
        raise ValueError("请给出仓外绝对路径")
    target = target.resolve()
    if any((p / ".git").exists() or p in (ROOT, PLATFORM) for p in target.parents):
        raise ValueError("构建目录不能位于仓库内")
    # 不继承平台凭据、其他解释器搜索路径、安装重定向或仓库覆盖设置。
    env = {k: v for k, v in os.environ.items() if k.upper() in {
        "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "USERPROFILE", "APPDATA", "LOCALAPPDATA",
        "PATH", "PATHEXT", "COMSPEC", "JAVA_HOME", "PROGRAMFILES", "PROGRAMFILES(X86)",
    }}
    env.update(PIP_CONFIG_FILE=os.devnull, GIT_OPTIONAL_LOCKS="0", GIT_NO_LAZY_FETCH="1")

    def run(stage, *cmd, cwd=target):
        # Maven、pip 和 Git 的原始诊断可能包含绝对路径或仓库凭据。
        result = subprocess.run(cmd, cwd=cwd, env=env, stdout=subprocess.PIPE,
                                stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                                timeout=300, creationflags=subprocess.CREATE_NO_WINDOW)
        if result.returncode:
            raise RuntimeError(f"{stage} 失败，退出码 {result.returncode}")
        return result.stdout.decode("utf-8", errors="replace").strip()

    def python(stage, executable, *args):
        return run(stage, executable, "-I", "-B", "-X", "utf8", *args)

    def git(*args):
        return run("Git", "git", "-C", PLATFORM, *args, cwd=ROOT)

    if git("rev-parse", "HEAD") != REVISION or git("status", "--porcelain", "-uall"):
        raise ValueError("请使用约定提交的干净平台仓库")
    env["SOURCE_DATE_EPOCH"] = git("show", "-s", "--format=%ct", REVISION)
    target.mkdir()  # 拒绝复用既有目录
    maven = shutil.which("mvn.cmd")
    if not maven:
        raise RuntimeError("找不到 Maven")
    version = run("Maven", maven, "-version")
    mvn = re.search(r"Apache Maven ([\d.]+)", version)
    java = re.search(r"Java version: (21[\d.]*)", version)
    if not mvn or not java:
        raise RuntimeError("需要 Maven 与 JDK 21")
    record = {"revision": REVISION, "python": sys.version.split()[0],
              "maven": mvn[1], "java": java[1], "packages": {}}
    with tempfile.TemporaryDirectory(dir=target) as work:
        archive, src, dist = Path(work) / "export.zip", Path(work) / "source", target / "dist"
        git("archive", "--format=zip", "-o", archive, REVISION, "--",
            "pyproject.toml", "keplith", "worker", "control")
        with ZipFile(archive) as z:
            z.extractall(src)
        run("控制服务离线构建", maven, "-o", "-B", "-ntp", "-DskipTests",
            "-Dproject.build.outputTimestamp=" + env["SOURCE_DATE_EPOCH"], "package", cwd=src / "control")
        jar = target / "control.jar"
        shutil.copyfile(src / "control/target/control.jar", jar)
        with ZipFile(jar) as z:
            if b"Start-Class: cloud.agentflow.Control" not in z.read("META-INF/MANIFEST.MF"):
                raise RuntimeError("控制服务入口不符")
        python("构建环境", sys.executable, "-m", "venv", Path(work) / "builder")
        builder = Path(work) / "builder/Scripts/python.exe"
        pip = ("-m", "pip", "--disable-pip-version-check", "--no-input")
        python("构建依赖", builder, *pip, "install", *BUILD_TOOLS)
        record["builder"] = python("构建工具版本", builder, *pip, "freeze", "--all").splitlines()
        for project in (src, src / "worker"):
            python("wheel", builder, "-m", "build", "--wheel", "--no-isolation", "--outdir", dist, project)
    # 完全移除导出的源码和构建环境之后才验证安装。两个环境对彼此的包也必须不可见。
    for role, module, expected, absent in PACKAGES:
        name = "keplith-" + role
        wheel = dist / f"keplith_{role}-{expected}-py3-none-any.whl"
        python(role, sys.executable, "-m", "venv", target / role)
        exe = target / role / "Scripts/python.exe"
        python(role, exe, *pip, "install", "--no-index", "--no-deps", wheel)
        imported = python(role, exe, "-c", """
from importlib import import_module, metadata, util
from pathlib import Path
import sys
module, absent, name, expected = sys.argv[1:]
loaded = import_module(module)
assert metadata.version(name) == expected and not metadata.requires(name)
assert util.find_spec(absent) is None
assert callable(loaded.Client if module == "keplith" else loaded.serve)
path = Path(loaded.__file__).resolve().relative_to(Path(sys.prefix).resolve())
assert path == Path("Lib/site-packages") / module / "__init__.py"
print(path.as_posix())
""", module, absent, name, expected)
        record["packages"][name] = {"version": expected, "import": f"{role}/{imported}"}
    record["sha256"] = {p.relative_to(target).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
                        for p in (jar, *sorted(dist.glob("*.whl")))}
    report = json.dumps(record, indent=2, sort_keys=True)
    (target / "build.json").write_text(report + "\n", encoding="utf-8")
    print(report)


if __name__ == "__main__":
    sys.stderr.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", type=Path)
    try:
        build(parser.parse_args().target)
    except (RuntimeError, ValueError) as error:
        raise SystemExit(str(error)) from None
    except FileExistsError:
        raise SystemExit("请使用全新的仓外目录，不能覆盖现有制品") from None
    except (OSError, subprocess.TimeoutExpired) as error:
        raise SystemExit(f"构建失败，检查工具链与新目录 ({type(error).__name__})") from None
