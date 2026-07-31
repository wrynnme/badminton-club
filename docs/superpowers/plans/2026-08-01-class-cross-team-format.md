# Cross-team round robin for classes — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a class be played as "every pair meets every pair of every other team", with an optional knockout after it.

**Architecture:** A cross-team class is **one group holding the whole class**. Group membership is already implicit in `matches.group_id`, so standings, knockout seeding, the class tab, the queue and the public pages keep working unchanged — only the matchmaking inside that group differs: `generateAllPairMatches` over the pairs' **real teams** instead of over singleton teams.

**Tech Stack:** Next.js 16 App Router · Supabase (service role) · next-intl TH/EN · vitest · shadcn/ui on base-ui

**Spec:** `docs/superpowers/specs/2026-08-01-class-cross-team-format-design.md`

## Global Constraints

- Branch `feat/class-cross-team-format`, base `develop`.
- New user-visible strings must exist in **both** `messages/th/*` and `messages/en/*`. TypeScript does not catch a missing key; it renders raw at runtime. TH is authoritative.
- Server actions return `{ error: string }` or a success object; writes go through `createAdminClient()` after `assertCanEdit`; every write is followed by `writeAuditLog` (Thai `description` is intentional).
- **This repo's `Select` uses a render-prop `SelectValue`**: `<SelectValue placeholder={...}>{(v) => ...}</SelectValue>`.
- **Tooltip is `@base-ui/react/tooltip` — there is no `asChild`.** Use `<TooltipTrigger render={<Button ... />} />` (see `class-manager.tsx:451-462`).
- Gates before each commit: `npx tsc --noEmit` (0 errors) and `npx vitest run`. Baseline at branch point: 0 errors, 938 tests.
- The only Supabase project is production. Task 1 contains a schema change — it must be announced and approved before it is applied, not applied silently.

---

### Task 1: Class format type + schema

**Files:**
- Modify: `src/lib/types.ts` (`TournamentFormat` at :262, `TournamentClass` at :277 or :295)
- Migration: new file under `supabase/migrations/`

**Interfaces:**
- Produces: `export type ClassFormat = TournamentFormat | "cross_team_only" | "cross_team_knockout"`, and `TournamentClass.format` retyped to `ClassFormat`.

Keeping `TournamentFormat` untouched matters: it also types the **tournament-level** format used by `createTournamentForm` and the public hero, which must not offer cross-team.

- [ ] **Step 1: Add the type**

In `src/lib/types.ts`, directly below `TournamentFormat`:

```ts
// Classes support two formats the tournament level does not: the cross-team round
// robin (every pair meets every pair of every OTHER team, never a teammate) and the
// same followed by a knockout. Tournament-level format must stay as-is — the create
// form and public hero render from it.
export type ClassFormat = TournamentFormat | "cross_team_only" | "cross_team_knockout";
```

Then change `TournamentClass.format` from `TournamentFormat` to `ClassFormat`.

- [ ] **Step 2: See what breaks**

Run: `npx tsc --noEmit`
Expected: errors ONLY where a `switch`/record over class format is now non-exhaustive. Write the list into your report — later tasks fix them. Do not fix them here beyond what Step 3 covers.

- [ ] **Step 3: Announce the schema change and STOP**

The migration alters a CHECK constraint on the production database. Report to the controller, and do not apply anything until told to proceed:

```
R1 — schema change awaiting approval
Table: tournament_classes
Change: format CHECK gains 'cross_team_only' + 'cross_team_knockout'
Current: CHECK (format = ANY (ARRAY['group_only','group_knockout','knockout_only']))
Blast radius: existing rows all satisfy the widened constraint; no data is rewritten.
Rollback: re-narrow the CHECK (fails only if a class already uses a new value).
```

- [ ] **Step 4: After approval — write and apply the migration**

Create `supabase/migrations/<timestamp>_add_cross_team_class_formats.sql`:

```sql
alter table tournament_classes drop constraint if exists tournament_classes_format_check;
alter table tournament_classes add constraint tournament_classes_format_check
  check (format = any (array['group_only','group_knockout','knockout_only','cross_team_only','cross_team_knockout']));
```

