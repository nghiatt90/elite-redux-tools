// Roster layout helpers for battleFormat.ts: the game's 6-slot side parties and the
// starting `gBattlerPartyIndexes[]`.
//
// The roster rules are the game's own, not a sim convention:
//   - flags come from battle_main.c:1757-1762 / :1910-1913 for a single trainer and
//     battle_tower.c:1627-1628 / :1645-1647 for the two-opponent and partner formats;
//   - the starting gBattlerPartyIndexes come from battle_controllers.c:160-171 (partner)
//     and SetBattlePartyIds (:615-675) otherwise.

import {
  BATTLE_TYPE_DOUBLE,
  BATTLE_TYPE_INGAME_PARTNER,
  BATTLE_TYPE_MULTI,
  BATTLE_TYPE_TWO_OPPONENTS,
  PARTY_SIZE,
} from '../constants'
import type { SimPartyMon } from '../state'
import { battleTypeFlagsFor } from './battleFormat'
import type { BattleFormat, BuildBattleStateOptions } from './battleFormat'

/** An empty party slot -- the C's `SPECIES_NONE` entry. `hasLiveReserve` and every
 * other reserve scan treat `speciesId === null` as "no mon here". */
function emptyPartySlot(): SimPartyMon {
  return {
    speciesId: null,
    hp: 0,
    maxHp: 0,
    level: 0,
    moves: [null, null, null, null],
    pp: [0, 0, 0, 0],
    itemId: null,
    abilities: { ability: null, innates: [null, null, null] },
    rawStats: { atk: 0, def: 0, spatk: 0, spdef: 0, spe: 0 },
    nature: 'NATURE_HARDY',
    hiddenPowerType: null,
    speedDown: false,
    gender: 'GENDERLESS',
    status1: 0,
    types: ['MYSTERY', 'MYSTERY', 'MYSTERY'],
  }
}

/** `IsValidForBattle` (battle_controllers.c:607-613) reduced to the two fields the
 * sim models: a real species and positive HP. Eggs cannot occur in these fights. */
function isValidSlot(slot: SimPartyMon | undefined): slot is SimPartyMon {
  return slot !== undefined && slot.speciesId !== null && slot.hp > 0
}

function padTo(party: SimPartyMon[], size: number): SimPartyMon[] {
  const result = party.slice(0, size)
  while (result.length < size) result.push(emptyPartySlot())
  return result
}

/** The 6-slot side rosters. In singles the caller's party is passed through
 * untouched so the state is bit-identical to the pre-change createSession. */
export function layoutRosters(
  format: BattleFormat,
  options: BuildBattleStateOptions,
  flags: number,
): { playerRoster: SimPartyMon[]; opponentRoster: SimPartyMon[] } {
  if ((flags & BATTLE_TYPE_DOUBLE) === 0) {
    return { playerRoster: options.playerParty, opponentRoster: options.opponentParties[0]! }
  }
  if (format.partner) {
    // FillPartnerParty (battle_tower.c:2394-2399) zeroes gPlayerParty[3..5] and puts
    // the partner's three mons there; the player's own chosen mons stay in 0..2.
    const own = padTo(options.playerParty.slice(0, 3), 3)
    const partner = padTo((options.partnerParty ?? []).slice(0, 3), 3)
    const playerRoster = [...own, ...partner]
    return { playerRoster, opponentRoster: twoTrainerRoster(options.opponentParties) }
  }
  if (format.opponents.length === 2) {
    // CreateNPCTrainerParty writes trainer A at gEnemyParty[0] and trainer B at
    // gEnemyParty[3] (battle_main.c:613-615); each gets at most MULTI_PARTY_SIZE = 3
    // mons under TWO_OPPONENTS (battle_main.c:1778-1782).
    return { playerRoster: padTo(options.playerParty, PARTY_SIZE), opponentRoster: twoTrainerRoster(options.opponentParties) }
  }
  return { playerRoster: padTo(options.playerParty, PARTY_SIZE), opponentRoster: padTo(options.opponentParties[0]!, PARTY_SIZE) }
}

/** Trainer A in slots 0-2, trainer B in slots 3-5. */
function twoTrainerRoster(parties: SimPartyMon[][]): SimPartyMon[] {
  return [...padTo(parties[0] ?? [], 3), ...padTo(parties[1] ?? [], 3)]
}

/**
 * `gBattlerPartyIndexes[]` at battle start.
 *
 * Partner formats: battlers 0 and 1 start from slot 0 and battlers 2 and 3 from slot 3
 * (battle_controllers.c:160-171). The `BATTLE_TWO_VS_ONE_OPPONENT` branch at :162-166 is
 * a two-vs-one fight this game does not run, so it is omitted.
 *
 * Otherwise this is SetBattlePartyIds (battle_controllers.c:615-675), which MULTI skips:
 *   - battlers 0 and 1 take the first valid slot of their own side's party (:625-642);
 *   - battlers 2 and 3 take the first valid slot that is not their flank-mate's
 *     (break paths at :648-660), and when none exists fall back to slot 1/0 (:663-667). The fallback
 *     assignment is INSIDE the j loop, so it runs on every j that does not break and a
 *     later `break` overwrites it -- ported as written.
 *   - TWO_OPPONENTS then forces battler 1 to slot 0 and battler 3 to slot 3 (:672-673).
 */
export function startingPartyIndexes(
  format: BattleFormat,
  playerRoster: SimPartyMon[],
  opponentRoster: SimPartyMon[],
  battlersCount: number,
): number[] {
  const flags = battleTypeFlagsFor(format)
  if (flags & (BATTLE_TYPE_MULTI | BATTLE_TYPE_INGAME_PARTNER)) return [0, 0, 3, 3]

  const indexes = [0, 0, 0, 0]
  for (let i = 0; i < battlersCount; i++) {
    const party = (i & 1) === 0 ? playerRoster : opponentRoster
    for (let j = 0; j < PARTY_SIZE; j++) {
      if (i < 2) {
        if (isValidSlot(party[j])) {
          indexes[i] = j
          break
        }
      } else {
        if (isValidSlot(party[j]) && indexes[i - 2] !== j) {
          indexes[i] = j
          break
        }
        // No valid mons were found. Add the empty slot. (battle_controllers.c:663-667)
        indexes[i] = indexes[i - 2] === 0 ? 1 : 0
      }
    }
  }
  if (flags & BATTLE_TYPE_TWO_OPPONENTS) {
    indexes[1] = 0
    indexes[3] = 3
  }
  return indexes
}

/** A double battle starts two battlers per side; an invalid player slot is marked
 * absent per battle_main.c:3327-3330, so the player side needs at least 1 valid mon
 * while the opponent side needs 2. */
export function assertTwoValidPerSide(playerRoster: SimPartyMon[], opponentRoster: SimPartyMon[]): void {
  const playerValid = playerRoster.filter((slot) => isValidSlot(slot)).length
  const opponentValid = opponentRoster.filter((slot) => isValidSlot(slot)).length
  if (playerValid < 1) {
    throw new Error(`buildBattleState: the player side has ${playerValid} valid mon(s); a double battle needs at least 1`)
  }
  if (opponentValid < 2) {
    throw new Error(`buildBattleState: the opponent side has ${opponentValid} valid mon(s); a double battle needs at least 2`)
  }
}
