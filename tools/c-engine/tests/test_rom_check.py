"""Tests for tools/c-engine/rom_check.py.

Run: python3 -I tools/c-engine/tests/test_rom_check.py
"""
import json
import os
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
CENGINE = os.path.dirname(HERE)
sys.path.insert(0, CENGINE)

import rom_check  # noqa: E402

PATCH_PATH = os.path.join(CENGINE, "harness_entry.patch")


def _patch_text():
    with open(PATCH_PATH) as f:
        return f.read()


def test_required_symbols_real_patch():
    names = rom_check.required_symbols(_patch_text())
    for want in ("gHarness", "gHarnessCarry", "gHarnessScript"):
        assert want in names, (want, names)
    # Field accesses and locals in the patch are not global definitions.
    assert "go" not in names
    assert "pickSlot" not in names
    assert len(names) == len(set(names))


def test_missing_all_present():
    text = _patch_text()
    syms = {name: "0x02000000" for name in rom_check.required_symbols(text)}
    assert rom_check.missing(text, syms) == []


def test_missing_without_gHarnessScript():
    text = _patch_text()
    syms = {name: "0x02000000" for name in rom_check.required_symbols(text)
            if name != "gHarnessScript"}
    assert rom_check.missing(text, syms) == ["gHarnessScript"]


def test_missing_multiple():
    text = _patch_text()
    syms = {name: "0x02000000" for name in rom_check.required_symbols(text)
            if name not in ("gHarnessCarry", "gHarnessScript")}
    assert rom_check.missing(text, syms) == ["gHarnessCarry", "gHarnessScript"]


def test_cli_stale_exits_1():
    text = _patch_text()
    with tempfile.TemporaryDirectory() as d:
        syms_path = os.path.join(d, "syms.json")
        syms = {name: "0x02000000" for name in rom_check.required_symbols(text)
                if name != "gHarnessCarry"}
        with open(syms_path, "w") as f:
            json.dump(syms, f)
        proc = subprocess.run(
            [sys.executable, "-I", os.path.join(CENGINE, "rom_check.py"),
             "--syms", syms_path],
            capture_output=True, text=True)
    assert proc.returncode == 1, proc
    assert "gHarnessCarry: missing" in proc.stdout, proc
    assert "ROM STALE" in proc.stderr, proc
    assert "gHarnessCarry" in proc.stderr, proc


def test_cli_all_present_exits_0():
    text = _patch_text()
    with tempfile.TemporaryDirectory() as d:
        syms_path = os.path.join(d, "syms.json")
        syms = {name: "0x02000000" for name in rom_check.required_symbols(text)}
        with open(syms_path, "w") as f:
            json.dump(syms, f)
        proc = subprocess.run(
            [sys.executable, "-I", os.path.join(CENGINE, "rom_check.py"),
             "--syms", syms_path],
            capture_output=True, text=True)
    assert proc.returncode == 0, proc
    assert "ROM STALE" not in (proc.stdout + proc.stderr), proc
    assert "gHarnessScript: present" in proc.stdout, proc


if __name__ == "__main__":
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print("PASS", name)
    print("OK")
