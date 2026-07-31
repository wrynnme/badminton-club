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
