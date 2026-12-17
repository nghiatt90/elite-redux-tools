"""Tests for tools/c-engine/rom_refresh.sh (--dry-run planning mode and argument handling).

Run: python3 -I tools/c-engine/tests/test_rom_refresh.py
"""
import os
import re
import subprocess
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
CENGINE = os.path.dirname(HERE)
SCRIPT = os.path.join(CENGINE, "rom_refresh.sh")


def _dry_run_env(home, **extra):
    env = {k: v for k, v in os.environ.items() if k != "ER_SRC_DIR"}
    env["ER_C_ENGINE_HOME"] = home
    env.update(extra)
    return env


def _run(args, env):
    return subprocess.run(
        ["bash", SCRIPT] + args,
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )


def _assert_in_order(out, patterns):
    pos = 0
    for pat in patterns:
        m = re.compile(pat).search(out, pos)
        assert m, "missing %r after index %d in:\n%s" % (pat, pos, out)
        pos = m.end()


STEPS = [
    r"clone --no-checkout|reset --hard",
    r"er-config",
    r"ln -sfn .*poryscript",
    r"harness_entry\.patch",
    r"build_rom\.sh",
    r"built_patched\.prev-",
    r"rebuild_sync\.sh",
]


def test_dry_run_creates_nothing_and_echoes_steps_in_order():
    with tempfile.TemporaryDirectory() as tmp:
        r = _run(["--dry-run"], _dry_run_env(tmp))
        assert r.returncode == 0, (r.returncode, r.stdout, r.stderr)
        # Nothing was created in the temp ER_C_ENGINE_HOME (ER_SRC_DIR defaults inside it).
        assert os.listdir(tmp) == [], os.listdir(tmp)
        _assert_in_order(r.stdout, STEPS)
        assert "ROM_REFRESH OK" in r.stdout, r.stdout
        # Negative: non-dry-run mode is what actually writes; dry-run never mentions running build output.
        assert "== 4/7" in r.stdout and "== 5/7" in r.stdout, r.stdout


def test_dry_run_existing_src_is_not_reset_or_cleaned():
    with tempfile.TemporaryDirectory() as tmp:
        src = os.path.join(tmp, "src-bdebcbb")
        os.makedirs(os.path.join(src, ".git"))
        marker = os.path.join(src, "untracked.txt")
        with open(marker, "w") as f:
            f.write("keep me\n")
        before = sorted(os.listdir(src))
        r = _run(["--dry-run"], _dry_run_env(tmp, ER_SRC_DIR=src))
        assert r.returncode == 0, (r.returncode, r.stdout, r.stderr)
        # The reset branch is the one planned, and it was only echoed.
        assert re.search(r"reset --hard bdebcbb", r.stdout), r.stdout
        assert re.search(r"clean -fdx -e /build/", r.stdout), r.stdout
        assert sorted(os.listdir(src)) == before, os.listdir(src)
        assert open(marker).read() == "keep me\n"
        _assert_in_order(r.stdout, STEPS)


def _init_upstream(path, url, promisor):
    os.makedirs(path)
    subprocess.run(["git", "init", "-q", path], check=True)
    subprocess.run(["git", "-C", path, "config", "remote.origin.url", url], check=True)
    if promisor:
        subprocess.run(["git", "-C", path, "config", "remote.origin.promisor", "true"], check=True)


def test_dry_run_partial_upstream_clones_from_remote_url():
    with tempfile.TemporaryDirectory() as tmp:
        up = os.path.join(tmp, "up-stream")
        home = os.path.join(tmp, "home")
        os.makedirs(home)
        _init_upstream(up, "https://example.invalid/x.git", True)
        r = _run(
            ["--dry-run"],
            _dry_run_env(home, ER_UP_SRC=up, ER_UP_CONFIG=up),
        )
        assert r.returncode == 0, (r.returncode, r.stdout, r.stderr)
        assert "clone --no-checkout --filter=blob:none https://example.invalid/x.git" in r.stdout, r.stdout
        assert "clone --filter=blob:none https://example.invalid/x.git" in r.stdout, r.stdout
        assert os.listdir(home) == [], os.listdir(home)
        # Negative: the local upstream path is not used as the clone source.
        assert "clone --no-checkout %s" % up not in r.stdout, r.stdout


def test_dry_run_full_upstream_clones_from_dir():
    with tempfile.TemporaryDirectory() as tmp:
        up = os.path.join(tmp, "up-stream")
        home = os.path.join(tmp, "home")
        os.makedirs(home)
        _init_upstream(up, "https://example.invalid/x.git", False)
        r = _run(
            ["--dry-run"],
            _dry_run_env(home, ER_UP_SRC=up, ER_UP_CONFIG=up),
        )
        assert r.returncode == 0, (r.returncode, r.stdout, r.stderr)
        assert "clone --no-checkout %s" % up in r.stdout, r.stdout
        assert "--filter" not in r.stdout, r.stdout
        assert os.listdir(home) == [], os.listdir(home)


def test_unknown_argument_fails():
    with tempfile.TemporaryDirectory() as tmp:
        r = _run(["--nope"], _dry_run_env(tmp))
        assert r.returncode == 2, (r.returncode, r.stdout, r.stderr)
        assert "usage:" in r.stderr, r.stderr
        assert os.listdir(tmp) == [], os.listdir(tmp)


if __name__ == "__main__":
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print("PASS", name)
    print("OK")
