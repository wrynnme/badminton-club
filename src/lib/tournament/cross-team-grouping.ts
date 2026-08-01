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
