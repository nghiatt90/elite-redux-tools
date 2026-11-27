import sys, os
import os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from paths import ER_HOME, REPO
import subprocess, sys, re
elf = ER_HOME + "/built_patched/pokeemerald_modern.elf"
out = subprocess.run(["arm-none-eabi-nm", "-n", elf], capture_output=True, text=True).stdout
rx = re.compile(sys.argv[1])
n = 0
for l in out.splitlines():
    p = l.split()
    if len(p) == 3 and rx.search(p[2]):
        print(l)
        n += 1
        if n > 40:
            break
