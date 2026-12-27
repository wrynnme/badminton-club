/**
 * How many matches each pair is in, on either side and in any status.
 * Feed it every match of the tournament: a list pre-filtered on `pair_a_id`
 * misses pairs that so far only sit on side B of an open knockout slot.
 */
export function countMatchesByPair(
  matches: { pair_a_id: string | null; pair_b_id: string | null }[],
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const { pair_a_id, pair_b_id } of matches) {
    for (const id of new Set([pair_a_id, pair_b_id])) {
      if (id) counts[id] = (counts[id] ?? 0) + 1;
    }
  }
  return counts;
}
