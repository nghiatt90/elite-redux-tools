"""C struct layouts for the snapshot reader, taken from the ROM's own DWARF info (not hand-counted).

`python3 -I clayout.py` runs arm-none-eabi-gdb `ptype /o` over `c_types.gdb` against the built ELF and writes `c_layout.json`
(committed, so readers never need gdb). Each struct maps a dotted field path to
{off, size, dims, elem, signed, bit, bits, type}; nested struct members are absolute offsets within the top struct, which is
what `ptype /o` prints.
"""
import json, os, re, subprocess, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from paths import ER_HOME, HERE

OUT = os.path.join(HERE, "c_layout.json")
GDB = os.environ.get("ER_GDB", os.path.expanduser("~/toolchains/arm-gnu-toolchain-13.3.rel1-x86_64-arm-none-eabi/bin/arm-none-eabi-gdb"))
ELF = ER_HOME + "/built_patched/pokeemerald_modern.elf"
SIGNED = {"s8", "s16", "s32", "int", "short", "signed char", "long"}

R_OFF = re.compile(r"^/\*\s+(\d+)(?::\s*(\d+))?\s*\|\s*(\d+)\s*\*/\s+(.*)$")
R_NOOFF = re.compile(r"^/\*\s+(\d+)\s*\*/\s+(.*)$")
R_TOP = re.compile(r"type = struct (\w+) \{")


def parse_leaf(text):
    text = text.strip().rstrip(";")
    bits = None
    m = re.match(r"^(.*?)\s*:\s*(\d+)$", text)
    if m:
        text, bits = m.group(1), int(m.group(2))
    if "(*" in text:  # function pointer
        name = re.search(r"\(\*(\w+)\)", text).group(1)
        return dict(name=name, type="fnptr", dims=[], bits=bits, ptr=True)
    m = re.match(r"^(.*?)(\**)\s*(\w+)((?:\[\d+\])*)$", text)
    base, stars, name, dims = m.group(1).strip(), m.group(2), m.group(3), m.group(4)
    if not stars and base.endswith("*"):
        stars = "*"
        base = base.rstrip("*").strip()
    dl = [int(x) for x in re.findall(r"\[(\d+)\]", dims)]
    return dict(name=name, type=base.replace("const ", "") + stars, dims=dl, bits=bits, ptr=bool(stars))


def parse(txt):
    structs = {}
    stack = None
    for line in txt.splitlines():
        m = R_TOP.search(line)
        if m and line.startswith("/* offset"):
            stack = [dict(name=m.group(1), off=0, fields={})]
            continue
        if stack is None:
            continue
        s = line.strip()
        if s.startswith("/* total size"):
            stack[-1]["size"] = int(re.search(r"(\d+)", s).group(1))
            continue
        if s.startswith("/* XXX") or not s:
            continue
        if s.startswith("}"):
            sc = stack.pop()
            nm = s[1:].strip().rstrip(";").strip()
            if not stack:
                structs[sc["name"]] = dict(size=sc["size"], fields=sc["fields"])
                stack = None
                continue
            for k, v in sc["fields"].items():
                stack[-1]["fields"][(nm + "." + k) if nm else k] = v
            continue
        m = R_OFF.match(s)
        if m:
            off, bit, size, rest = int(m.group(1)), m.group(2), int(m.group(3)), m.group(4)
            bit = int(bit) if bit is not None else None
        else:
            m = R_NOOFF.match(s)
            if not m:
                continue
            off, bit, size, rest = stack[-1]["off"], None, int(m.group(1)), m.group(2)
        if rest.rstrip().endswith("{"):
            stack.append(dict(name=None, off=off, fields={}))
            continue
        lf = parse_leaf(rest)
        n = 1
        for d in lf["dims"]:
            n *= d
        elem = size // n if lf["bits"] is None else size
        stack[-1]["fields"][lf["name"]] = dict(off=off, size=size, dims=lf["dims"], elem=elem, signed=lf["type"] in SIGNED,
                                               bit=bit, bits=lf["bits"], type=lf["type"])
    return structs


def generate():
    out = subprocess.run([GDB, "-batch", "-x", os.path.join(HERE, "c_types.gdb"), ELF], capture_output=True, text=True, timeout=1200).stdout
    structs = parse(out)
    json.dump(structs, open(OUT, "w"), indent=0, sort_keys=True)
    print("wrote", OUT, {k: (v["size"], len(v["fields"])) for k, v in structs.items()})


_L = None


def layout():
    global _L
    if _L is None:
        _L = json.load(open(OUT))
    return _L


def decode(struct_name, blob, base=0):
    """Decode every field of `struct_name` from `blob` starting at `base`. Arrays become (nested) lists."""
    L = layout()[struct_name]["fields"]
    out = {}
    for name, f in L.items():
        out[name] = field(f, blob, base)
    return out


def field(f, blob, base=0):
    off = base + f["off"]
    if f["bits"] is not None:
        raw = int.from_bytes(blob[off:off + f["size"]], "little")
        return (raw >> f["bit"]) & ((1 << f["bits"]) - 1)
    es = f["elem"]
    n = 1
    for d in f["dims"]:
        n *= d
    vals = [int.from_bytes(blob[off + i * es:off + (i + 1) * es], "little", signed=f["signed"]) if es in (1, 2, 4) else blob[off + i * es:off + (i + 1) * es].hex()
            for i in range(n)]
    if not f["dims"]:
        return vals[0]
    for d in reversed(f["dims"][1:]):
        vals = [vals[i:i + d] for i in range(0, len(vals), d)]
    return vals


def size_of(struct_name):
    return layout()[struct_name]["size"]


if __name__ == "__main__":
    generate()
