import { describe, it, expect } from "vitest";
import { sortPlayersByLevel } from "../player-sort";
import type { Level } from "@/lib/types";

// Mirrors the live global catalog: BG 10 → P 40.
const LEVELS = [
  { id: "bg", label: "BG", real: 1, sort_order: 10 },
  { id: "n", label: "N", real: 2, sort_order: 20 },
  { id: "s", label: "S", real: 3, sort_order: 30 },
  { id: "p", label: "P", real: 4, sort_order: 40 },
].map((l) => ({ ...l, created_at: "", club_id: null })) as Level[];

type P = { id: string; display_name: string; role: "captain" | "member"; level_id: string | null };

const p = (id: string, level_id: string | null, role: "captain" | "member" = "member"): P => ({
  id,
  display_name: id,
  role,
  level_id,
});

const names = (rows: P[]) => rows.map((r) => r.id);

describe("sortPlayersByLevel", () => {
  it("puts the weakest band first", () => {
    const out = sortPlayersByLevel([p("s1", "s"), p("bg1", "bg"), p("p1", "p"), p("n1", "n")], LEVELS);
    expect(names(out)).toEqual(["bg1", "n1", "s1", "p1"]);
  });

  it("sinks unrated players to the bottom, below the weakest band", () => {
    const out = sortPlayersByLevel([p("none", null), p("bg1", "bg"), p("p1", "p")], LEVELS);
    expect(names(out)).toEqual(["bg1", "p1", "none"]);
  });

  it("treats a level id missing from the catalog as unrated rather than dropping the player", () => {
    const out = sortPlayersByLevel([p("ghost", "deleted-level"), p("n1", "n")], LEVELS);
    expect(names(out)).toEqual(["n1", "ghost"]);
  });

  it("puts the captain first within the same band", () => {
    const out = sortPlayersByLevel([p("aaa", "n"), p("zzz", "n", "captain")], LEVELS);
    expect(names(out)).toEqual(["zzz", "aaa"]);
  });

  it("falls back to name order inside a band", () => {
    const out = sortPlayersByLevel([p("charlie", "n"), p("alpha", "n"), p("bravo", "n")], LEVELS);
    expect(names(out)).toEqual(["alpha", "bravo", "charlie"]);
  });

  it("does not mutate the input array", () => {
    const input = [p("s1", "s"), p("bg1", "bg")];
    const before = names(input);
    sortPlayersByLevel(input, LEVELS);
    expect(names(input)).toEqual(before);
  });

  it("keeps every player — sorting never drops or duplicates a row", () => {
    const input = [p("a", "s"), p("b", null), p("c", "bg"), p("d", "n", "captain"), p("e", "n")];
    const out = sortPlayersByLevel(input, LEVELS);
    expect(out).toHaveLength(input.length);
    expect(new Set(names(out))).toEqual(new Set(names(input)));
  });
});
