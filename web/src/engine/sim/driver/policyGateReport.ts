import { TEAM_PURPOSES, type TeamPurpose } from './teamLayer'
import type { FightClassification, PolicySummary } from './policyComparison'

export const POLICY_GATE_Z = 1.96

/** Game `g` (1-based) plays on this seed, exactly like `scoreTeam`
 * (solver.ts:459). One function so both policies cannot disagree. */
export function gameSeed(seedOffset: number, game: number): number {
  return seedOffset + game * 1000
}

export interface FightMeasurement {
  key: string
  trainer: string
  kind: string
  role: PolicySummary
  expectimax: PolicySummary
  classification: FightClassification
  logFiles: string[]
}

export interface GateReportInput {
  games: number
  maxTurns: number
  seedOffset: number
  /** Directory the log files were written to, as it should appear in the report. */
  logDir: string
  /** Fights measured so far, in fixture order. */
  fights: FightMeasurement[]
}

const pct = (value: number): string => `${(value * 100).toFixed(1)}%`

function tableRow(cells: string[]): string {
  return `| ${cells.join(' | ')} |`
}

function switchBreakdown(summary: PolicySummary): string {
  const entries = Object.entries(summary.aiSwitchByThing).sort((a, b) => b[1] - a[1])
  if (entries.length === 0) return 'none'
  return entries.map(([thing, count]) => `${thing}=${count}`).join(', ')
}

function purposeBreakdown(counts: Record<TeamPurpose, number>): string {
  const entries = TEAM_PURPOSES.filter((purpose) => (counts[purpose] ?? 0) > 0).map(
    (purpose) => `${purpose}=${counts[purpose]}`,
  )
  return entries.length === 0 ? 'none' : entries.join(', ')
}

/** Renders the gate report from measured results only. There is deliberately no
 * overall pass/fail line: a pass needs a human reading of the logs too. */
