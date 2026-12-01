/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle ce1: no import order may leave a module-load effect table undefined.
//
// moveEffects.ts, moveEnd.ts and turn.ts build four top-level tables at module load:
// SECONDARY_MOVE_EFFECT_MAP, ON_EITHER_CONTACT_STATUS, ATE_ON_HIT_STATUS and
// PROTECT_LIKE_MOVE_EFFECTS. Their values used to come from ./statusEffects (and, for
// the stat drops, ./statBuffs' re-export of ./constants), which all sit inside the
// statusEffects -> statBuffs -> moveEffects -> statusEffects import cycle. Entering the
// cycle from certain modules evaluated moveEffects before statusEffects had defined its
// MOVE_EFFECT_* constants, so the tables held `undefined` and every secondary status
// silently fell through to "secondary effect of ... not modelled".
//
// proto: pipeline/.upstream/er-config/MoveEffect.proto:11-22, 46, 108
//   MOVE_EFFECT_SLEEP 1, POISON 2, BURN 3, FREEZE 4, PARALYSIS 5, TOXIC 6,
//   FROSTBITE 7, BLEED 8, CONFUSION 9, FLINCH 10, TRI_ATTACK 11, NIGHTMARE 35,
//   ENRAGE 98 (NONE 0).
//
// The FIRST sim import below is ./driver/policyComparison on purpose: importing it
// first is the order that used to leave SECONDARY_MOVE_EFFECT_MAP.MOVE_EFFECT_BLEED
// undefined before ./moveEffects.ts had been entered directly.

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import { buildFightSetup, type PolicyComparisonFixture } from './driver/policyComparison'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { buildPlayerParty } from './driver/buildParty'
import { buildMoveAction, createSession, stepTurn } from './driver/session'
import { MOVE_EFFECT_BLEED, MOVE_EFFECT_BURN, STATUS1_BLEED, STATUS1_PARALYSIS } from './constants'
import { SECONDARY_MOVE_EFFECT_MAP } from './moveEffects'
import type { RandomSource } from './state'

// The 21 modules of the import cycle (TypeScript AST scan of web/src/engine/sim),
// plus the driver entry whose import order first exposed the bug.
const CYCLE_MODULES = [
  './hitScripts',
  './battleEvents',
  './escape',
  './preempt',
  './formChange',
  './attackCanceller',
  './moveEnd',
  './switchIn',
  './moveTargetFlags',
  './accuracyBridge',
  './moveEffects',
  './hazards',
  './switchInAbility',
  './bridge',
  './turn',
  './onWeather',
  './fieldEndTurn',
  './statBuffs',
  './statusEffects',
  './endTurn',
  './absorb',
  './driver/policyComparison',
] as const

describe('ce1 1 - static import order keeps the secondary-effect table populated', () => {
  it('every SECONDARY_MOVE_EFFECT_MAP value is an integer and BURN/BLEED keep their proto numbers', () => {
    for (const [name, value] of Object.entries(SECONDARY_MOVE_EFFECT_MAP)) {
      expect(Number.isInteger(value), `${name} = ${String(value)}`).toBe(true)
    }
    // MoveEffect.proto:14 (BURN = 3), :19 (BLEED = 8)
    expect(MOVE_EFFECT_BURN).toBe(3)
    expect(MOVE_EFFECT_BLEED).toBe(8)
    expect(SECONDARY_MOVE_EFFECT_MAP.MOVE_EFFECT_BURN).toBe(3)
    expect(SECONDARY_MOVE_EFFECT_MAP.MOVE_EFFECT_BLEED).toBe(8)
  })
})