Apply it with the Supabase MCP `apply_migration` tool (this repo applies DDL that way — the CLI has no local stack). Then verify:

```sql
select pg_get_constraintdef(oid) from pg_constraint
where conrelid = 'tournament_classes'::regclass and conname = 'tournament_classes_format_check';
```

Expected: the five-value CHECK.

- [ ] **Step 5: Commit**

```bash
git add src/lib/types.ts supabase/migrations/
git commit -m "feat(tournament): add cross-team class formats to the type and schema"
```

---

### Task 2: Cross-team grouping helper (pure logic, TDD)

**Files:**
- Create: `src/lib/tournament/cross-team-grouping.ts`
- Test: `src/lib/tournament/__tests__/cross-team-grouping.test.ts`

**Interfaces:**
- Consumes: `ClassPair` from `./class-grouping` (`{ pairId: string; teamId: string }`).
- Produces:
  - `type CrossTeamPlan = { ok: true; teamPairs: Array<{ teamId: string; pairIds: string[] }>; matchCount: number; balanced: boolean; perTeamMatchCount: Array<{ teamId: string; pairCount: number; matchesPerPair: number }> } | { ok: false; error: string }`
  - `function planCrossTeamClass(pairs: ClassPair[]): CrossTeamPlan`

The helper decides nothing about groups — it only turns the class's pairs into the `teamPairs` shape `generateAllPairMatches` consumes, plus the numbers the UI warning needs.

- [ ] **Step 1: Write the failing test**

Create `src/lib/tournament/__tests__/cross-team-grouping.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { planCrossTeamClass } from "../cross-team-grouping";
import type { ClassPair } from "../class-grouping";

const pairs = (spec: Record<string, number>): ClassPair[] =>
  Object.entries(spec).flatMap(([teamId, n]) =>
    Array.from({ length: n }, (_, i) => ({ pairId: `${teamId}-${i + 1}`, teamId })),
  );

describe("planCrossTeamClass", () => {
  it("refuses a class whose pairs all come from one team — there is no opponent", () => {
    const res = planCrossTeamClass(pairs({ A: 5 }));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain("ทีม");
  });

  it("refuses fewer than two pairs", () => {
    expect(planCrossTeamClass(pairs({ A: 1 })).ok).toBe(false);
    expect(planCrossTeamClass([]).ok).toBe(false);
  });

  it("counts 5v5 as 25 matches, five per pair, and calls it balanced", () => {
    const res = planCrossTeamClass(pairs({ A: 5, B: 5 }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.matchCount).toBe(25);
    expect(res.balanced).toBe(true);
    expect(res.perTeamMatchCount.every((r) => r.matchesPerPair === 5)).toBe(true);
  });

  it("fans out across three teams: 5+5+5 is 75 matches and ten per pair", () => {
    const res = planCrossTeamClass(pairs({ A: 5, B: 5, C: 5 }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.matchCount).toBe(75);
    expect(res.perTeamMatchCount.every((r) => r.matchesPerPair === 10)).toBe(true);
  });

  it("flags an unbalanced class and reports the uneven per-pair load", () => {
    const res = planCrossTeamClass(pairs({ A: 5, B: 5, C: 3 }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.balanced).toBe(false);
    const byTeam = Object.fromEntries(res.perTeamMatchCount.map((r) => [r.teamId, r.matchesPerPair]));
    // A pair from the 3-pair team faces both 5-pair teams; a pair from a 5-pair team
    // faces the other 5 and the 3.
    expect(byTeam).toEqual({ A: 8, B: 8, C: 10 });
    expect(res.matchCount).toBe(5 * 5 + 5 * 3 + 5 * 3);
  });

  it("groups pairs under their real team, preserving input order", () => {
    const res = planCrossTeamClass(pairs({ A: 2, B: 1 }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.teamPairs).toEqual([
      { teamId: "A", pairIds: ["A-1", "A-2"] },
      { teamId: "B", pairIds: ["B-1"] },
    ]);
  });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `npx vitest run src/lib/tournament/__tests__/cross-team-grouping.test.ts`
Expected: FAIL — cannot resolve `../cross-team-grouping`.

- [ ] **Step 3: Implement**

Create `src/lib/tournament/cross-team-grouping.ts`:

```ts
import type { ClassPair } from "./class-grouping";