export function renderGateReport(input: GateReportInput): string {
  const lines: string[] = []
  if (input.games < 80) {
    lines.push(`SMOKE RUN: ${input.games} games per policy; this is not the gate measurement.`, '')
  }
  lines.push('# Role policy gate report', '')
  lines.push(
    'Written by `web/src/engine/sim/driver/policyComparison.test.ts` from the measured results. Nothing here is typed by hand.',
    '',
  )
  lines.push(`- Games per policy: ${input.games}`)
  lines.push(`- Turn cap: ${input.maxTurns}`)
  lines.push(
    `- Seeds: \`seedOffset + g * 1000\` for game g, seedOffset ${input.seedOffset} (game 1 = ${gameSeed(input.seedOffset, 1)}); both policies use the same seed per game.`,
  )
  lines.push(`- Wilson z: ${POLICY_GATE_Z}`)
  lines.push('- Fixture: `docs/battle-sim/role-policy-test-fights.json`')
  lines.push('')

  const hasLegacySummary = input.fights.some(
    (fight) =>
      fight.role.positiveStage === undefined || fight.expectimax.positiveStage === undefined,
  )

  lines.push('## Definitions', '')
  lines.push(
    '- A game counts as won only on `WON`; a capped game (`MAX_TURNS`) counts as not won.',
  )
  lines.push(
    '- Boosting move: a move `boostStatsOf` recognises as a self-boost, or a STATUS move targeting the user whose effect matches `^EFFECT_(DEFENSE|SPECIAL_DEFENSE)_UP(_2|_3)?$` (Iron Defense is `EFFECT_DEFENSE_UP_2`).',
  )
  lines.push(
    '- `available`: turns where our active mon is alive and a legal USE_MOVE choice is a boosting move.',
  )
  lines.push('- `used`: turns where the chosen move is a boosting move.')
  lines.push(
    '- `boosted`: turns where our active mon at decision time has any of stat stages 1..5 above neutral and has itself used a boosting move since its current switch-in.',
  )
  lines.push(
    '- `attacked while boosted`: boosted turns where the chosen move\'s split is not STATUS.',
  )
  lines.push(
    '- `any positive stage`: turns where our active mon at decision time has any of stat stages 1..5 above neutral, whatever raised them (passive raises and Baton-Passed stages included).',
  )
  lines.push(
    '- `baton boost step fired`: turns where the role policy\'s own trace slice holds a `support`/`setup` decision -- the Baton Pass own-boost step chose the move, even if the move was then cancelled. It is read from the role policy\'s trace, so the expectimax row is always `-`.',
  )
  lines.push(
    '- `boost passes`: turns where the chosen move\'s effect is `EFFECT_BATON_PASS`, the active mon is boosted at decision time and has itself boosted since its current switch-in. Team-layer and role-layer pivots both count.',
  )
  lines.push(
    '- `boost received`: of those passes, the ones that executed and where, at our next decision, a different party slot is active, alive, and still above neutral in at least one stat the passer was above neutral in. A receiver that faints before the next decision, or a battle that ends first, is not counted.',
  )
  if (hasLegacySummary) {
    lines.push(
      '- Measurements without an `Any positive stage` value predate the own-boost definition: their `Boosted` and `Attacked boosted` count any positive stage in stats 1..5, passive and Baton-Passed raises included.',
    )
  }
  lines.push(
    '- AI voluntary switches: turns where the AI\'s selection-time action is `SWITCH`, broken down by what our policy did that turn (a move id, `SWITCH`, or `NONE`). Replacements after a faint and pivot moves are not counted.',
  )
  lines.push(
    '- `team` voluntary switch: a turn whose own trace slice holds a `team`-tagged decision with that purpose, and whose chosen action is a switch -- a `SWITCH` action or a pivot move carrying `switchTo`. The chosen switch counts even if a pivot then misses or is cancelled. Faint replacements and role-layer pivots carry no `team` tag and are not counted.',
  )
  lines.push(
    '- `team` turns without switch: a `team`-tagged decision whose chosen action is not a switch (for example `sacrifice` leaving the active mon in as fodder). Kept apart so the switch columns stay honest.',
  )
  lines.push(
    '- `stay-test turns`: turns where a read-only probe of the same stay test the team layer runs (`stayTest(session, readPredictions(session, DEFAULT_SAFETY_PCT))`, before the policy runs, role policy only) returned `stay`. `stay with outspeeding KO` also returned `outspeedsWithKo`, so every purpose is skipped. `preserve fired on a stay turn` is a stay turn without an outspeeding KO whose trace shows `team`/`preserve`.',
  )
  lines.push(
    '- Stay-test limit: these count turns where the stay test closed the purposes. They do not say a purpose would have switched on that turn, so they are an upper bound on "switches blocked by the stay test"; the exact counterfactual cannot be measured without changing `teamLayer.ts`, which is out of scope.',
  )
  lines.push(
    '- `ms/game` is wall time per game. It was measured with six fights running in parallel on 8 cores, so it is contested. For role games the stay-probe wall time is subtracted; the probe adds time to role games only.',
  )
  lines.push(
    '- Turn 1 action: the role policy\'s choice on the first turn -- `SWITCH` for a hard switch, `NONE` for a null choice, otherwise the chosen move id (a pivot move is reported by its move id).',
  )
  lines.push(
    '- Classification: `uninformative` when both win rates are strictly under 20%; otherwise `role>=expectimax` or `role<expectimax` from the raw win rates.',
  )
  lines.push('')

  lines.push('## Results', '')
  lines.push(
    tableRow([
      'Fight',
      'Policy',
      'Wins',
      'Games',
      'Rate',
      'Wilson low',
      'Wilson high',
      'ms/game',
      'Capped',
      'Available',
      'Used',
      'Boosted',
      'Attacked boosted',
      'Any positive stage',
    ]),
  )
  lines.push(tableRow(Array(14).fill('---')))
  for (const fight of input.fights) {
    for (const summary of [fight.role, fight.expectimax]) {
      lines.push(
        tableRow([
          fight.key,
          summary.policy,
          String(summary.wins),
          String(summary.games),
          pct(summary.rate),
          Math.max(0, summary.lower).toFixed(3),
          summary.upper.toFixed(3),
          summary.msPerGame.toFixed(1),
          String(summary.capped),
          String(summary.available),
          String(summary.used),
          String(summary.boosted),
          String(summary.attackedWhileBoosted),
          summary.positiveStage === undefined ? '-' : String(summary.positiveStage),
        ]),
      )
    }
  }
  lines.push('')

  lines.push('## AI voluntary switches', '')
  lines.push(tableRow(['Fight', 'Policy', 'AI switches', 'Our action on those turns']))
  lines.push(tableRow(Array(4).fill('---')))
  for (const fight of input.fights) {
    for (const summary of [fight.role, fight.expectimax]) {
      lines.push(
        tableRow([
          fight.key,
          summary.policy,
          String(summary.aiSwitches),
          switchBreakdown(summary),
        ]),
      )
    }
  }
  lines.push('')

  lines.push('## Baton Pass own boosts', '')
  lines.push(
    tableRow(['Fight', 'Policy', 'Own-boost step fired', 'Boost passes', 'Boost received']),
  )
  lines.push(tableRow(Array(5).fill('---')))
  for (const fight of input.fights) {
    for (const summary of [fight.role, fight.expectimax]) {
      lines.push(
        tableRow([
          fight.key,
          summary.policy,
          summary.policy === 'expectimax'
            ? '-'
            : summary.batonBoostFired === undefined
              ? '-'
              : String(summary.batonBoostFired),
          summary.batonBoostPasses === undefined ? '-' : String(summary.batonBoostPasses),
          summary.batonBoostReceived === undefined ? '-' : String(summary.batonBoostReceived),
        ]),
      )
    }
  }
  lines.push('')

  lines.push('## Team layer (role policy)', '')
  lines.push(
    tableRow([
      'Fight',
      ...TEAM_PURPOSES,
      'Team turns without switch',
      'Stay-test turns',
      'Stay with outspeeding KO',
      'Preserve fired on a stay turn',
    ]),
  )
  lines.push(tableRow(Array(TEAM_PURPOSES.length + 5).fill('---')))
  for (const fight of input.fights) {
    const summary = fight.role
    lines.push(
      tableRow([
        fight.key,
        ...TEAM_PURPOSES.map((purpose) =>
          summary.teamSwitches === undefined ? '-' : String(summary.teamSwitches[purpose] ?? 0),
        ),
        summary.teamTurnsWithoutSwitch === undefined
          ? '-'
          : purposeBreakdown(summary.teamTurnsWithoutSwitch),
        summary.teamStayTurns === undefined ? '-' : String(summary.teamStayTurns),
        summary.teamStayOutspeedTurns === undefined
          ? '-'
          : String(summary.teamStayOutspeedTurns),
        summary.teamStayPreserveFired === undefined
          ? '-'
          : String(summary.teamStayPreserveFired),
      ]),
    )
  }
  lines.push('')

  lines.push('## Turn 1 actions (role policy)', '')
  lines.push(tableRow(['Fight', 'Turn 1 action counts']))
  lines.push(tableRow(Array(2).fill('---')))
  for (const fight of input.fights) {
    const actions = fight.role.turn1Actions
    let cell = '-'
    if (actions !== undefined) {
      const entries = Object.entries(actions).sort((a, b) => b[1] - a[1])
      cell = entries.length === 0 ? 'none' : entries.map(([action, count]) => `${action}=${count}`).join(', ')
    }
    lines.push(tableRow([fight.key, cell]))
  }
  lines.push('')

  lines.push('## Classification', '')
  lines.push(tableRow(['Fight', 'Role rate', 'Expectimax rate', 'Classification']))
  lines.push(tableRow(Array(4).fill('---')))
  for (const fight of input.fights) {
    lines.push(
      tableRow([fight.key, pct(fight.role.rate), pct(fight.expectimax.rate), fight.classification]),
    )
  }
  lines.push('')

  const wilsonText = (summary: PolicySummary): string =>
    `[${Math.max(0, summary.lower).toFixed(3)}, ${summary.upper.toFixed(3)}]`
  const informative = input.fights.filter((fight) => fight.classification !== 'uninformative')
  const roleBehind = input.fights.filter((fight) => fight.classification === 'role<expectimax')
  lines.push('## Informative fights where the role policy wins less often', '')
  lines.push(`Informative fights (classification other than \`uninformative\`): ${informative.length}.`, '')
  if (roleBehind.length === 0) {
    lines.push('No informative fight has the role policy winning less often than expectimax.')
  } else {
    for (const fight of roleBehind) {
      const disjoint =
        fight.role.upper < fight.expectimax.lower || fight.expectimax.upper < fight.role.lower
      lines.push(
        `- ${fight.key}: role ${fight.role.wins}/${fight.role.games}, Wilson ${wilsonText(fight.role)}; expectimax ${fight.expectimax.wins}/${fight.expectimax.games}, Wilson ${wilsonText(fight.expectimax)}; intervals ${disjoint ? 'do not overlap' : 'overlap'}.`,
      )
    }
  }
  lines.push('')
  lines.push(
    'This checks only the "at least as often as expectimax on every informative fight" part of Step 2.0b. "Clearly more" on the stall fight and where Mr. Mime\'s boosts decide, and the reading of the battle logs, are not evaluated here; no overall verdict is given.',
  )
  lines.push('')

  lines.push('## Battle logs', '')
  if (input.fights.length === 0) {
    lines.push('- (none yet)')
  } else {
    for (const fight of input.fights) {
      for (const file of fight.logFiles) lines.push(`- ${fight.key}: \`${input.logDir}/${file}\``)
    }
  }
  lines.push('')
  return lines.join('\n')
}
