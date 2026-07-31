# Bulk Roster Management — Phase 1: per-item edit dialogs

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make a pair editable after creation, and move player editing out of the list row into a dialog.

**Architecture:** A new pure-logic module decides whether a pair may be restructured (its class or members changed) based on whether it has played. `updatePairAction` enforces that rule server-side; two new dialog components consume it. No schema change, no RPC — those arrive in Phase 3.

**Tech Stack:** Next.js 16 App Router · React 19 · shadcn/ui Dialog · next-intl (cookie-based TH/EN) · Supabase service-role client · vitest

**Scope:** Phase 1 of 3, from `docs/superpowers/specs/2026-07-31-bulk-pair-player-management-design.md`. Phase 2 (multi-select + bulk edits) and Phase 3 (delete-all + RPCs) get their own plans. This phase ships working software on its own: pairs and players become editable, nothing else changes.

## Global Constraints

- Branch: `feat/bulk-roster-management`. Base: `develop`.
- Every user-visible string goes through `next-intl`. New keys MUST exist in **both** `messages/th/tournament.json` and `messages/en/tournament.json` — TypeScript does not catch a missing key; a missing one renders as the raw key at runtime.
- TH is the default locale and the authoritative wording. Existing labels in this area: tab `คู่`, sub-tab `จับคู่`, `น็อคเอ้า` (not "Knockout").
- Server actions take plain typed objects, never `FormData`, and return `{ error: string }` or `{ ok: true }`.
- All DB writes use the service-role client via `createAdminClient()`; permission is checked with `assertCanEdit(tournamentId, session.profileId)` before any write.
- Every write is followed by `writeAuditLog(...)`. `audit_logs.description` stays Thai (data surface, not UI).
- UI uses shadcn/ui components from `@/components/ui/*`. Do not introduce raw `<input>` / `<button>`.
- **This repo's `Select` uses a render-prop `SelectValue`**: `<SelectValue placeholder={...}>{(value) => ...}</SelectValue>`. Follow that shape — the standard shadcn form will not render the label.
- Every action button gets a Tooltip per repo convention, including icon-only ones.
- Run `npx tsc --noEmit` and `npx vitest run` before each commit. Both must be clean (baseline: 0 errors, 933 tests passing).

---

### Task 1: Pair-restructure guard (pure logic)

The rule from the spec: a pair's **class** and its **members** may only change while the pair has not played. The name may always change. This is decision 11 in the spec; Phase 2 and 3 reuse this same predicate, so it lives on its own.

**Files:**
- Create: `src/lib/tournament/pair-edit-guards.ts`
- Test: `src/lib/tournament/__tests__/pair-edit-guards.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `type PairEditField = "name" | "class" | "members"`
  - `function isPairRestructurable(matchCount: number): boolean`
  - `function blockedPairEditFields(matchCount: number): PairEditField[]`

- [ ] **Step 1: Write the failing test**

Create `src/lib/tournament/__tests__/pair-edit-guards.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { isPairRestructurable, blockedPairEditFields } from "../pair-edit-guards";

describe("isPairRestructurable", () => {
  it("allows restructuring a pair that has no matches", () => {
    expect(isPairRestructurable(0)).toBe(true);
  });

  it("blocks restructuring once the pair appears in any match", () => {
    expect(isPairRestructurable(1)).toBe(false);
    expect(isPairRestructurable(12)).toBe(false);
  });

  it("treats a negative count as blocked rather than trusting it", () => {
    // A negative count can only come from a bug upstream; fail closed.
    expect(isPairRestructurable(-1)).toBe(false);
  });
});

describe("blockedPairEditFields", () => {
  it("blocks nothing for an unplayed pair", () => {
    expect(blockedPairEditFields(0)).toEqual([]);
  });

  it("blocks class and members — but never the name — once played", () => {
    const blocked = blockedPairEditFields(3);
    expect(blocked).toContain("class");
    expect(blocked).toContain("members");
    expect(blocked).not.toContain("name");
  });
});
```

- [ ] **Step 2: Run the test and confirm it fails**

Run: `npx vitest run src/lib/tournament/__tests__/pair-edit-guards.test.ts`
Expected: FAIL — `Failed to resolve import "../pair-edit-guards"`.

- [ ] **Step 3: Write the implementation**

Create `src/lib/tournament/pair-edit-guards.ts`:

```ts
// A pair's composition (class + members) is frozen the moment it plays:
// matches store pair ids, and results already recorded would silently belong
// to a different pairing. The display name carries no result semantics, so it
// stays editable.