// A cross-team class has no internal grouping problem to solve: every pair meets
// every pair of every OTHER team, so the only work is bucketing pairs under their
// real team and reporting the resulting workload. Teammates never meet, which is
// exactly the property the group path's cross-team rule protects — here it falls
// out of the pairing itself instead of constraining group sizes.

export type CrossTeamPlan =
  | {
      ok: true;
      teamPairs: Array<{ teamId: string; pairIds: string[] }>;
      matchCount: number;
      balanced: boolean;
      perTeamMatchCount: Array<{ teamId: string; pairCount: number; matchesPerPair: number }>;
    }
  | { ok: false; error: string };

export function planCrossTeamClass(pairs: ClassPair[]): CrossTeamPlan {
  if (pairs.length < 2) {
    return { ok: false, error: "ต้องมีอย่างน้อย 2 คู่ในรุ่นนี้" };
  }

  const buckets = new Map<string, string[]>();
  for (const { pairId, teamId } of pairs) {
    let bucket = buckets.get(teamId);
    if (!bucket) {
      bucket = [];
      buckets.set(teamId, bucket);
    }
    bucket.push(pairId);
  }

  if (buckets.size < 2) {
    return {
      ok: false,
      error: "รุ่นนี้มีคู่จากทีมเดียว — รูปแบบเจอทุกคู่ต่างทีมต้องมีอย่างน้อย 2 ทีม",
    };
  }

  const teamPairs = [...buckets.entries()].map(([teamId, pairIds]) => ({ teamId, pairIds }));
  const total = pairs.length;

  const perTeamMatchCount = teamPairs.map(({ teamId, pairIds }) => ({
    teamId,
    pairCount: pairIds.length,
    // Each pair meets every pair that is not on its own team.
    matchesPerPair: total - pairIds.length,
  }));

  // Sum of every cross-team product, counted once per unordered team pair.
  let matchCount = 0;
  for (let i = 0; i < teamPairs.length; i++) {
    for (let j = i + 1; j < teamPairs.length; j++) {
      matchCount += teamPairs[i].pairIds.length * teamPairs[j].pairIds.length;
    }
  }

  const sizes = new Set(teamPairs.map((t) => t.pairIds.length));

  return { ok: true, teamPairs, matchCount, balanced: sizes.size === 1, perTeamMatchCount };
}
```

- [ ] **Step 4: Run the tests**

Run: `npx vitest run src/lib/tournament/__tests__/cross-team-grouping.test.ts`
Expected: PASS — 6 tests.

- [ ] **Step 5: Full gate**

Run: `npx tsc --noEmit && npx vitest run`
Expected: 0 errors; 944 tests (938 + 6).

- [ ] **Step 6: Commit**

```bash
git add src/lib/tournament/cross-team-grouping.ts src/lib/tournament/__tests__/cross-team-grouping.test.ts
git commit -m "feat(tournament): add cross-team class planner"
```

---

### Task 3: Generate cross-team groups and matches

**Files:**
- Modify: `src/lib/actions/classes.ts` — `generateGroupsForClassAction` (:476), `generatePairMatchesForClassAction` (:628), `generateKnockoutForClassAction` (:782)
- Modify: `messages/th/actions.json`, `messages/en/actions.json`

**Interfaces:**
- Consumes: `planCrossTeamClass` (Task 2), existing `generateAllPairMatches`, `reserveMatchNumbers`.

Read all three functions in full before editing — they share the delete/insert/reserve shape and the edits must not disturb the group path.

- [ ] **Step 1: Branch the group generator**

In `generateGroupsForClassAction`, after the `pairs.length < 2` guard, add a cross-team path that replaces the `balancedTeamGroupAssignment` call and the group-name construction. The class becomes exactly one group named after the class itself:

```ts
const isCrossTeam =
  classRow.format === "cross_team_only" || classRow.format === "cross_team_knockout";

let groupPairArrays: string[][];
let groupNames: string[];

