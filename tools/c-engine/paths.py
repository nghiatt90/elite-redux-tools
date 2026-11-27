import os
HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
ER_HOME = os.environ.get("ER_C_ENGINE_HOME", os.path.expanduser("~/er-c-engine"))
