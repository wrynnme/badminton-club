# Bulk pair/player management — design

- **Date:** 2026-07-31
- **Status:** approved for planning (design reviewed by user; implementation plan not yet written)
- **Surface:** tournament admin — tab `ทีม` (`team-manager.tsx`) and tab `คู่` (`pair-manager.tsx`)
- **User-facing:** yes → changelog + version bump (minor) required at implementation time

## Problem

Managing a roster today is one-click-per-row and one-direction-only:

- Deleting pairs is one at a time, with **no confirmation at all** (`pair-manager.tsx:174-186` fires `deletePairAction` straight from the icon button).
- A pair cannot be edited after creation. `pairs.ts` exports only `createPairAction` and `deletePairAction` — changing a pair's name, class, or members means deleting and re-creating it.
- Player editing is inline inside the row (`team-manager.tsx:190-240`): a text input plus a level select crammed into a list row, awkward on phones.
- Nothing can be acted on in batch except check-in, which is all-or-nothing per team (`bulkCheckInTeamAction`).

Worse, the current delete path corrupts data silently. Verified against the live schema:

| FK | delete rule |
| --- | --- |
| `matches.pair_a_id` / `pair_b_id` → `pairs` | SET NULL |
| `pairs.player_id_1` / `player_id_2` → `team_players` | SET NULL |
| `matches.next_match_id` / `loser_next_match_id` → `matches` | SET NULL |

So deleting a pair that has played leaves its matches in place with a null side, scores and `winner_id` still recorded but no longer attributable. Deleting a player who is in a pair leaves a one-member pair that still competes. Nothing errors, nothing warns.

## Decisions

Settled during the grilling session; each line is a decision, not a preference.

