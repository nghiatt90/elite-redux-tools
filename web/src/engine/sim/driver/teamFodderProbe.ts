import { PARTY_SIZE } from '../constants'
import { ON_DEFENDER_ABILITIES, getBattlerAbilitySlotsReverse } from '../moveEnd'
import type { SimPartyMon } from '../state'
import { stateWithReserve } from './rolePolicy'
import { cloneSession, type BattleSession } from './session'

// ---------------------------------------------------------------------------
// Fodder ability exception (s20ic)
// ---------------------------------------------------------------------------

/** The four ability-hook families that run when the holder is HIT, TOUCHED,
 * DAMAGED or FAINTS -- exactly the events a fodder mon experiences. It is a
 * MODEL CHOICE, not a game fact, that an ability from any of these families is
 * worth ranking a fodder mon for; the game behaviour itself is read from the
 * sim's existing ports (no ability is ported here). */
export type FodderHook = 'onDefender' | 'onAbsorb' | 'onDisguise' | 'onRevive'

/** How many seeds a candidate is tried on. Chance abilities (Flame Body 30% on
 * contact / 20% otherwise, abilities.cc:1126-1134) need several rolls; 32 matches
 * the "several seeds" idea of rolePolicy.ts's secondTurnRunSafe seed loop. */
export const FODDER_ABILITY_SEEDS = 32
export const DEFAULT_FODDER_SEEDS: readonly number[] = Array.from({ length: FODDER_ABILITY_SEEDS }, (_, i) => i)

/** onAbsorb ids, transcribed from data/v2.65beta/abilityHooks.json. Every one is
 * handled by absorb.ts's applyAbsorbEffect (HEAL / STAT / FLASH_FIRE / EVAPORATE),
 * reached from the turn path at turn.ts:4517. */
export const ON_ABSORB_ABILITIES = new Set<string>([
  'ABILITY_AERODYNAMICS',
  'ABILITY_DRY_SKIN',
  'ABILITY_EARTH_EATER',
  'ABILITY_ELEMENTAL_VORTEX',
  'ABILITY_EVAPORATE',
  'ABILITY_FIRE_ASPECT',
  'ABILITY_FLASH_FIRE',
  'ABILITY_HEAT_SINK',
  'ABILITY_ICE_DEW',
  'ABILITY_JUSTIFIED',
  'ABILITY_LIGHTNING_ASPECT',
  'ABILITY_LIGHTNING_ROD',
  'ABILITY_MOLTEN_CORE',
  'ABILITY_MOTOR_DRIVE',
  'ABILITY_POISON_ABSORB',
  'ABILITY_RESERVOIR',
  'ABILITY_SAP_SIPPER',
  'ABILITY_STORM_DRAIN',
  'ABILITY_VOLT_ABSORB',
  'ABILITY_WATER_ABSORB',
  'ABILITY_WELL_BAKED_BODY',
  'ABILITY_WIND_RIDER',
])

/** onDisguise ids, transcribed from data/v2.65beta/abilityHooks.json. The hook
 * itself is NOT ported (DoesDisguiseBlockMove, battle_script_commands.c:12273-12283). */
export const ON_DISGUISE_ABILITIES = new Set<string>([
  'ABILITY_DISGUISE',
  'ABILITY_ICE_FACE',
  'ABILITY_PATCHWORK',
])

/** onRevive ids, transcribed from data/v2.65beta/abilityHooks.json. Only
 * Recurring Nightmare is ported (turn.ts's latchRecurringNightmareOnFaint, the
 * Cmd_tryfaintmon scan at battle_script_commands.c:3184-3197). */
export const ON_REVIVE_ABILITIES = new Set<string>([
  'ABILITY_BACKUP_POWER',
  'ABILITY_RECURRING_NIGHTMARE',
])

/** A (ability, hook) pair the sim cannot evaluate, with what is missing. */
export interface FodderAbilityGap {
  abilityId: string
  hook: FodderHook
  missing: string
}

/** The static gap set, verified against the sim: all 122 onDefender ids are in
 * moveEnd.ts's PORTED_DEFENDER_ABILITIES and all 22 onAbsorb ids are handled by
 * the turn path, so only the unported onDisguise hook and BackUp Power's onRevive
 * remain. Patchwork is BOTH onDisguise (a gap) and onDefender (ported), so it can
 * still be usable through onDefender while its onDisguise half is gapped. */
