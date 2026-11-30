// Entity conditions (`when` on any entity): which flags must be set for it to exist in the game.
// Terms separated by spaces or commas, all must hold; `!` negates a term:
//   "hard"              only on hard difficulty
//   "!hard"             everywhere but hard (= normal)
//   "arena-1:done"      after arena-1's boss is defeated (built in for every zone)
//   "returnPath !hard"  a custom flag (set by a flagTrigger or an arena's completeFlags), and not on hard
// No `when` = always there.

export const CONDITION_PATTERN = /^\s*!?[A-Za-z0-9_.:-]+(?:[\s,]+!?[A-Za-z0-9_.:-]+)*\s*$/;
export const FLAG_PATTERN = /^[A-Za-z0-9_.:-]+$/;
export const DIFFICULTIES = ['normal', 'hard'] as const;
export type Difficulty = (typeof DIFFICULTIES)[number];

/** The terms of a condition: flag names, each maybe negated. */
export function conditionTerms(when: string): { flag: string; not: boolean }[] {
  return when
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((t) => (t.startsWith('!') ? { flag: t.slice(1), not: true } : { flag: t, not: false }));
}

/**
 * Does a condition hold? `has(flag)`: true/false, or undefined = unknown (that term passes either way: the
 * editor's difficulty preview only knows the difficulty flags).
 */
export function conditionMet(when: string | undefined, has: (flag: string) => boolean | undefined): boolean {
  if (!when) return true;
  for (const { flag, not } of conditionTerms(when)) {
    const v = has(flag);
    if (v !== undefined && v === not) return false;
  }
  return true;
}
