"""Tests for the per-ROM symbol map lookup (paths.syms_map_path) and rebuild_sync.sh writing next to the ROM.

Run: python3 -I tools/c-engine/tests/test_syms_path.py
"""
import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
CENGINE = os.path.dirname(HERE)
sys.path.insert(0, CENGINE)

import paths  # noqa: E402


def test_fallback_without_per_rom_map():
    with tempfile.TemporaryDirectory() as tmp:
        got = paths.syms_map_path(tmp)
        assert got.endswith(os.path.join("tools", "c-engine", "syms_map.json")), got
        assert got == os.path.join(CENGINE, "syms_map.json"), got
        assert os.path.exists(got), got
        # Negative: there is no built_patched/syms_map.json in the temp dir.
        assert not os.path.exists(os.path.join(tmp, "built_patched", "syms_map.json"))


def test_prefers_per_rom_map():
    with tempfile.TemporaryDirectory() as tmp:
        bp = os.path.join(tmp, "built_patched")
        os.makedirs(bp)
        want = os.path.join(bp, "syms_map.json")
        with open(want, "w") as f:
            f.write("{}")
        got = paths.syms_map_path(tmp)
        assert got == want, got
        assert got.endswith("built_patched/syms_map.json"), got
        # Negative: the tracked map is not returned when the per-ROM map exists.
        assert got != os.path.join(CENGINE, "syms_map.json"), got


def test_module_default_matches_lookup():
    assert paths.SYMS_MAP == paths.syms_map_path(paths.ER_HOME)


def test_rebuild_sync_writes_next_to_rom():
    text = open(os.path.join(CENGINE, "rebuild_sync.sh")).read()
    assert "built_patched/syms_map.json" in text
    assert "$HERE/syms_map.json" not in text


if __name__ == "__main__":
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print("PASS", name)
    print("OK")
