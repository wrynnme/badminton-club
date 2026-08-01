# Cross-team round robin for tournament classes — design

- **Date:** 2026-08-01
- **Status:** approved for planning
- **Surface:** tournament admin, `mode = competition` — Settings → Event Classes, and the `กลุ่ม` tab
- **User-facing:** yes → changelog + minor version bump

## Problem

An owner running a two-team tournament wants each pair to meet **every pair from the
other team** in its class. Pair "บี-แป้ง" of team นมข้น should play all five opposing
BG pairs — five matches — and never a teammate.

The system cannot express this today. Class play runs through groups, and groups carry
the **cross-team rule**: no two pairs from the same team may share a group. That caps a
group at *(number of teams)* pairs, so with two teams a group holds two pairs and each
pair plays exactly one match. Setting a larger `pairs_per_group` does not help — it
lowers the group count, and `balancedTeamGroupAssignment` then refuses outright:

> ทีม … ส่ง 5 คู่ เกินจำนวนกลุ่ม (1) — เพิ่ม pairs_per_group หรือลดคู่

Live example (tournament `c46a7998`): BG 10 pairs (5+5), N 10 (5+5), S 6 (3+3), all
three classes `group_only`. Best case today is 13 matches for the whole tournament,
one per pair. What the owner wants is 59 — 25 + 25 + 9.

The matchmaking itself already exists: `generateAllPairMatches` (`scheduling.ts:39`)
pairs every competitor of one team against every competitor of another, and
`balancedRoundRobin(5,5)` really does return all 25 combinations. Class mode simply
never calls it with real teams — it maps each pair to a singleton team
(`classes.ts:563,707`) to get a within-group round robin instead.

## Decisions

Settled by grilling, 2026-08-01:

1. **A new class format, not a switch on the cross-team rule.** An earlier proposal
   (`allow_intra_team_group`) was rejected once the intent was clear: it would let
   teammates meet, which is the opposite of what is wanted.
2. **Two new formats**, mirroring the existing group pair: cross-team only, and
   cross-team followed by knockout. Which one applies is per class, alongside the
   three that exist (`group_only`, `group_knockout`, `knockout_only`).
3. **Three or more teams:** a pair meets every pair of *every* other team. Five pairs
   each across three teams → ten matches per pair, 75 per class. This is what
   `generateAllPairMatches` already does; no extra work.
4. **Knockout continuation follows the class's own setting** — `advance_count` top
   pairs of the class advance.
5. **Unbalanced classes warn, never block.** When teams enter different pair counts,
   pairs from the smaller team play more matches than those from the larger one, so
   league points are not strictly comparable. The class still runs; the UI says so.
6. **Standings rank the whole class.** Legitimate here — every pair met the same
   opponents — unlike cross-group ranking, which `classes.ts:840-842` refuses because
   pairs in different groups never met.

## Architecture

### The shape that makes this cheap

A cross-team class is modelled as **one group containing the entire class**, not as
"no groups". Group membership is already implicit in `matches.group_id`
(`classes.ts:20-23`), and every downstream consumer — standings, knockout seeding, the
class tab, the queue, the public pages — reads through that. Giving the class a single
group means all of them keep working untouched; only *which matches get created inside
the group* changes.

So the difference between a group class and a cross-team class collapses to one line:

| | groups built by | matches inside a group |
| --- | --- | --- |
| `group_only` / `group_knockout` | `balancedTeamGroupAssignment` (cross-team rule) | `generateAllPairMatches` over **singleton** teams → everyone meets everyone |
| `cross_team_only` / `cross_team_knockout` | one group, all pairs | `generateAllPairMatches` over **real** teams → everyone meets every opponent, no teammates |

### Changes

**DB** — extend the `tournament_classes.format` CHECK to accept `cross_team_only` and
`cross_team_knockout`. `pairs_per_group` becomes irrelevant for those two; the column
keeps its NOT NULL default rather than growing a conditional constraint.

**`generateGroupsForClassAction`** — for a cross-team format, skip
`balancedTeamGroupAssignment` entirely and create exactly one group holding every pair
of the class, then delegate to match generation as it already does.

**`generatePairMatchesForClassAction`** — for a cross-team format, build the
`teamPairs` argument from each pair's real `team_id` instead of the singleton mapping.
Everything after that (match rows, `reserveMatchNumbers`, insert) is unchanged.

**`generateKnockoutForClassAction`** — accept the cross-team formats wherever
`group_knockout` is accepted. Its existing "top N per group" logic already produces
"top N of the class" when the class has one group, so the seeding path itself needs no
new branch.

**UI** — `class-manager.tsx` gains the two formats in its picker and hides
`pairs_per_group` when one is selected. `class-group-stage.tsx` labels the single group
as the class rather than "กลุ่ม 1", and shows the imbalance warning when team pair
counts differ. Both need TH + EN keys.

**Warning copy** names the actual numbers — how many matches each side's pairs will
play — rather than a vague caution.

## Error handling

- A class with pairs from only one team produces no cross-team matches at all.
  Generation must refuse with a clear message rather than creating an empty group.
- A class with fewer than two pairs behaves as it does today: nothing to generate.
- Regenerating wipes the class's existing groups and matches, exactly as the group path
  already does — the destructive-regeneration warning already on screen still applies.

## Testing

- **vitest** — the team-grouping helper for cross-team classes: pairs grouped by real
  team, single-team classes rejected, three-team fan-out counts (5+5+5 → 75), and
  imbalance detection (5+5+3 → per-pair match counts of 8/8/10).
- Existing `class-grouping` tests must stay green: the group formats are untouched.
- **Live check** on tournament `c46a7998` after implementation: set BG to cross-team,
  generate, confirm 25 matches, confirm pair "บี-แป้ง" appears in exactly five of them
  and shares none with a teammate.

## Out of scope

- Changing how the cross-team rule works for the existing group formats.
- `allow_intra_team_group` — rejected in decision 1.
- Rebalancing standings for unbalanced classes (win-rate ranking instead of points).
  The warning is the whole treatment for now.
- Migrating tournament `c46a7998` itself — the owner switches the format by hand once
  this ships.
