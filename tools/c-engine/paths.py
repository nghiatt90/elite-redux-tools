import os
HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
ER_HOME = os.environ.get("ER_C_ENGINE_HOME", os.path.expanduser("~/er-c-engine"))


def syms_map_path(er_home=ER_HOME):
    per_rom = os.path.join(er_home, "built_patched", "syms_map.json")
    if os.path.exists(per_rom):
        return per_rom
    return os.path.join(HERE, "syms_map.json")


SYMS_MAP = syms_map_path()
