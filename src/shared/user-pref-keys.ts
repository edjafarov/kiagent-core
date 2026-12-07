/** Preferences that belong to the user and follow them to every device (spec
 *  7.9). They live in the copied table `user_prefs` under `core.<key>`; the
 *  rest stay in `prefs.json` on this machine. */
export const USER_PREF_KEYS = [
  'outbound',
  'calendar',
  'features',
  'theme',
  'headsup',
] as const;
export type UserPrefKey = (typeof USER_PREF_KEYS)[number];

export const MAX_MUTED_CLIENTS = 50;

/** The muted heads-up apps from a stored `{ muted: string[] }`: names only,
 *  no blanks or repeats, at most 50. Anything else means nobody is muted. */
export function mutedClientNames(raw: unknown): string[] {
  const muted =
    raw && typeof raw === 'object' ? (raw as { muted?: unknown }).muted : null;
  if (!Array.isArray(muted)) return [];
  return [
    ...new Set(
      muted.filter((m): m is string => typeof m === 'string' && m !== ''),
    ),
  ].slice(0, MAX_MUTED_CLIENTS);
}
