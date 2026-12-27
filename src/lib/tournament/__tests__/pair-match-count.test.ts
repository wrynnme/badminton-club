import { describe, expect, it } from "vitest";
import { countMatchesByPair } from "../pair-match-count";

const m = (pair_a_id: string | null, pair_b_id: string | null) => ({ pair_a_id, pair_b_id });

describe("countMatchesByPair", () => {
  it("counts a pair on either side, including when the other side is still open", () => {
    expect(countMatchesByPair([m("p1", "p2"), m(null, "p2"), m("p1", null), m(null, "p3")])).toEqual({
      p1: 2,
      p2: 2,
      p3: 1,
    });
  });

  it("counts one match once even if the same pair is on both sides", () => {
    expect(countMatchesByPair([m("p1", "p1")])).toEqual({ p1: 1 });
  });

  it("has no entry for a pair in no match", () => {
    expect(countMatchesByPair([m(null, null)])).toEqual({});
  });
});
