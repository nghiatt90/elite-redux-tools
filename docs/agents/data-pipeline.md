# Data pipeline (`pipeline/`)

Python 3.11+, `uv`.

## Sources

- Elite Redux's canonical data is **protobuf**, not the generated C headers —
  `Elite-Redux/er-config` (textproto) is the source of truth, parsed via
  `google.protobuf.text_format`.
- Sprites and the type effectiveness chart (not in er-config; it's a C array in
  `battle_util.c`) come from `Elite-Redux/eliteredux-source`.
- Both are fetched at a pinned commit (`sources.lock.json`), never live.
- `pipeline/src/erdata/resolve.py` holds the non-obvious resolution rules (form_of dex
  inheritance, six-branch learnset resolution, universal tutor expansion) — these were
  reverse-engineered from Elite Redux's own Kotlin codegen
  (`eliteredux-source:tools/codegen/`), not guessed.
- `sparse_paths` in `sources.lock.json` **includes `data/`** (added in `a97bc64`), so the
  upstream map scripts and battle scripts are on disk and directly readable:
  `pipeline/.upstream/eliteredux-source/data/maps/*/scripts.pory` (Poryscript source — there
  is no compiled `.inc` in this tree) and `data/battle_scripts_1.s` / `_2.s`. Read them.
  An earlier revision of CLAUDE.md said they were not fetched, and that cost real work: an
  agent reasoned about whether a move deals damage from its description rather than from its
  script. `docs/battle-sim/boss-fight-coverage.md` shows what the scripts settle that the
  declared data cannot — a 95-power move whose script has no damage step at all.

## Pin the released build, not branch tip

Both upstreams only publish `upcoming`; ROM releases are cut from it with no tag or release
branch, so the tip always runs ahead of any playable ROM. That is cosmetic for the Pokedex
and fatal for the randomizer, whose LCG modulus is `ABILITIES_COUNT` — one unreleased
ability makes every PID it reports wrong. `sources.lock.json`'s `pin_policy` records the
current choice; `tests/test_oracle.py::test_abilities_count_matches_the_released_game`
enforces it against ER-nextdex's released-game data. When repinning, move the SHA back
until that test is green — never loosen the assertion.

## Outputs and build artifacts

- `data/v2.65beta/` is a **committed** generated snapshot (~42MB), not a build artifact to
  gitignore — it's what the deployed site actually reads. Regenerate via
  `uv run --directory pipeline python -m erdata.build`, review the diff, commit deliberately.
- `pipeline/src/erdata/generated/` (compiled protobuf modules) and `pipeline/.upstream/`
  (fetched upstream checkouts) ARE gitignored build artifacts — regenerate with
  `uv run --directory pipeline python -m erdata.compile_protos` / `... -m erdata.fetch`.

## Test oracle

Cross-check pipeline output against ER-nextdex's published `gameData.json` (see
`pipeline/tests/test_oracle.py` and `pipeline/src/erdata/oracle.py`) — legitimate as a
fact-check even though its repo is GPL-3.0, since game data facts aren't the copyrighted
thing; don't reuse its parser code.
