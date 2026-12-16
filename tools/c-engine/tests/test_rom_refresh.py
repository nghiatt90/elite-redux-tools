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
