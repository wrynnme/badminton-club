import type { Level, TeamPlayer } from "@/lib/types";

// Roster order in the pair pickers follows skill, not insertion order: an owner
// building pairs scans for a level band ("who else is N?"), so the buttons group
// by band, weakest first. `levels.sort_order` is the catalog's own ordering
// (BG 10 → P 40) and is what levels.ts orders by everywhere else; `real` is the
// numeric skill value it defaults from.
//
// Ties break the way the roster already reads elsewhere: captain first, then by
// name. Players with no level land last — an unrated player has no band to sit in,
// and putting them above BG would read as "weaker than the weakest".

export function sortPlayersByLevel<T extends Pick<TeamPlayer, "id" | "display_name" | "role" | "level_id">>(
  players: readonly T[],
  levels: readonly Level[],
): T[] {
  const orderById = new Map(levels.map((l) => [l.id, l.sort_order]));

  return [...players].sort((a, b) => {
    const oa = a.level_id ? orderById.get(a.level_id) : undefined;
    const ob = b.level_id ? orderById.get(b.level_id) : undefined;

    // Unrated (or referencing a level not in the catalog) sinks to the bottom.
    if (oa === undefined && ob !== undefined) return 1;
    if (oa !== undefined && ob === undefined) return -1;
    if (oa !== undefined && ob !== undefined && oa !== ob) return oa - ob;

    const capA = a.role === "captain" ? 0 : 1;
    const capB = b.role === "captain" ? 0 : 1;
    if (capA !== capB) return capA - capB;

    return a.display_name.localeCompare(b.display_name, "th");
  });
}