export type PairEditField = "name" | "class" | "members";

export function isPairRestructurable(matchCount: number): boolean {
  return matchCount === 0;
}

export function blockedPairEditFields(matchCount: number): PairEditField[] {
  return isPairRestructurable(matchCount) ? [] : ["class", "members"];
}
```

- [ ] **Step 4: Run the test and confirm it passes**

Run: `npx vitest run src/lib/tournament/__tests__/pair-edit-guards.test.ts`
Expected: PASS — 5 tests.

- [ ] **Step 5: Run the full gate**

Run: `npx tsc --noEmit && npx vitest run`
Expected: 0 TS errors; 938 tests passing (933 baseline + 5 new).

- [ ] **Step 6: Commit**

```bash
git add src/lib/tournament/pair-edit-guards.ts src/lib/tournament/__tests__/pair-edit-guards.test.ts
git commit -m "feat(tournament): add pair-restructure guard

A pair's class and members are frozen once it has played — recorded results
would otherwise belong to a different pairing. Name stays editable."
```

---

### Task 2: `updatePairAction`

**Files:**
- Modify: `src/lib/actions/pairs.ts` (append after `createPairAction`, which ends at line 94)

**Interfaces:**
- Consumes: `isPairRestructurable` from Task 1; existing helpers in this file — `loginRedirect()`, `tournamentIdOfTeam()`, `pairLevelString`, `embeddedReal`.
- Produces: `updatePairAction(input: { pairId: string; name?: string | null; classId?: string | null; playerIds?: [string, string] }): Promise<{ error: string } | { ok: true }>`

- [ ] **Step 1: Add the action**

Append to `src/lib/actions/pairs.ts`:

```ts
export async function updatePairAction(input: {
  pairId: string;
  name?: string | null;
  classId?: string | null;
  playerIds?: [string, string];
}) {
  const session = await getSession();
  if (!session) return await loginRedirect();
  const t = await getTranslations("actions");

  const sb = await createAdminClient();
  const { data: pair } = await sb
    .from("pairs")
    .select("id, team_id, class_id, player_id_1, player_id_2, teams!inner(tournament_id)")
    .eq("id", input.pairId)
    .single();
  if (!pair) return { error: t("tournament.pairNotFound") };

  const tournamentId = (pair.teams as unknown as { tournament_id: string }).tournament_id;
  if (!(await assertCanEdit(tournamentId, session.profileId))) return { error: t("tournament.noPermission") };

  const wantsRestructure =
    (input.classId !== undefined && (input.classId || null) !== pair.class_id) ||
    input.playerIds !== undefined;

  if (wantsRestructure) {
    const { count } = await sb
      .from("matches")
      .select("id", { count: "exact", head: true })
      .eq("tournament_id", tournamentId)
      .or(`pair_a_id.eq.${input.pairId},pair_b_id.eq.${input.pairId}`);
    if (!isPairRestructurable(count ?? 0)) return { error: t("tournament.pairAlreadyPlayed") };
  }

  const update: Record<string, string | null> = {};
  if (input.name !== undefined) update.display_pair_name = input.name?.trim() || null;

  if (input.classId !== undefined) {
    if (input.classId) {
      const { data: cls } = await sb
        .from("tournament_classes")
        .select("id")
        .eq("id", input.classId)
        .eq("tournament_id", tournamentId)
        .maybeSingle();
      if (!cls) return { error: t("tournament.classNotFound") };
    }
    update.class_id = input.classId || null;
  }

  if (input.playerIds) {
    if (input.playerIds[0] === input.playerIds[1]) return { error: t("tournament.playersNotInTeam") };

    const { data: players } = await sb
      .from("team_players")
      .select("id, team_id, level_id, levels:level_id(real)")
      .in("id", input.playerIds);
    if (!players || players.length !== 2 || players.some((p) => p.team_id !== pair.team_id)) {
      return { error: t("tournament.playersNotInTeam") };
    }

    // 1-person-1-pair still holds: reject a player already paired elsewhere in this team.
    const { data: clash } = await sb
      .from("pairs")
      .select("id")
      .eq("team_id", pair.team_id)
      .neq("id", input.pairId)
      .or(
        `player_id_1.eq.${input.playerIds[0]},player_id_2.eq.${input.playerIds[0]},` +
        `player_id_1.eq.${input.playerIds[1]},player_id_2.eq.${input.playerIds[1]}`,
      );
    if (clash?.length) return { error: t("tournament.playerAlreadyPaired") };

    const p1 = players.find((p) => p.id === input.playerIds![0]);
    const p2 = players.find((p) => p.id === input.playerIds![1]);
    update.player_id_1 = input.playerIds[0];
    update.player_id_2 = input.playerIds[1];
    update.pair_level = pairLevelString(
      embeddedReal((p1 as unknown as { levels: unknown })?.levels),
      embeddedReal((p2 as unknown as { levels: unknown })?.levels),
    );
  }

  if (Object.keys(update).length === 0) return { ok: true };

  const { error } = await sb.from("pairs").update(update).eq("id", input.pairId);
  if (error) {
    console.error("[updatePairAction]", error);
    return { error: t("tournament.savePairFailed") };
  }

  revalidatePath(`/tournaments/${tournamentId}`);
  await writeAuditLog({
    tournament_id: tournamentId,
    actor_id: session.profileId,
    actor_name: session.displayName,
    event_type: "pair_updated",
    entity_type: "pair",
    entity_id: input.pairId,
    description: `แก้ไขคู่ (${Object.keys(update).join(", ")})`,
  });
  return { ok: true };
}
```

- [ ] **Step 2: Add the import**

In `src/lib/actions/pairs.ts`, after the `pairLevelString` import on line 11:

```ts
import { isPairRestructurable } from "@/lib/tournament/pair-edit-guards";
```

- [ ] **Step 3: Add the two new error strings**

`messages/th/actions.json` → under `"tournament"`:

```json
"pairAlreadyPlayed": "คู่นี้ลงแข่งไปแล้ว — เปลี่ยน class หรือสลับตัวผู้เล่นไม่ได้",
"savePairFailed": "บันทึกคู่ไม่สำเร็จ"
```

`messages/en/actions.json` → under `"tournament"`:

```json
"pairAlreadyPlayed": "This pair has already played — its class and members can no longer be changed",
"savePairFailed": "Could not save the pair"
```

- [ ] **Step 4: Verify the keys exist in both locales**

Run:

```bash
node -e "for (const l of ['th','en']) { const d = require('./messages/'+l+'/actions.json').tournament; for (const k of ['pairAlreadyPlayed','savePairFailed','pairNotFound','classNotFound','playersNotInTeam','playerAlreadyPaired','noPermission']) if (!d[k]) { console.error('MISSING', l, k); process.exit(1); } } console.log('both locales OK')"
```

Expected: `both locales OK`.

- [ ] **Step 5: Run the gate**

Run: `npx tsc --noEmit && npx vitest run`
Expected: 0 TS errors; 938 tests passing.

- [ ] **Step 6: Commit**

```bash
git add src/lib/actions/pairs.ts messages/th/actions.json messages/en/actions.json
git commit -m "feat(tournament): add updatePairAction

