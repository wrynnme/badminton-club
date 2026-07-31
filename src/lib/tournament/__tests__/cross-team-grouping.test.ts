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
