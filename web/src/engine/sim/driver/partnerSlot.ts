// In-game partner battles (BATTLE_TYPE_INGAME_PARTNER): the game's own AI picks
// battler 2's action (battle_controller_player_partner.c PlayerPartnerHandleChooseAction);
// stepTurn runs it when `slotActions?.[2] === undefined` (session.ts:712-726), so the
// player loops must neither apply a player choice for battler 2 nor pass a null entry
// (`null` is not `undefined`). The joint search may keep modelling battler 2 as a
// player choice in its lookahead; this only changes who acts in the real game.

import { BATTLE_TYPE_INGAME_PARTNER, hasFlag } from '../constants'
import type { ChosenAction } from '../turnOrder'
import type { BattleSession } from './session'

/** True when battler 2 is an in-game partner controlled by the game's AI. */
export function partnerControlsSlot2(session: BattleSession): boolean {
  return hasFlag(session.state.battleTypeFlags, BATTLE_TYPE_INGAME_PARTNER)
}

/** The `slotActions` argument for `stepTurn`: `{ 2: action }` when the player
 * picks battler 2's action, or `undefined` so the partner AI picks it (not
 * `{ 2: null }`: session.ts:718 only runs the partner AI on `=== undefined`). */
export function playerSlot2Action(
  session: BattleSession,
  action: ChosenAction | null,
): { 2: ChosenAction | null } | undefined {
  return partnerControlsSlot2(session) ? undefined : { 2: action }
}