Pairs were create-or-delete only. Name is always editable; class and members
are refused once the pair has played, and pair_level is recomputed when the
members change."
```

---

### Task 3: Pair edit dialog

**Files:**
- Create: `src/components/tournament/pair-edit-dialog.tsx`
- Modify: `messages/th/tournament.json`, `messages/en/tournament.json`

**Interfaces:**
- Consumes: `updatePairAction` (Task 2), `deletePairAction` (existing, `pairs.ts:96`), `blockedPairEditFields` (Task 1).
- Produces: `<PairEditDialog pair={...} teamPlayers={...} classes={...} matchCount={...} open={...} onOpenChange={...} />`

The dialog is controlled — `pair-manager.tsx` (Task 4) owns `open`. `matchCount` is passed in by the parent, which already receives the tournament's matches.

- [ ] **Step 1: Add the translation keys**

`messages/th/tournament.json` → new top-level object `pairEditDialog`:

```json
"pairEditDialog": {
  "title": "แก้ไขคู่",
  "fieldName": "ชื่อคู่",
  "placeholderName": "ไม่ตั้งชื่อก็ได้",
  "fieldClass": "Class",
  "fieldMembers": "ผู้เล่นในคู่",
  "hintSelectTwo": "เลือกผู้เล่น 2 คน",
  "lockedNotice": "คู่นี้ลงแข่งไปแล้ว {count} แมตช์ — แก้ได้เฉพาะชื่อคู่",
  "btnSave": "บันทึก",
  "btnCancel": "ยกเลิก",
  "btnDelete": "ลบคู่นี้",
  "confirmDelete": "ลบคู่นี้ใช่ไหม? แมตช์ที่คู่นี้ลงจะไม่มีผู้เล่น",
  "toastSaved": "บันทึกคู่แล้ว",
  "toastDeleted": "ลบคู่แล้ว",
  "tooltipEdit": "แก้ไขคู่",
  "ariaEdit": "แก้ไขคู่"
}
```

`messages/en/tournament.json` → same shape:

```json
"pairEditDialog": {
  "title": "Edit pair",
  "fieldName": "Pair name",
  "placeholderName": "Optional",
  "fieldClass": "Class",
  "fieldMembers": "Members",
  "hintSelectTwo": "Pick two players",
  "lockedNotice": "This pair has played {count} match(es) — only the name can be changed",
  "btnSave": "Save",
  "btnCancel": "Cancel",
  "btnDelete": "Delete this pair",
  "confirmDelete": "Delete this pair? Matches it played will be left without players.",
  "toastSaved": "Pair saved",
  "toastDeleted": "Pair deleted",
  "tooltipEdit": "Edit pair",
  "ariaEdit": "Edit pair"
}
```

Note: `confirmDelete` here is the interim `window.confirm` used in Phase 1, matching the repo's existing pattern (`team-manager.tsx:391`, `class-manager.tsx:602`). Phase 3 replaces it with the shared confirm dialog.

- [ ] **Step 2: Write the component**

Create `src/components/tournament/pair-edit-dialog.tsx`:

```tsx
"use client";

