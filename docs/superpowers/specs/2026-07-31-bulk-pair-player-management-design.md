# Bulk pair/player management — design

- **Date:** 2026-07-31
- **Status:** approved for planning (design reviewed by user; implementation plan not yet written)
- **Surface:** tournament admin — tab `ทีม` (`team-manager.tsx`) and tab `คู่` (`pair-manager.tsx`)
- **User-facing:** yes → changelog + version bump (minor) required at implementation time
- **Amended 2026-12-27:** a pair that is in any match can no longer be deleted. This replaces the original "delete the pair and clear its whole class" rule (decisions 3, 4, 9, 12 and everything derived from them). The single-pair guard shipped in v0.61.0 (`deletePairAction` + `pair-delete-dialog.tsx`). Deleting players (decision 8) is **waiting for the owner's decision**.

## Problem

Managing a roster today is one-click-per-row and one-direction-only:

- Deleting pairs is one at a time, with **no confirmation at all** (`pair-manager.tsx:174-186` fires `deletePairAction` straight from the icon button). *(Fixed in v0.61.0.)*
- A pair cannot be edited after creation. `pairs.ts` exports only `createPairAction` and `deletePairAction` — changing a pair's name, class, or members means deleting and re-creating it.
- Player editing is inline inside the row (`team-manager.tsx:190-240`): a text input plus a level select crammed into a list row, awkward on phones.
- Nothing can be acted on in batch except check-in, which is all-or-nothing per team (`bulkCheckInTeamAction`).

Worse, the current delete path corrupts data silently. Verified against the live schema:

| FK | delete rule |
| --- | --- |
| `matches.pair_a_id` / `pair_b_id` → `pairs` | SET NULL |
| `pairs.player_id_1` / `player_id_2` → `team_players` | SET NULL |
| `matches.next_match_id` / `loser_next_match_id` → `matches` | SET NULL |

So deleting a pair that has matches leaves its matches in place with a null side, scores and `winner_id` still recorded but no longer attributable. Deleting a player who is in a pair leaves a one-member pair that still competes. Nothing errors, nothing warns.

## Decisions

Settled during the grilling session; each line is a decision, not a preference.

1. **Both entities** — pairs and players get the same treatment.
2. **"Delete all" is team-scoped** — the button lives in a team card and never reaches beyond that team.
3. **A pair that is in any match cannot be deleted** *(amended 2026-12-27)* — any status counts (pending, in progress, completed) and either side counts. If the number of matches cannot be read, the delete is refused as well. This is what keeps orphan match rows from appearing; no delete ever removes a match.
4. **A pair delete touches nothing but the pair** *(amended 2026-12-27)* — groups, matches and brackets are never cleared as a side effect. A pair that withdraws stays in place and its remaining matches are recorded according to the event's rules. Known consequence: the app has no control that only clears a schedule (regenerating one includes every pair again), so a pair added by mistake cannot be removed once its schedule exists, short of deleting the whole class before any of its matches starts.
5. **Bulk actions offered:** delete selected · move selected pairs to another class · set level on selected players · check in / undo check-in on selected players.
6. **Per-pair dialog edits:** pair name · class · swap either member · delete from inside the dialog.
7. **Players lose inline editing** — name and level move into a dialog; the check-in button stays in the row.
8. **Deleting a player: ⏳ waiting for the owner's decision** *(reopened 2026-12-27)* — the original rule (delete the player's pairs and clear those classes) was the mirror of the old decision 4 and no longer holds. Until it is decided, the shipped behaviour stands: `removeTeamPlayerAction` leaves a one-member pair behind (FK SET NULL). Do not build the player variant below before this is settled.
9. **`sports_day` follows the same rule** *(amended 2026-12-27)* — the check is on the pair's own matches, so classes and divisions play no part in it.
10. **Destructive confirmation = dialog with a checkbox**, not `window.confirm`. Every count shown in it comes from a real query, never an estimate.
11. **Moving a class is refused once the pair has matches.** Same rule applies to swapping a member — both are only allowed while the pair has not played. Otherwise recorded results would silently belong to someone else.
12. **Bulk deletes run in one Postgres transaction (RPC) that re-checks the match rule; edits run as ordinary server actions** *(amended 2026-12-27)*. All-or-nothing: if any selected pair is in a match, nothing is deleted and those pairs are named. Checking and deleting in one transaction also closes the small gap the single-pair action has between its count and its delete. Bulk edits are idempotent, so a partial failure is recoverable by retrying.

## Architecture

### DB — two new RPCs

```
bulk_delete_tournament_pairs(p_tournament_id uuid, p_pair_ids uuid[])   returns jsonb
bulk_delete_tournament_players(p_tournament_id uuid, p_player_ids uuid[]) returns jsonb
```

*(Amended 2026-12-27.)* `bulk_delete_tournament_players` is on hold until decision 8 is settled. The pairs RPC runs as `SECURITY DEFINER`, service-role only, matching the existing RPC convention (`record_match_score`, `start_match_atomic`, …). In one transaction:

1. Lock the selected `pairs` rows and check that all of them belong to the tournament.
2. Find the ones that appear in `matches.pair_a_id` or `matches.pair_b_id`, in any status. If there is even one, delete nothing and return their ids.
3. Otherwise delete the pairs. Matches and groups are never touched.

It returns `{deleted_pairs, blocked_pair_ids[]}` so the caller can write a truthful audit entry, or none at all when nothing was deleted.

### Server actions

New, in `src/lib/actions/pairs.ts` unless noted:

| action | notes |
| --- | --- |
| `previewDeletionImpactAction` | read-only: how many selected pairs can be deleted, and which are blocked by how many matches; feeds the confirm dialog |
| `deletePairAction` | ✅ shipped v0.61.0 — refuses when the pair is in any match or the count is unknown |
| `bulkDeletePairsAction` | wraps `bulk_delete_tournament_pairs` |
| `bulkDeletePlayersAction` (`tournaments.ts`) | ⏳ on hold — decision 8 |
| `updatePairAction` | name / class / members; refuses class or member changes when the pair has matches |
| `bulkUpdatePairsClassAction` | all-or-nothing: if any selected pair has matches, the whole batch is refused and the offending pairs are named |
| `bulkUpdatePlayersLevelAction` (`tournaments.ts`) | recomputes `pair_level` for affected pairs |
| `bulkCheckInPlayersAction` (`tournaments.ts`) | selected players only; idempotent like the existing team-wide version |

All go through `assertCanEdit`, write one summarising `audit_logs` row (`"ลบ 12 คู่ — ทีม A"`), and revalidate via the existing `revalidateAllTournamentPaths`.

`bulkUpdatePlayersLevelAction` must recompute `pairs.pair_level` for every pair containing a touched player — `pair_level` is a stored sum, not a view, so it goes stale otherwise.

### Components

New, shared by both tabs:

- `bulk-action-bar.tsx` — appears when ≥1 row is selected: count, the action buttons valid for that entity, and a clear-selection control.
- `confirm-destructive-dialog.tsx` — for bulk deletes: title, the counts from `previewDeletionImpactAction`, a checkbox that must be ticked before the confirm button enables. When any selected pair is blocked it names them and offers no delete button. A single pair uses the shipped `pair-delete-dialog.tsx`, which follows the same rule without the checkbox.

New, per entity: `pair-edit-dialog.tsx`, `player-edit-dialog.tsx`.

Modified:

- `pair-manager.tsx` — checkbox per pair, "เลือกทั้งหมด" in the header, a "ลบคู่ทั้งหมด" button on the team card, and an explicit edit affordance opening the dialog. Clicking the row body must not open the dialog: rows already carry a checkbox, player links and a schedule link, and a whole-row target would swallow them. The existing per-row delete icon goes through `pair-delete-dialog.tsx` (shipped v0.61.0), as does the delete button inside the edit dialog.
- `team-manager.tsx` — checkbox per player, "เลือกทั้งหมด", "ลบผู้เล่นทั้งหมด" button (⏳ the delete parts wait for decision 8); inline name/level editing is removed in favour of the dialog; the check-in button stays.

Both the "delete all" button and select-all-then-delete are kept (user's call) and both route through the same confirm dialog — there is no path to a destructive write that skips it.

### i18n

New keys under the `tournament` catalog (`bulkBar.*`, `confirmDelete.*`, `pairEditDialog.*`, `playerEditDialog.*`) in **both** `messages/th/*` and `messages/en/*`. TH is authoritative; keys are verified for parity before build, since TypeScript does not catch missing ones.

## Error handling

- Refusals (class move / member swap on a played pair) return a translated error and change nothing — partial application across a bulk selection is not allowed; the action reports how many were skipped and why.
- Deleting a pair that is in a match, or whose matches cannot be counted, returns a translated error (one message for each case), changes nothing and writes no audit row.
- RPC failure rolls the whole delete back; the action surfaces the failure and writes no audit row.
- The confirm dialog re-reads impact counts when opened, so a stale tab cannot confirm against numbers that have since changed.

## Testing

- **vitest** — the match rule for deletes (no match, side A, side B only, finished matches, unreadable count), the played/not-played refusal predicate, and `pair_level` recomputation. Pure functions, extracted so they are testable without a DB.
- **SQL** — RPC verified against a throwaway tournament: counts returned match rows actually removed, one blocked pair in the selection leaves zero rows deleted, and matches and groups are unchanged either way.
- **e2e (Playwright, net-zero)** — select two pairs without matches → delete → confirm dialog shows correct counts → pairs gone, players still in the team; then select a pair with a match → no delete button, schedule unchanged → seeded rows removed in teardown.

## Out of scope

- Moving a pair between groups by hand (discussed, not requested here).
- Undo / soft-delete. Deletes are permanent; the match rule and the confirm dialog are the only safety nets.
- Bulk editing player names, roles, or `csv_id` — `updateTeamPlayerAction` only accepts `display_name` and `level_id` today, and widening it is not part of this work.
- Any change to `sports_day` division semantics.