describe('ce1 2 - every cycle entry order leaves the four tables defined', () => {
  it.each(CYCLE_MODULES)('entering through %s', async (entry) => {
    vi.resetModules()
    await import(/* @vite-ignore */ entry)

    // Sequential, not Promise.all: the evaluation order is the thing under test.
    const moveEffects = await import('./moveEffects')
    const moveEnd = await import('./moveEnd')
    const turn = await import('./turn')

    for (const [name, value] of Object.entries(moveEffects.SECONDARY_MOVE_EFFECT_MAP)) {
      expect(Number.isInteger(value), `SECONDARY_MOVE_EFFECT_MAP.${name} = ${String(value)}`).toBe(true)
    }
    for (const [name, value] of Object.entries(turn.PROTECT_LIKE_MOVE_EFFECTS)) {
      expect(Number.isInteger(value), `PROTECT_LIKE_MOVE_EFFECTS.${name} = ${String(value)}`).toBe(true)
    }

    // MoveEffect.proto:21 BLEED, :22 CONFUSION, :12 SLEEP -- literal, not imported,
    // so a re-export that goes undefined during the cycle cannot hide here.
    expect(moveEnd.ON_EITHER_CONTACT_STATUS.ABILITY_SPIKE_ARMOR?.effect).toBe(8)
    expect(moveEnd.ON_EITHER_CONTACT_STATUS.ABILITY_FRAGRANT_DAZE?.effect).toBe(9)
    expect(moveEnd.ON_EITHER_CONTACT_STATUS.ABILITY_HYPNOTIC_TOUCH?.effect).toBe(1)
    for (const [name, spec] of Object.entries(moveEnd.ON_EITHER_CONTACT_STATUS)) {
      expect(typeof spec.can, `${name}.can`).toBe('function')
    }

    for (const [name, spec] of Object.entries(moveEnd.ATE_ON_HIT_STATUS)) {
      const effect = spec.effect
      const ok =
        (typeof effect === 'number' && Number.isInteger(effect)) ||
        effect === 'DRENCH' ||
        effect === 'ATTRACT' ||
        effect === 'FEAR'
      expect(ok, `ATE_ON_HIT_STATUS.${name}.effect = ${String(effect)}`).toBe(true)
    }
  }, 120_000)
})

// ---------------------------------------------------------------------------
// Through stepTurn
// ---------------------------------------------------------------------------

const data = loadSimData()
const fixture = JSON.parse(
  readFileSync(resolve(import.meta.dirname, '../../../../docs/battle-sim/role-policy-test-fights.json'), 'utf8'),
) as PolicyComparisonFixture
const fight = fixture.fights.find((entry) => entry.trainer === 'TRAINER_SIDNEY' && entry.kind === 'attack')
if (!fight) throw new Error('ce1: no TRAINER_SIDNEY attack fight in the fixture')
const setup = buildFightSetup(data, fight)

/** A trainer mon built the way the game's trainer data is: species, ability and moves.
 * No status is ever written by hand -- it must come out of the turn. */
function foeMon(species: string, ability: string, moves: string[]): TrainerMonData {
  return {
    species,
    item: 'ITEM_NONE',
    nature: 'NATURE_HARDY',
    ability,
    evs: { hp: 0, atk: 0, def: 0, spatk: 0, spdef: 0, spe: 0 },
    moves,
    ironPill: false,
    hiddenPowerType: 'TYPE_NORMAL',
  }
}

function trainerWithParty(party: TrainerMonData[]): TrainerData {
  return { ...setup.trainer, parties: { ...setup.trainer.parties, elite: party } }
}

/** Player lead = Mudkip, whose abilities (Swift Swim / Multiscale / Regenerator, innates
 * Torrent / Field Explorer / Water Veil) neither remove a move's secondary effect (no
 * Sheer Force) nor block or add a status. */
function sessionWith(playerMoves: string[], foe: TrainerMonData, rng: RandomSource) {
  const playerParty = buildPlayerParty(
    [{ species: 'SPECIES_MUDKIP', level: setup.levelCap, ability: 'ABILITY_SWIFT_SWIM', moves: playerMoves }],
    setup.levelCap,
    data,
    { levelCap: setup.levelCap },
  )
  return createSession({
    data,
    playerParty,
    opponentTrainer: trainerWithParty([foe]),
    tier: 'elite',
    leadIndex: 0,
    rng,
  })
}

/** Deterministic draws. Every value is 0, which passes an accuracy roll, a
 * `Random() % 100 < chance` secondary roll and a protect success roll; the turn order
 * is accuracy -> the move's secondary -> an ability's own roll, and 0 never fails one. */