import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { Loader2, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { updatePairAction, deletePairAction } from "@/lib/actions/pairs";
import { blockedPairEditFields } from "@/lib/tournament/pair-edit-guards";
import type { PairWithPlayers, TeamWithPlayers, TournamentClass } from "@/lib/types";

export function PairEditDialog({
  pair,
  teamPlayers,
  classes,
  matchCount,
  open,
  onOpenChange,
}: {
  pair: PairWithPlayers;
  teamPlayers: TeamWithPlayers["players"];
  classes: TournamentClass[];
  matchCount: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations("tournament");
  const [name, setName] = useState(pair.display_pair_name ?? "");
  const [classId, setClassId] = useState(pair.class_id ?? "");
  const [members, setMembers] = useState<string[]>(
    [pair.player_id_1, pair.player_id_2].filter((id): id is string => !!id),
  );
  const [isPending, startTransition] = useTransition();

  // Re-seed when a different pair opens in the same mounted dialog.
  useEffect(() => {
    setName(pair.display_pair_name ?? "");
    setClassId(pair.class_id ?? "");
    setMembers([pair.player_id_1, pair.player_id_2].filter((id): id is string => !!id));
  }, [pair]);

  const blocked = blockedPairEditFields(matchCount);
  const locked = blocked.length > 0;

  const toggleMember = (pid: string) => {
    setMembers((s) => {
      if (s.includes(pid)) return s.filter((id) => id !== pid);
      if (s.length >= 2) return [s[1], pid];
      return [...s, pid];
    });
  };

  const save = () => startTransition(async () => {
    if (!locked && members.length !== 2) {
      toast.error(t("pairEditDialog.hintSelectTwo"));
      return;
    }
    const res = await updatePairAction({
      pairId: pair.id,
      name: name.trim() || null,
      ...(locked ? {} : { classId: classId || null, playerIds: [members[0], members[1]] as [string, string] }),
    });
    if (res && "error" in res) { toast.error(res.error); return; }
    toast.success(t("pairEditDialog.toastSaved"));
    onOpenChange(false);
  });

  const remove = () => {
    if (!confirm(t("pairEditDialog.confirmDelete"))) return;
    startTransition(async () => {
      const res = await deletePairAction(pair.id);
      if (res && "error" in res) { toast.error(res.error); return; }
      toast.success(t("pairEditDialog.toastDeleted"));
      onOpenChange(false);
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("pairEditDialog.title")}</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          {locked && (
            <p className="text-xs rounded border border-warning/40 bg-warning/10 text-warning px-2 py-1.5">
              {t("pairEditDialog.lockedNotice", { count: matchCount })}
            </p>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="pair-name">{t("pairEditDialog.fieldName")}</Label>
            <Input id="pair-name" value={name} onChange={(e) => setName(e.target.value)}
              placeholder={t("pairEditDialog.placeholderName")} />
          </div>

          {classes.length > 0 && (
            <div className="space-y-1.5">
              <Label htmlFor="pair-class">{t("pairEditDialog.fieldClass")}</Label>
              <Select value={classId} onValueChange={(v) => setClassId(v ?? "")} disabled={locked}>
                <SelectTrigger id="pair-class" className="w-full">
                  <SelectValue placeholder={t("pairEditDialog.fieldClass")}>
                    {(value) => {
                      const c = classes.find((x) => x.id === value);
                      return c ? `${c.code} — ${c.name}` : t("pairEditDialog.fieldClass");
                    }}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {classes.map((c) => (
                    <SelectItem key={c.id} value={c.id}>{c.code} — {c.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          <div className="space-y-1.5">
            <Label>{t("pairEditDialog.fieldMembers")}</Label>
            <p className="text-xs text-muted-foreground">{t("pairEditDialog.hintSelectTwo")}</p>
            <div className="flex flex-wrap gap-1.5">
              {teamPlayers.map((p) => (
                <Button key={p.id} type="button" size="sm" disabled={locked}
                  variant={members.includes(p.id) ? "default" : "outline"}
                  className="h-7 text-xs px-2"
                  onClick={() => toggleMember(p.id)}>
                  {p.role === "captain" && "★ "}{p.display_name}
                </Button>
              ))}
            </div>
          </div>

          {pair.pair_level && (
            <Badge variant="outline" className="text-[10px]">{pair.pair_level}</Badge>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 pt-2">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button type="button" variant="ghost" size="sm" disabled={isPending}
                className="text-destructive hover:text-destructive" onClick={remove}>
                <Trash2 className="h-4 w-4" />
                {t("pairEditDialog.btnDelete")}
              </Button>
            </TooltipTrigger>
            <TooltipContent>{t("pairEditDialog.confirmDelete")}</TooltipContent>
          </Tooltip>
          <div className="flex gap-2">
            <Button type="button" variant="ghost" size="sm" disabled={isPending}
              onClick={() => onOpenChange(false)}>
              {t("pairEditDialog.btnCancel")}
            </Button>
            <Button type="button" size="sm" disabled={isPending} onClick={save}>
              {isPending && <Loader2 className="h-4 w-4 animate-spin" />}
              {t("pairEditDialog.btnSave")}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
```

- [ ] **Step 3: Verify locale parity for the new namespace**

Run:

```bash
node -e "const th=require('./messages/th/tournament.json').pairEditDialog, en=require('./messages/en/tournament.json').pairEditDialog; const a=Object.keys(th).sort().join(','), b=Object.keys(en).sort().join(','); if(a!==b){console.error('KEY MISMATCH\nth:',a,'\nen:',b);process.exit(1)} console.log('pairEditDialog parity OK —',Object.keys(th).length,'keys')"
```

Expected: `pairEditDialog parity OK — 14 keys`.

- [ ] **Step 4: Run the gate**

Run: `npx tsc --noEmit && npx vitest run`
Expected: 0 TS errors; 938 tests passing.

- [ ] **Step 5: Commit**

```bash
git add src/components/tournament/pair-edit-dialog.tsx messages/th/tournament.json messages/en/tournament.json
git commit -m "feat(tournament): add pair edit dialog

Name, class and members in one dialog. Class and member controls disable
themselves with an explanatory notice once the pair has played."
```

---

### Task 4: Wire the dialog into the pair list

**Files:**
- Modify: `src/components/tournament/pair-manager.tsx` (`PairItem` at line 115; `PairManager` at line 188)
- Modify: `src/components/tournament/pair-stage.tsx` (passes props down to `PairManager`)

**Interfaces:**
- Consumes: `<PairEditDialog>` (Task 3).
- Produces: `PairManager` gains two props — `matches: Match[]` and it already receives `classes`; `PairItem` gains `onEdit: () => void` and `matchCount: number`.

- [ ] **Step 1: Add the edit button to `PairItem`**

In `src/components/tournament/pair-manager.tsx`, extend the `PairItem` props with `onEdit: () => void`, import `Pencil` from `lucide-react`, and insert this button immediately before the existing delete button (the `isOwner &&` block at line 174):

```tsx
{isOwner && (
  <Tooltip>
    <TooltipTrigger asChild>
      <Button variant="ghost" size="icon" className="h-6 w-6"
        aria-label={t("pairEditDialog.ariaEdit")}
        onClick={onEdit}>
        <Pencil className="h-3 w-3" />
      </Button>
    </TooltipTrigger>
    <TooltipContent>{t("pairEditDialog.tooltipEdit")}</TooltipContent>
  </Tooltip>
)}
```

Do **not** make the row itself clickable: the row already contains player links and a schedule link, and a whole-row target would swallow them (spec, Components section).

- [ ] **Step 2: Hold the open pair in `PairManager`**

In `PairManager`, add state and render one dialog for the whole list rather than one per row:

```tsx
const [editingPairId, setEditingPairId] = useState<string | null>(null);
const editingPair = pairs.find((p) => p.id === editingPairId) ?? null;

const matchCountByPair = useMemo(() => {
  const m = new Map<string, number>();
  for (const match of matches) {
    for (const id of [match.pair_a_id, match.pair_b_id]) {
      if (id) m.set(id, (m.get(id) ?? 0) + 1);
    }
  }
  return m;
}, [matches]);
```

Pass `onEdit={() => setEditingPairId(p.id)}` to each `PairItem`, and render after the list:

```tsx
{editingPair && (
  <PairEditDialog
    pair={editingPair}
    teamPlayers={team.players}
    classes={classes}
    matchCount={matchCountByPair.get(editingPair.id) ?? 0}
    open={!!editingPairId}
    onOpenChange={(o) => setEditingPairId(o ? editingPairId : null)}
  />
)}
```

- [ ] **Step 3: Thread `matches` down from `pair-stage.tsx`**

`PairStage` already receives `matches` (see `src/app/(app)/tournaments/[id]/page.tsx`, `pairsTab`). Add `matches={matches}` to every `<PairManager .../>` it renders, and add `matches: Match[]` to `PairManager`'s prop type, importing `Match` from `@/lib/types`.

- [ ] **Step 4: Run the gate**

Run: `npx tsc --noEmit && npx vitest run`
Expected: 0 TS errors; 938 tests passing.

- [ ] **Step 5: Verify in the browser**

Start the dev server if it is not running (`npm run dev`), open a tournament's `คู่` tab as the owner, and check:
1. A pencil button appears on each pair row; clicking it opens the dialog with current values filled in.
2. Renaming a pair and saving updates the row without a full page reload.
3. For a pair that has played, the class select and member buttons are disabled and the amber notice shows the real match count.
4. Opening a different pair reseeds the fields (this is what the `useEffect` in Task 3 guards).

- [ ] **Step 6: Commit**

```bash
git add src/components/tournament/pair-manager.tsx src/components/tournament/pair-stage.tsx
git commit -m "feat(tournament): open the pair edit dialog from the pair list

One dialog per list, not per row; match counts are derived once from the
matches already loaded by the page."
```

---

### Task 5: Player edit dialog, replacing inline editing

**Files:**
- Create: `src/components/tournament/player-edit-dialog.tsx`
- Modify: `src/components/tournament/team-manager.tsx` (`PlayerRow`, lines 181-250)
- Modify: `messages/th/tournament.json`, `messages/en/tournament.json`

**Interfaces:**
- Consumes: `updateTeamPlayerAction(playerId, { display_name?, level_id? }, tournamentId)` (existing, `tournaments.ts:736`).
- Produces: `<PlayerEditDialog player={...} tournamentId={...} levels={...} open={...} onOpenChange={...} />`

Per the spec, inline name/level editing is removed; the check-in button stays in the row.

- [ ] **Step 1: Add translation keys**

`messages/th/tournament.json` → new object `playerEditDialog`:

```json
"playerEditDialog": {
  "title": "แก้ไขผู้เล่น",
  "fieldName": "ชื่อ",
  "fieldLevel": "ระดับฝีมือ",
  "btnSave": "บันทึก",
  "btnCancel": "ยกเลิก",
  "toastSaved": "บันทึกผู้เล่นแล้ว",
  "tooltipEdit": "แก้ไข {name}",
  "ariaEdit": "แก้ไขผู้เล่น {name}"
}
```

`messages/en/tournament.json`:

```json
"playerEditDialog": {
  "title": "Edit player",
  "fieldName": "Name",
  "fieldLevel": "Level",
  "btnSave": "Save",
  "btnCancel": "Cancel",
  "toastSaved": "Player saved",
  "tooltipEdit": "Edit {name}",
  "ariaEdit": "Edit player {name}"
}
```

- [ ] **Step 2: Write the component**

Create `src/components/tournament/player-edit-dialog.tsx`:

```tsx
"use client";

import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { updateTeamPlayerAction } from "@/lib/actions/tournaments";
import type { Level, TeamPlayer } from "@/lib/types";

const NONE_SENTINEL = "__none__";

export function PlayerEditDialog({
  player,
  tournamentId,
  levels,
  open,
  onOpenChange,
}: {
  player: TeamPlayer;
  tournamentId: string;
  levels: Level[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations("tournament");
  const [name, setName] = useState(player.display_name);
  const [levelId, setLevelId] = useState(player.level_id ?? NONE_SENTINEL);
  const [isPending, startTransition] = useTransition();

  useEffect(() => {
    setName(player.display_name);
    setLevelId(player.level_id ?? NONE_SENTINEL);
  }, [player]);

  const save = () => startTransition(async () => {
    const res = await updateTeamPlayerAction(
      player.id,
      { display_name: name, level_id: levelId === NONE_SENTINEL ? null : levelId },
      tournamentId,
    );
    if (res && "error" in res) { toast.error(res.error); return; }
    toast.success(t("playerEditDialog.toastSaved"));
    onOpenChange(false);
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{t("playerEditDialog.title")}</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="player-name">{t("playerEditDialog.fieldName")}</Label>
            <Input id="player-name" value={name} onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") save(); }} />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="player-level">{t("playerEditDialog.fieldLevel")}</Label>
            <Select value={levelId} onValueChange={(v) => setLevelId(v ?? NONE_SENTINEL)}>
              <SelectTrigger id="player-level" className="w-full">
                <SelectValue placeholder={t("teamManager.levelPlaceholder")}>
                  {(value) => {
                    if (!value || value === NONE_SENTINEL) return t("teamManager.levelNone");
                    return levels.find((l) => l.id === value)?.label ?? t("teamManager.levelPlaceholder");
                  }}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE_SENTINEL}>{t("teamManager.levelNone")}</SelectItem>
                {levels.map((l) => (
                  <SelectItem key={l.id} value={l.id}>{l.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="ghost" size="sm" disabled={isPending}
            onClick={() => onOpenChange(false)}>
            {t("playerEditDialog.btnCancel")}
          </Button>
          <Button type="button" size="sm" disabled={isPending || !name.trim()} onClick={save}>
            {isPending && <Loader2 className="h-4 w-4 animate-spin" />}
            {t("playerEditDialog.btnSave")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
```

- [ ] **Step 3: Strip inline editing from `PlayerRow`**

In `src/components/tournament/team-manager.tsx`, remove from `PlayerRow`: the `editing` / `name` / `levelId` state, `save()`, `cancel()`, and the whole `{editing ? (...) : (...)}` branch. Keep the display branch, the check-in button, and the remove button. Replace the pencil/save controls with a single edit button that calls a new `onEdit` prop:

```tsx
<Tooltip>
  <TooltipTrigger asChild>
    <Button variant="ghost" size="icon" className="h-6 w-6"
      aria-label={t("playerEditDialog.ariaEdit", { name: p.display_name })}
      onClick={onEdit}>
      <Pencil className="h-3 w-3" />
    </Button>
  </TooltipTrigger>
  <TooltipContent>{t("playerEditDialog.tooltipEdit", { name: p.display_name })}</TooltipContent>
</Tooltip>
```

`PlayerRow` keeps the `levels` prop only for rendering the current level badge; it no longer needs `Select` or `Input`. Remove any import that becomes unused — `tsc` will not flag unused imports, but the lint step will.

- [ ] **Step 4: Own the dialog in the team card**

In the component that renders the `PlayerRow` list (`TeamCard`), add:

```tsx
const [editingPlayerId, setEditingPlayerId] = useState<string | null>(null);
const editingPlayer = team.players.find((p) => p.id === editingPlayerId) ?? null;
```

Pass `onEdit={() => setEditingPlayerId(p.id)}` to each row, and render once below the list:

```tsx
{editingPlayer && (
  <PlayerEditDialog
    player={editingPlayer}
    tournamentId={tournamentId}
    levels={levels}
    open={!!editingPlayerId}
    onOpenChange={(o) => setEditingPlayerId(o ? editingPlayerId : null)}
  />
)}
```

- [ ] **Step 5: Verify locale parity**

Run:

```bash
node -e "const th=require('./messages/th/tournament.json').playerEditDialog, en=require('./messages/en/tournament.json').playerEditDialog; const a=Object.keys(th).sort().join(','), b=Object.keys(en).sort().join(','); if(a!==b){console.error('KEY MISMATCH');process.exit(1)} console.log('playerEditDialog parity OK —',Object.keys(th).length,'keys')"
```

Expected: `playerEditDialog parity OK — 8 keys`.

- [ ] **Step 6: Run the gate, including a build**

Run: `npx tsc --noEmit && npx vitest run && npm run build`
Expected: 0 TS errors; 938 tests passing; build completes. The build matters here because `team-manager.tsx` is a large client component and this task deletes code from it.

- [ ] **Step 7: Verify in the browser**

Open the `ทีม` tab as the owner:
1. Rows no longer contain a text input; a pencil button opens the dialog.
2. Editing a name and saving updates the row.
3. Setting the level to "ไม่ระบุ" clears it (this is the `NONE_SENTINEL` path).
4. The check-in button and its green row tint still work, and the "X/N พร้อม" badge still counts correctly.

- [ ] **Step 8: Commit**

```bash
git add src/components/tournament/player-edit-dialog.tsx src/components/tournament/team-manager.tsx messages/th/tournament.json messages/en/tournament.json
git commit -m "feat(tournament): move player editing into a dialog

Replaces the inline input+select inside each roster row, which was cramped
on phones. Check-in stays in the row."
```

---

### Task 6: Ship Phase 1

**Files:**
- Modify: `src/lib/changelog.ts`, `CHANGELOG.md`, `package.json`, `spec.md`, `bug.md`

- [ ] **Step 1: Bump the version**

This is user-facing, so per `AGENTS.md` it needs a **minor** bump. Read the current version from `package.json`, increment the minor, and set the same value in all three places: `package.json`, `src/lib/changelog.ts` (new entry at the top), and `CHANGELOG.md`.

Changelog entry (TH, matching surrounding entries' voice):

```
แก้ไขคู่ได้แล้ว — เปลี่ยนชื่อคู่ ย้าย class และสลับตัวผู้เล่นผ่านหน้าต่างแก้ไข (คู่ที่ลงแข่งไปแล้วแก้ได้เฉพาะชื่อ) · แก้ไขผู้เล่นย้ายมาอยู่ในหน้าต่างแก้ไขแทนการแก้ในแถว
```

- [ ] **Step 2: Update `spec.md`**

Add `updatePairAction` to the Server Actions list, and add `pair-edit-dialog.tsx` / `player-edit-dialog.tsx` to the Components list. Note that `PlayerRow` no longer edits inline.

- [ ] **Step 3: Log the test run in `bug.md`**

Add a dated entry under `## Open` following the existing format, recording: tsc count, vitest count, build result, and what was verified in the browser.

- [ ] **Step 4: Final gate**

Run: `npx tsc --noEmit && npx vitest run && npm run build`
Expected: all clean.

- [ ] **Step 5: Commit and push**

```bash
git add -A
git commit -m "chore(release): pair + player edit dialogs (Phase 1)"
git push -u origin feat/bulk-roster-management
```

- [ ] **Step 6: Stop and report**

Do not start Phase 2. Report to the user: what shipped, what the browser checks showed, and that Phase 2 (multi-select + bulk edits) needs its own plan.

## Self-Review

Checked against the spec:

- **Spec coverage for Phase 1** — decision 6 (pair dialog: name/class/members/delete) → Tasks 3-4. Decision 7 (players move to dialog, check-in stays) → Task 5. Decision 11 (freeze class + members once played) → Tasks 1-2, enforced server-side *and* reflected in the UI. `updatePairAction` from the spec's action table → Task 2.
- **Deferred by design, not omitted** — `previewDeletionImpactAction`, the bulk actions, both RPCs, and `confirm-destructive-dialog.tsx` belong to Phases 2-3 and are named in the Scope note. Phase 1 keeps the repo's existing `window.confirm` for the in-dialog delete so it does not ship a half-built confirm component.
- **Type consistency** — `isPairRestructurable` / `blockedPairEditFields` are used with the same names and signatures in Tasks 2 and 3. `updatePairAction`'s input shape in Task 2 matches every call site in Task 3. `NONE_SENTINEL` in Task 5 matches the constant `team-manager.tsx` already uses, so level clearing behaves identically.
- **One gap found and closed** — Task 4 originally left `PairManager` without match data; it now threads `matches` from `pair-stage.tsx`, which already receives it from the page.