1. **Both entities** — pairs and players get the same treatment.
2. **"Delete all" is team-scoped** — the button lives in a team card and never reaches beyond that team.
3. **Deletes take related matches with them** — no orphan match rows left behind.
4. **Blast radius of a delete = the whole class the pair sits in** — groups, matches and bracket for that class are cleared; the owner then re-runs "แบ่งกลุ่ม". Deleting only the pair's own matches would leave a half-played group table and a broken bracket, since `next_match_id` nulls out silently.
5. **Bulk actions offered:** delete selected · move selected pairs to another class · set level on selected players · check in / undo check-in on selected players.
6. **Per-pair dialog edits:** pair name · class · swap either member · delete from inside the dialog.
7. **Players lose inline editing** — name and level move into a dialog; the check-in button stays in the row.
8. **Deleting a player deletes the pairs they belong to** (and therefore clears those classes' tables) — the mirror of decision 4, so no half-pairs can exist.
9. **`sports_day` tournaments have no classes** — the equivalent blast radius there is the pair's **division**.
10. **Destructive confirmation = dialog with a checkbox**, not `window.confirm`. Every count shown in it comes from a real query, never an estimate.
11. **Moving a class is refused once the pair has matches.** Same rule applies to swapping a member — both are only allowed while the pair has not played. Otherwise recorded results would silently belong to someone else.
12. **Deletes run in one Postgres transaction (RPC); edits run as ordinary server actions.** Bulk edits are idempotent, so a partial failure is recoverable by retrying; a partial delete is not.

## Architecture

### DB — two new RPCs

```
bulk_delete_tournament_pairs(p_tournament_id uuid, p_pair_ids uuid[])   returns jsonb
bulk_delete_tournament_players(p_tournament_id uuid, p_player_ids uuid[]) returns jsonb
```

Both run as `SECURITY DEFINER`, service-role only, matching the existing RPC convention (`record_match_score`, `start_match_atomic`, …). In one transaction:

1. Resolve the affected scopes — `matches.class_id` for competition mode, `matches.division` for `sports_day`.
2. Delete matches in those scopes, then the groups in them (`matches.group_id` → `groups` is CASCADE, so group deletion alone would not be enough — matches outside a group, e.g. knockout rows, must be deleted explicitly).
3. Delete the pairs.
4. For the player variant: resolve the pairs first, run the shared logic, then delete the `team_players` rows.

Steps 1–3 live in one internal SQL helper that both RPCs call — the player path must not re-implement it.

Each returns `{deleted_pairs, deleted_players, deleted_matches, deleted_groups, scopes[]}` so the caller can write a truthful audit entry.

### Server actions

New, in `src/lib/actions/pairs.ts` unless noted:

| action | notes |
| --- | --- |
| `previewDeletionImpactAction` | read-only count of what a delete would remove; feeds the confirm dialog |
| `bulkDeletePairsAction` | wraps `bulk_delete_tournament_pairs` |
| `bulkDeletePlayersAction` (`tournaments.ts`) | wraps `bulk_delete_tournament_players` |
| `updatePairAction` | name / class / members; refuses class or member changes when the pair has matches |
| `bulkUpdatePairsClassAction` | all-or-nothing: if any selected pair has matches, the whole batch is refused and the offending pairs are named |
| `bulkUpdatePlayersLevelAction` (`tournaments.ts`) | recomputes `pair_level` for affected pairs |
| `bulkCheckInPlayersAction` (`tournaments.ts`) | selected players only; idempotent like the existing team-wide version |

All go through `assertCanEdit`, write one summarising `audit_logs` row (`"ลบ 12 คู่ + 30 แมตช์ — ทีม A"`), and revalidate via the existing `revalidateAllTournamentPaths`.

`bulkUpdatePlayersLevelAction` must recompute `pairs.pair_level` for every pair containing a touched player — `pair_level` is a stored sum, not a view, so it goes stale otherwise.

### Components

New, shared by both tabs:

- `bulk-action-bar.tsx` — appears when ≥1 row is selected: count, the action buttons valid for that entity, and a clear-selection control.
- `confirm-destructive-dialog.tsx` — title, the counts from `previewDeletionImpactAction`, a checkbox that must be ticked before the confirm button enables.

New, per entity: `pair-edit-dialog.tsx`, `player-edit-dialog.tsx`.

Modified:

- `pair-manager.tsx` — checkbox per pair, "เลือกทั้งหมด" in the header, a "ลบคู่ทั้งหมด" button on the team card, and an explicit edit affordance opening the dialog. Clicking the row body must not open the dialog: rows already carry a checkbox, player links and a schedule link, and a whole-row target would swallow them. The existing per-row delete icon is rerouted through the confirm dialog.
- `team-manager.tsx` — checkbox per player, "เลือกทั้งหมด", "ลบผู้เล่นทั้งหมด" button; inline name/level editing is removed in favour of the dialog; the check-in button stays.

Both the "delete all" button and select-all-then-delete are kept (user's call) and both route through the same confirm dialog — there is no path to a destructive write that skips it.

### i18n

New keys under the `tournament` catalog (`bulkBar.*`, `confirmDelete.*`, `pairEditDialog.*`, `playerEditDialog.*`) in **both** `messages/th/*` and `messages/en/*`. TH is authoritative; keys are verified for parity before build, since TypeScript does not catch missing ones.

## Error handling

- Refusals (class move / member swap on a played pair) return a translated error and change nothing — partial application across a bulk selection is not allowed; the action reports how many were skipped and why.
- RPC failure rolls the whole delete back; the action surfaces the failure and writes no audit row.
- The confirm dialog re-reads impact counts when opened, so a stale tab cannot confirm against numbers that have since changed.

## Testing

- **vitest** — scope resolution (which classes/divisions a set of pairs touches, competition vs `sports_day`), the played/not-played refusal predicate, and `pair_level` recomputation. Pure functions, extracted so they are testable without a DB.
- **SQL** — RPC verified against a throwaway tournament: counts returned match rows actually removed, and a forced mid-transaction failure leaves zero rows deleted.
- **e2e (Playwright, net-zero)** — select two pairs → delete → confirm dialog shows correct counts → group table for that class is cleared → seeded rows removed in teardown.

## Out of scope

- Moving a pair between groups by hand (discussed, not requested here).
- Undo / soft-delete. Deletes are permanent; the confirm dialog is the only safety net.
- Bulk editing player names, roles, or `csv_id` — `updateTeamPlayerAction` only accepts `display_name` and `level_id` today, and widening it is not part of this work.
- Any change to `sports_day` division semantics beyond reusing them as a blast-radius scope.
