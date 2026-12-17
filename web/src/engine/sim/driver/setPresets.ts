// Nature/EV presets the shared-set builder tries for each ability. Order matters
// for ties: the two offensive presets stay first so ties keep their choice.
import type { StatKey } from '../../types'
import { EV_TEMPLATES } from './solver'

export interface VariantPreset { nature: string; evs: Partial<Record<StatKey, number>> }

export const PRESETS: readonly VariantPreset[] = [
  { nature: 'NATURE_ADAMANT', evs: EV_TEMPLATES.atkSpe! },
  { nature: 'NATURE_MODEST', evs: EV_TEMPLATES.spaSpe! },
  { nature: 'NATURE_ADAMANT', evs: EV_TEMPLATES.hpAtk! },
  { nature: 'NATURE_MODEST', evs: EV_TEMPLATES.hpSpa! },
]