if (isCrossTeam) {
  const plan = planCrossTeamClass(pairs.map((p) => ({ pairId: p.id, teamId: p.team_id })));
  if (!plan.ok) return { error: plan.error };
  // One group holds the whole class: every consumer (standings, knockout seeding,
  // the class tab, the queue) reads membership through matches.group_id, so a single
  // group keeps them all working while the pairing inside it changes.
  groupPairArrays = [pairs.map((p) => p.id)];
  groupNames = [classRow.name];
} else {
  const groupingResult = balancedTeamGroupAssignment(
    pairs.map((p) => ({ pairId: p.id, teamId: p.team_id })),
    classRow.pairs_per_group,
  );
  if (!groupingResult.ok) return { error: groupingResult.error };
  groupPairArrays = groupingResult.groups;
  groupNames = groupPairArrays.map((_, idx) => `กลุ่ม ${String.fromCharCode(65 + idx)}`);
}

if (groupPairArrays.length === 0) return { error: t("class.groupingFailed") };
```

Then change the group insert to use `groupNames[idx]` instead of the inline `กลุ่ม A` expression. `classRow` already selects `name` (:487), so no query change is needed.

- [ ] **Step 2: Branch the match construction**

Both `generateGroupsForClassAction` and `generatePairMatchesForClassAction` build `singletonTeams` then call `generateAllPairMatches`. In each, when the class is cross-team, pass the **real** teams instead. Extract this into one local helper in the module so the two call sites cannot drift:

```ts
// Group formats: every pair in the group meets every other, so each pair is its own
// "team". Cross-team formats: pairs are bucketed by their real team, so
// generateAllPairMatches produces only inter-team matchups and never a teammate.
function teamPairsForGroup(
  groupPairIds: string[],
  pairTeamMap: Map<string, string>,
  isCrossTeam: boolean,
): Array<{ teamId: string; pairIds: string[] }> {
  if (!isCrossTeam) {
    return groupPairIds.map((pairId) => ({
      teamId: pairTeamMap.get(pairId) ?? pairId,
      pairIds: [pairId],
    }));
  }
  const buckets = new Map<string, string[]>();
  for (const pairId of groupPairIds) {
    const teamId = pairTeamMap.get(pairId) ?? pairId;
    const bucket = buckets.get(teamId);
    if (bucket) bucket.push(pairId);
    else buckets.set(teamId, [pairId]);
  }
  return [...buckets.entries()].map(([teamId, pairIds]) => ({ teamId, pairIds }));
}
```

Call it in place of the two inline `singletonTeams` constructions, passing the class's `isCrossTeam`. In `generatePairMatchesForClassAction` the flag comes from the `format` it already selects (:639).

- [ ] **Step 3: Let the knockout generator accept the new format**

In `generateKnockoutForClassAction`, wherever it tests `format === "group_knockout"` to take the group-seeded path, accept `"cross_team_knockout"` as well. Its "top N per group" logic already yields "top N of the class" when there is one group, so no seeding change is needed — but read the whole function to confirm no other branch keys off the format string, and say in your report what you found.

- [ ] **Step 4: Add the two error strings**

`messages/th/actions.json` → under `"class"`:

```json
"crossTeamNeedsTwoTeams": "รุ่นนี้มีคู่จากทีมเดียว — รูปแบบเจอทุกคู่ต่างทีมต้องมีอย่างน้อย 2 ทีม",
"crossTeamMinTwoPairs": "ต้องมีอย่างน้อย 2 คู่ในรุ่นนี้"
```

`messages/en/actions.json` → under `"class"`:

```json
"crossTeamNeedsTwoTeams": "Every pair in this class is from the same team — the cross-team format needs at least two teams",
"crossTeamMinTwoPairs": "This class needs at least two pairs"
```

Then make `planCrossTeamClass`'s failures render through these keys rather than the Thai literals the helper returns: in the action, map `plan.error` to the matching key. Keep the helper's own strings as they are so its tests stay independent of the i18n layer — the action is where translation belongs.

- [ ] **Step 5: Verify locale parity**

```bash
node -e "const th=require('./messages/th/actions.json').class, en=require('./messages/en/actions.json').class; const a=Object.keys(th).sort().join(','), b=Object.keys(en).sort().join(','); if(a!==b){console.error('MISMATCH');process.exit(1)} console.log('class parity OK —',Object.keys(th).length,'keys')"
```

- [ ] **Step 6: Gate and commit**

Run: `npx tsc --noEmit && npx vitest run`
Expected: 0 errors; 944 passing.

```bash
git add src/lib/actions/classes.ts messages/th/actions.json messages/en/actions.json
git commit -m "feat(tournament): generate cross-team class matches"
```

---

### Task 4: Class settings and class tab UI

**Files:**
- Modify: `src/components/tournament/class-manager.tsx` (zod enum :116, `FORMAT_LABEL` :124, format Select :263, `pairs_per_group` field :287)
- Modify: `src/components/tournament/class-group-stage.tsx`
- Modify: `messages/th/tournament.json`, `messages/en/tournament.json`

- [ ] **Step 1: Offer the formats**

Extend the zod enum at `class-manager.tsx:116` to `["group_only","group_knockout","knockout_only","cross_team_only","cross_team_knockout"]`, add both to `FORMAT_LABEL`, and retype the field to `ClassFormat`.

New keys under `classManager` — TH:

```json
"formatCrossTeamOnly": "เจอทุกคู่ต่างทีม",
"formatCrossTeamKnockout": "เจอทุกคู่ต่างทีม + น็อคเอ้า",
"hintCrossTeam": "ทุกคู่จะเจอทุกคู่ของทีมอื่นในรุ่นนี้ ไม่เจอเพื่อนร่วมทีม — ไม่ต้องแบ่งกลุ่ม"
```

EN:

```json
"formatCrossTeamOnly": "Every pair vs every other team",
"formatCrossTeamKnockout": "Every pair vs every other team + knockout",
"hintCrossTeam": "Every pair meets every pair from the other teams in this class and never a teammate — no groups needed"
```

- [ ] **Step 2: Hide the irrelevant field**

`pairs_per_group` means nothing for a cross-team class. Hide that form field when the selected format is either cross-team value, and render `hintCrossTeam` in its place. Keep submitting the field's existing value so the column keeps its NOT NULL default — do not send null.

- [ ] **Step 2b: Keep the knockout tab away from classes that have no knockout**

Found during Task 3's review — the plan originally missed this, and without it the whole format is defeated.

`src/components/tournament/class-knockout-stage.tsx:93-97` picks which classes get a knockout tab:

```tsx
  // Only classes whose format includes a knockout stage
  const koClasses = useMemo(
    () => classes.filter((c) => c.format !== "group_only"),
    [classes],
  );
