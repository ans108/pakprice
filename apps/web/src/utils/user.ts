import type { User } from '@supabase/supabase-js';

export interface UserProfileLike {
  full_name?: string | null;
  display_name?: string | null;
}

function titleCaseEmailLocalPart(email?: string | null): string {
  if (!email) return 'Account';
  const local = email.split('@')[0] ?? '';
  const cleaned = local
    .replace(/[._-]+/g, ' ')
    .replace(/\d+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return 'Account';

  return cleaned
    .split(' ')
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(' ');
}

/**
 * Resolves a human-friendly display name for a Supabase user without ever
 * returning a raw email address.
 */
export function getUserDisplayName(
  user: Pick<User, 'email' | 'user_metadata'> | null | undefined,
  profile?: UserProfileLike | null
): string {
  const candidates = [
    user?.user_metadata?.full_name,
    user?.user_metadata?.name,
    profile?.full_name,
    user?.user_metadata?.display_name,
    profile?.display_name,
  ];

  for (const raw of candidates) {
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (trimmed.length > 0 && !trimmed.includes('@')) {
        return trimmed;
      }
    }
  }

  return titleCaseEmailLocalPart(user?.email);
}

/**
 * Resolves 1–2 uppercase initials matching `getUserDisplayName()`.
 */
export function getUserInitials(
  user: Pick<User, 'email' | 'user_metadata'> | null | undefined,
  profile?: UserProfileLike | null
): string {
  const displayName = getUserDisplayName(user, profile);
  const words = displayName.split(/\s+/).filter(Boolean);

  if (words.length >= 2) {
    return (words[0][0] + words[words.length - 1][0]).toUpperCase();
  }
  if (words.length === 1) {
    return words[0].slice(0, 2).toUpperCase();
  }
  return 'A';
}