export const FODDER_ABILITY_GAPS: readonly FodderAbilityGap[] = [
  {
    abilityId: 'ABILITY_DISGUISE',
    hook: 'onDisguise',
    missing: 'DoesDisguiseBlockMove (battle_script_commands.c:12273-12283) is not ported',
  },
  {
    abilityId: 'ABILITY_ICE_FACE',
    hook: 'onDisguise',
    missing: 'DoesDisguiseBlockMove (battle_script_commands.c:12273-12283) is not ported',
  },
  {
    abilityId: 'ABILITY_PATCHWORK',
    hook: 'onDisguise',
    missing: 'DoesDisguiseBlockMove (battle_script_commands.c:12273-12283) is not ported',
  },
  {
    abilityId: 'ABILITY_BACKUP_POWER',
    hook: 'onRevive',
    missing: 'BackUp Power onRevive (electric terrain) is not ported; turn.ts latches only Recurring Nightmare',
  },
]

/** The result of the fodder ability evaluation for one bench slot. */
export interface FodderAbilityTriggers {
  usable: string[]
  gaps: FodderAbilityGap[]
}

function fodderHooksFor(abilityId: string): FodderHook[] {
  const hooks: FodderHook[] = []
  if (ON_DEFENDER_ABILITIES.has(abilityId)) hooks.push('onDefender')
  if (ON_ABSORB_ABILITIES.has(abilityId)) hooks.push('onAbsorb')
  if (ON_DISGUISE_ABILITIES.has(abilityId)) hooks.push('onDisguise')
  if (ON_REVIVE_ABILITIES.has(abilityId)) hooks.push('onRevive')
  return hooks
}

export function staticFodderGap(abilityId: string, hook: FodderHook): FodderAbilityGap | null {
  return FODDER_ABILITY_GAPS.find((gap) => gap.abilityId === abilityId && gap.hook === hook) ?? null
}

/** One (ability id, hook, slot index) candidate of a bench mon, in the reverse
 * slot order the game's own ON_ABILITY scan uses. */
export interface FodderCandidate {
  abilityId: string
  hook: FodderHook
  slotIndex: number
}

export function fodderCandidates(reserve: SimPartyMon): FodderCandidate[] {
  const candidates: FodderCandidate[] = []
  const seen = new Set<string>()
  for (const { abilityId, slotIndex } of getBattlerAbilitySlotsReverse(reserve.abilities)) {
    for (const hook of fodderHooksFor(abilityId)) {
      const key = `${abilityId}::${hook}`
      if (seen.has(key)) continue
      seen.add(key)
      candidates.push({ abilityId, hook, slotIndex })
    }
  }
  return candidates
}

/** A clone with `slot` as battler 0 and no faint replacement: the probe must not
 * predict or recurse through the layer's own replacement. `PARTY_SIZE` is the
 * "none" value (turn.ts:2048); the end-of-turn faint-replacement path
 * (switchIn.ts:applyEndOfTurnReplacements) instead hands its result straight to
 * switchIn, which rejects PARTY_SIZE, so the documented "no replacement" default
 * (`deps.replacement` absent, turn.ts:648) is what actually brings nothing in. */
export function fodderProbe(session: BattleSession, slot: number, reserve: SimPartyMon, seed: number): BattleSession {
  const base: BattleSession = {
    ...session,
    state: stateWithReserve(session.state, 0, reserve, slot),
    playerReplacement: () => PARTY_SIZE,
  }
  const probe = cloneSession(base, seed)
  probe.turnDeps = { ...probe.turnDeps, replacement: undefined }
  return probe
}

/** `reserve` with `abilityId` nulled in every ability slot it appears in. */
export function reserveWithoutAbility(reserve: SimPartyMon, abilityId: string): SimPartyMon {
  const clear = (id: string | null): string | null => (id === abilityId ? null : id)
  return {
    ...reserve,
    abilities: {
      ability: clear(reserve.abilities.ability),
      innates: [
        clear(reserve.abilities.innates[0]),
        clear(reserve.abilities.innates[1]),
        clear(reserve.abilities.innates[2]),
      ],
    },
  }
}