function scriptedRng(values: number[] = []): RandomSource & { calls: number } {
  let idx = 0
  const r = {
    calls: 0,
    random16: () => {
      r.calls++
      const value = values[idx] ?? 0
      idx++
      return value
    },
  }
  return r
}

describe('ce1 3 - Nuzzle paralyses through stepTurn (SECONDARY_MOVE_EFFECT_MAP)', () => {
  it('applies paralysis and raises no "secondary effect" note', () => {
    // Trecko's abilities (Symbiosis / Sticky Hold / Unburden, innates Overgrow / Inner
    // Focus / Frisk) neither block paralysis nor add a status, and it is not ELECTRIC,
    // so CanParalyzeType (src/battle_util.c:5072-5080) lets the status through.
    const session = sessionWith(['MOVE_NUZZLE'], foeMon('SPECIES_TREECKO', 'ABILITY_SYMBIOSIS', ['MOVE_ABSORB']), scriptedRng())
    const result = stepTurn(session, buildMoveAction(session.state, data, 0, 'MOVE_NUZZLE', session.turnDeps.damage), null)

    expect(result.unmodelled.some((note) => note.includes('secondary effect of'))).toBe(false)
    const target = session.state.battlers[1]!
    expect(target.mon.status1 & STATUS1_PARALYSIS).not.toBe(0)
  })

  it('leaves an ELECTRIC target unparalysed (CanParalyzeType, battle_util.c:5072-5080)', () => {
    // Magnemite's abilities (Analytic / Full Metal Body / Download, innates Filter /
    // Sturdy / Magnet Pull) neither block paralysis nor add a status; the immunity
    // must come from its ELECTRIC type alone.
    const session = sessionWith(['MOVE_NUZZLE'], foeMon('SPECIES_MAGNEMITE', 'ABILITY_ANALYTIC', ['MOVE_TACKLE']), scriptedRng())
    const result = stepTurn(session, buildMoveAction(session.state, data, 0, 'MOVE_NUZZLE', session.turnDeps.damage), null)

    expect(result.unmodelled.some((note) => note.includes('secondary effect of'))).toBe(false)
    expect(session.state.battlers[1]!.mon.status1).toBe(0)
  })
})

describe('ce1 4 - Spiky Shield bleeds the contact attacker (PROTECT_LIKE_MOVE_EFFECTS)', () => {
  it('a contact move into Spiky Shield leaves the attacker bleeding', () => {
    // MOVEEND_PROTECT_LIKE_EFFECT: battle_script_commands.c:4391-4393 sets
    // MOVE_EFFECT_BLEED and BattleScript_KingsShieldEffect applies it to the contact
    // attacker. Mudkip is WATER, so CanBleed (battle_util.c:5106-5114) allows it.
    const session = sessionWith(['MOVE_TACKLE'], foeMon('SPECIES_TREECKO', 'ABILITY_SYMBIOSIS', ['MOVE_SPIKY_SHIELD']), scriptedRng())
    const playerAction = buildMoveAction(session.state, data, 0, 'MOVE_TACKLE', session.turnDeps.damage)
    const foeAction = buildMoveAction(session.state, data, 1, 'MOVE_SPIKY_SHIELD', session.turnDeps.damage)
    stepTurn(session, playerAction, foeAction)

    expect(session.state.battlers[0]!.mon.status1 & STATUS1_BLEED).not.toBe(0)
  })

  it('a non-contact move into Spiky Shield leaves no bleed', () => {
    // Water Gun has no `contact` flag (moves.json), so Cmd_accuracycheck:1200-1201
    // never sets touchedProtectLike and MOVEEND_PROTECT_LIKE_EFFECT does not run.
    const session = sessionWith(['MOVE_WATER_GUN'], foeMon('SPECIES_TREECKO', 'ABILITY_SYMBIOSIS', ['MOVE_SPIKY_SHIELD']), scriptedRng())
    const playerAction = buildMoveAction(session.state, data, 0, 'MOVE_WATER_GUN', session.turnDeps.damage)
    const foeAction = buildMoveAction(session.state, data, 1, 'MOVE_SPIKY_SHIELD', session.turnDeps.damage)
    stepTurn(session, playerAction, foeAction)

    expect(session.state.battlers[0]!.mon.status1).toBe(0)
  })
})
