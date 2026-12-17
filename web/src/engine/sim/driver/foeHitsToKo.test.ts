/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'

import { foeHitsToKo, type FoeHitsToKoOptions } from './foeHitsToKo'

const NONE: FoeHitsToKoOptions = {
  sashOrSturdyAtFull: false,
  multiHit: false,
  sitrus: false,
  ripen: false,
  leftovers: false,
}

describe('pl1218t: foeHitsToKo', () => {
  it('counts plain hits to KO and caps at 4', () => {
    expect(foeHitsToKo(55, 100, 100, NONE)).toBe(2)
    expect(foeHitsToKo(40, 100, 100, NONE)).toBe(3)
    // 25 needs 4 hits exactly; 10 takes more than 4 so the cap reports 4.
    expect(foeHitsToKo(25, 100, 100, NONE)).toBe(4)
    expect(foeHitsToKo(10, 100, 100, NONE)).toBe(4)
    // Negative case: a zero or negative roll never KOs, so it is capped at 4.
    expect(foeHitsToKo(0, 100, 100, NONE)).toBe(4)
    expect(foeHitsToKo(-5, 100, 100, NONE)).toBe(4)
  })

  it('Sitrus Berry heals once at <= half HP (ceil threshold floor(maxHp/2))', () => {
    // 100 - 55 = 45 <= 50, +25 = 70; 70 - 55 = 15; third hit KOs.
    expect(foeHitsToKo(55, 100, 100, { ...NONE, sitrus: true })).toBe(3)
    // Negative case: without Sitrus the same roll is a 2HKO.
    expect(foeHitsToKo(55, 100, 100, NONE)).toBe(2)
    // Negative case: hp above half does not trigger Sitrus (100 - 49 = 51 > 50).
    expect(foeHitsToKo(49, 100, 100, { ...NONE, sitrus: true })).toBe(3)
    expect(foeHitsToKo(49, 100, 100, NONE)).toBe(3)
  })

  it('Ripen doubles the Sitrus heal (floor(maxHp*25/100) * 2)', () => {
    // d 45: hit 2 leaves 10 <= 50 -> Sitrus 25 -> 35 -> hit 3 KOs (3 hits).
    expect(foeHitsToKo(45, 100, 100, { ...NONE, sitrus: true })).toBe(3)
    // Ripen: hit 2 heals 50 -> 60; hit 3 leaves 15 -> hit 4 KOs (4 hits).
    expect(foeHitsToKo(45, 100, 100, { ...NONE, sitrus: true, ripen: true })).toBe(4)
    // Same as no item 3 hits without the berry.
    expect(foeHitsToKo(45, 100, 100, NONE)).toBe(3)
    // Odd maxHp 98, d 73: floor(98*25/100)=24, doubled = 48 (NOT floor(98*50/100)=49):
    // 98-73=25 -> +48 = 73; hit 2 leaves 0 -> 2 hits. A 49 heal would leave 1 HP and need 3.
    expect(foeHitsToKo(73, 98, 98, { ...NONE, sitrus: true, ripen: true })).toBe(2)
  })

  it('Leftovers heals max(1, floor(maxHp/16)) after every surviving hit', () => {
    // 100 - 55 = 45 (+6 = 51); 51 - 55 KOs on the second hit.
    expect(foeHitsToKo(55, 100, 100, { ...NONE, leftovers: true })).toBe(2)
    // d 35: 100-35=65 (+6=71); 71-35=36 (+6? no: 36+6=42); 42-35=7 (+6=13); 13-35 KOs on hit 4.
    expect(foeHitsToKo(35, 100, 100, NONE)).toBe(3)
    expect(foeHitsToKo(35, 100, 100, { ...NONE, leftovers: true })).toBe(4)
    // Negative case: tiny maxHp still heals the 1 HP minimum (battle_util.c:5710-5712).
    // maxHp 10, d 4: 10-4=6 +1=7; 7-4=3 +1=4; 4-4=0 => 3 hits, same as no item.
    expect(foeHitsToKo(4, 10, 10, { ...NONE, leftovers: true })).toBe(3)
    // maxHp 10, d 3: no item 4 hits (10->7->4->1->KO on hit 4); +1 each hit -> 4 cap too.
    expect(foeHitsToKo(3, 10, 10, { ...NONE, leftovers: true })).toBe(4)
    // A cap at maxHp: maxHp 10, d 1, starting at 10 never exceeds maxHp.
    expect(foeHitsToKo(1, 10, 10, { ...NONE, leftovers: true })).toBe(4)
  })

  it('Focus Sash / Sturdy at full HP converts the first single hit to 1 HP', () => {
    // 120% single hit: hit 1 leaves 1 HP, hit 2 KOs.
    expect(foeHitsToKo(120, 100, 100, { ...NONE, sashOrSturdyAtFull: true })).toBe(2)
    // Negative case: same roll without the Sash is a one-hit KO.
    expect(foeHitsToKo(120, 100, 100, NONE)).toBe(1)
    // Negative case: not at full HP, so the Sash flag is false and it is a 1HKO.
    expect(foeHitsToKo(120, 99, 100, NONE)).toBe(1)
  })

  it('a multi-hit move KOs through Focus Sash / Sturdy at full HP', () => {
    // Summed multi-hit roll 120 >= 100: the first hit total breaks the Sash.
    expect(foeHitsToKo(120, 100, 100, { ...NONE, sashOrSturdyAtFull: true, multiHit: true })).toBe(1)
    // Negative case: a non-KO multi-hit roll still takes 2 hits (100-120 would KO;
    // 60: 100-60=40, 40-60 KOs on hit 2).
    expect(foeHitsToKo(60, 100, 100, { ...NONE, sashOrSturdyAtFull: true, multiHit: true })).toBe(2)
  })

  it('Sash + Sitrus + Leftovers combine after the first hit', () => {
    // 100 - 120 -> Sash leaves 1; Sitrus (1 <= 50) heals 25 -> 26; Leftovers +6 -> 32;
    // hit 2: 32 - 120 KOs (Sitrus already used).
    expect(
      foeHitsToKo(120, 100, 100, {
        ...NONE,
        sashOrSturdyAtFull: true,
        sitrus: true,
        leftovers: true,
      }),
    ).toBe(2)
  })
})
