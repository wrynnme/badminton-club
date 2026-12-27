import type { PairWithPlayers } from "@/lib/types";

/** Pair name → member names → short id: always something a person can point at. */
export function pairDisplayName(pair: PairWithPlayers): string {
  return (
    pair.display_pair_name ||
    [pair.player1?.display_name, pair.player2?.display_name].filter(Boolean).join(" / ") ||
    pair.id.slice(0, 6)
  );
}
