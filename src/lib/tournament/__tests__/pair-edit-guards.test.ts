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
