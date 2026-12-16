"""Fail loudly when the built ROM lacks the harness symbols added by harness_entry.patch.

    python3 -I tools/c-engine/rom_check.py [--syms <path>] [--patch <path>]

Reads the symbol map eng.py loads and checks that every gHarness* global defined
by the patch has a symbol there.  Prints present/missing per name and exits 0 when
all are present, else 1 with a ROM STALE line.
"""
import argparse
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

from paths import SYMS_MAP  # noqa: E402

DEFAULT_PATCH = os.path.join(HERE, "harness_entry.patch")
DEFAULT_SYMS = SYMS_MAP

# An added patch line defines a global when a gHarness* identifier is the token
# immediately before `=` or `;` (e.g. `EWRAM_DATA struct HarnessCarry gHarnessCarry = {0};`).
_GLOBAL_RE = re.compile(r"\b(gHarness\w*)\s*[=;]")


def required_symbols(patch_text):
    """Return the gHarness* names globally defined by the added lines of patch_text."""
    names = []
    for line in patch_text.splitlines():
        if not line.startswith("+") or line.startswith("+++"):
            continue
        for m in _GLOBAL_RE.finditer(line[1:]):
            name = m.group(1)
            if name not in names:
                names.append(name)
    return names


def missing(patch_text, syms):
    """Return the required symbols absent from the symbol map dict `syms`."""
    return [name for name in required_symbols(patch_text) if name not in syms]


def stale_message(missing_names):
    return "ROM STALE: missing %s; rebuild the ROM (tools/c-engine/README.md)" % ", ".join(missing_names)


def parse_args(argv=None):
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--syms", default=DEFAULT_SYMS, help="symbol map JSON (default: %(default)s)")
    ap.add_argument("--patch", default=DEFAULT_PATCH, help="harness patch (default: %(default)s)")
    return ap.parse_args(argv)


def main(argv=None):
    args = parse_args(argv)
    with open(args.patch) as f:
        patch_text = f.read()
    with open(args.syms) as f:
        syms = json.load(f)
    names = required_symbols(patch_text)
    miss = missing(patch_text, syms)
    for name in names:
        print("%s: %s" % (name, "missing" if name in miss else "present"))
    if miss:
        print(stale_message(miss), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
