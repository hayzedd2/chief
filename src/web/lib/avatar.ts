/**
 * A small set of curated color triples that look good together on dark
 * backgrounds. A random palette and angle are picked for the sidebar avatar.
 */
const AVATAR_GRADIENTS: ReadonlyArray<readonly [string, string, string]> = [
  ['#7c3aed', '#db2777', '#f59e0b'],
  ['#0ea5e9', '#22d3ee', '#6366f1'],
  ['#10b981', '#84cc16', '#0ea5e9'],
  ['#f97316', '#ef4444', '#ec4899'],
  ['#8b5cf6', '#3b82f6', '#06b6d4'],
  ['#f43f5e', '#fb923c', '#facc15'],
];

/** Build a random, pleasant CSS gradient for the settings avatar. */
export function createAvatarGradient(random: () => number = Math.random): string {
  const paletteIndex = Math.floor(random() * AVATAR_GRADIENTS.length);
  const palette =
    AVATAR_GRADIENTS[Math.min(Math.max(paletteIndex, 0), AVATAR_GRADIENTS.length - 1)]!;
  const angle = 110 + Math.floor(random() * 140);
  return `linear-gradient(${angle}deg, ${palette[0]} 0%, ${palette[1]} 52%, ${palette[2]} 100%)`;
}