```

That excludes `group_only` but **not** `cross_team_only`, so a cross-team-only class gets a tab. Worse, `KnockoutStage` only adds its group-completion gate `if (format === "group_knockout")`, so for `cross_team_only` the requirements collapse to `pairCount >= 2` and the generate button is live at once — producing a bracket that pits teammates against each other, in the one format whose whole purpose is that they never meet.

Rewrite the filter to name the formats that DO have a knockout, so a future format defaults to "no tab" instead of silently getting one:

```tsx
  // Only classes whose format includes a knockout stage. Listed positively: a new
  // format must opt in, rather than inheriting a bracket by not being excluded.
  const koClasses = useMemo(
    () => classes.filter((c) => c.format === "group_knockout" || c.format === "knockout_only" || c.format === "cross_team_knockout"),
    [classes],
  );
```

The server-side guard for this is being added separately in `generateKnockoutForClassAction`; this step is the UI half. Both are wanted — the filter keeps the button out of reach, the guard makes the action safe regardless of caller.

- [ ] **Step 3: Label the single group and warn on imbalance**

In `class-group-stage.tsx`, when the class format is cross-team:
- the lone group renders under the class's own name (it already is, from Task 3's `groupNames`) — verify rather than re-implement;
- above the group, when the class is unbalanced, show a warning built from `planCrossTeamClass`'s `perTeamMatchCount`, naming the real numbers.

New keys — TH:

```json
"crossTeamUnbalanced": "ทีมส่งคู่ไม่เท่ากัน — คู่จากทีมที่ส่งน้อยจะได้แข่งมากกว่า ({detail}) แต้มสะสมจึงเทียบกันตรงๆ ไม่ได้",
"crossTeamMatchSummary": "{matches} แมตช์ · คู่ละ {perPair} แมตช์"
```

EN:

```json
"crossTeamUnbalanced": "Teams entered different numbers of pairs — pairs from the smaller team play more matches ({detail}), so league points are not directly comparable",
"crossTeamMatchSummary": "{matches} matches · {perPair} per pair"
```

`{detail}` is built at the call site from the per-team numbers (e.g. `"A 8 · B 8 · C 10"`).

- [ ] **Step 4: Parity check**

```bash
node -e "const th=require('./messages/th/tournament.json'), en=require('./messages/en/tournament.json'); for (const ns of ['classManager','classGroupStage']) { const a=Object.keys(th[ns]).sort().join(','), b=Object.keys(en[ns]).sort().join(','); if(a!==b){console.error('MISMATCH in',ns);process.exit(1)} } console.log('parity OK')"
```

- [ ] **Step 5: Gate and commit**

Run: `npx tsc --noEmit && npx vitest run && npm run build`
Expected: 0 errors; 944 passing; build clean.

```bash
git add src/components/tournament/class-manager.tsx src/components/tournament/class-group-stage.tsx messages/th/tournament.json messages/en/tournament.json
git commit -m "feat(tournament): expose the cross-team class formats in the UI"
```

---

### Task 5: Live verification and release

**Files:**
- Modify: `package.json`, `src/lib/changelog.ts`, `CHANGELOG.md`, `spec.md`, `bug.md`

- [ ] **Step 1: Verify against the real tournament**

Tournament `c46a7998-96a6-4183-9d16-49fc17f03221` has class BG with 10 pairs, 5 from each of two teams. Using the Supabase MCP:

1. Read BG's current `format` and record it so it can be restored.
2. Set BG to `cross_team_only`.
3. In the browser (a dev server is already listening on :3000 — do not start another), open the tournament's `กลุ่ม` tab and generate for BG.
4. Confirm with SQL: 25 matches for that class; every match has `pair_a_id` and `pair_b_id` on **different** teams; the pair whose members are บี and แป้ง appears in exactly 5.
5. Restore BG's original format and delete the generated groups/matches for that class only, then prove with counts that nothing else changed.

If any step cannot be done, say which and why — do not report a check you did not run.

- [ ] **Step 2: Release chores**

Minor version bump in all three places (`package.json`, `src/lib/changelog.ts` new top entry, `CHANGELOG.md`). Read the current version first, do not guess it.

TH changelog line:

```
เพิ่มรูปแบบรุ่น "เจอทุกคู่ต่างทีม" — ทุกคู่เจอทุกคู่ของทีมอื่นในรุ่นเดียวกัน ไม่เจอเพื่อนร่วมทีม เลือกได้ว่าจะจบที่ตารางอันดับหรือต่อน็อคเอ้า
```

- [ ] **Step 3: Update `spec.md` and `bug.md`**

`spec.md`: add the two formats to the class section and note that a cross-team class is modelled as one group. `bug.md`: dated entry under `## Open` in the existing format, recording the gates and what the live verification showed.

- [ ] **Step 4: Final gate**

Run: `npx tsc --noEmit && npx vitest run && npm run build`

- [ ] **Step 5: Commit and stop**

```bash
git add -A
git commit -m "chore(release): cross-team class format"
```

Do not push and do not merge — report to the controller.

## Self-Review

- **Spec coverage** — decision 1-2 → Tasks 1, 4. Decision 3 (three-team fan-out) → Task 2 test. Decision 4 (knockout follows the class) → Task 3 Step 3. Decision 5 (warn, never block) → Task 2's `balanced` flag + Task 4 Step 3. Decision 6 (class-wide standings) → falls out of the one-group model; Task 3 Step 3 confirms no seeding change is needed.
- **Placeholders** — none: every code step carries the code, every verification step carries its command and expected output.
- **Type consistency** — `ClassFormat` (Task 1) is used by name in Tasks 3-4. `planCrossTeamClass`'s return shape in Task 2 matches its consumers in Tasks 3-4 (`teamPairs`, `balanced`, `perTeamMatchCount`).
- **Gap found and closed while reviewing** — Task 2's helper returns Thai strings but the actions must render translated keys; Task 3 Step 4 now says explicitly to map them rather than leaking helper literals into the UI.
