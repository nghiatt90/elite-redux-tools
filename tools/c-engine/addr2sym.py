import sys, os, bisect, subprocess
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from paths import ER_HOME

# usage: addr2sym.py 0x0805e149 ...   nearest preceding symbol in the patched ELF (static functions are not in syms_map.json)
tc = os.environ.get("ER_TOOLCHAIN", os.path.expanduser("~/toolchains/arm-gnu-toolchain-13.3.rel1-x86_64-arm-none-eabi")) + "/bin/arm-none-eabi-nm"
out = subprocess.run([tc, "-n", ER_HOME + "/built_patched/pokeemerald_modern.elf"], capture_output=True, text=True).stdout
syms = []
for l in out.splitlines():
    p = l.split()
    if len(p) == 3 and p[1] in "TtWw":
        syms.append((int(p[0], 16), p[2]))
addrs = [s[0] for s in syms]
for a in sys.argv[1:]:
    v = int(a, 16) & ~1
    i = bisect.bisect_right(addrs, v) - 1
    print(a, syms[i][1], "+0x%x" % (v - syms[i][0]))
