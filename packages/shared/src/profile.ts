export const DISPLAY_NAME_LIMIT = 80;
export const PROFILE_BIO_LIMIT = 280;
export const PROFILE_AUTHOR_BATCH_LIMIT = 100;
export const PROFILE_AVATAR_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export const PROFILE_AVATAR_MAX_FILE_BYTES = 5 * 1024 * 1024;
export const PROFILE_AVATAR_MAX_PIXELS = 16_000_000;
export const PROFILE_AVATAR_MAX_AXIS = 8192;
export const PROFILE_AVATAR_SIZE = 256;
export const PROFILE_AVATAR_MAX_OUTPUT_BYTES = 128 * 1024;

export interface ProfileAvatarCrop {
  x: number;
  y: number;
  size: number;
}

export type ProfileAvatarEdit = { displayName: string; bio: string; revision: number } & (
  { action: 'replace'; crop: ProfileAvatarCrop } | { action: 'remove' }
);

export function profileFieldError(value: string, field: 'displayName' | 'bio') {
  const text = value.trim();
  if (field === 'displayName' && !text) return 'Enter a display name.';
  const limit = field === 'displayName' ? DISPLAY_NAME_LIMIT : PROFILE_BIO_LIMIT;
  const label = field === 'displayName' ? 'Display name' : 'About me';
  if (text.length > limit) return `${label} must be ${limit} characters or fewer.`;
  if (text.includes('\0')) return `${label} contains an invalid character.`;
  return '';
}
