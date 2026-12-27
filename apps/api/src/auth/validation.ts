import { profileFieldError } from '@tricord/shared';

export class HttpError extends Error {
  constructor(
    public statusCode: number,
    message: string,
  ) {
    super(message);
  }
}
export function profileEdit(body: Record<string, unknown>) {
  const { displayName, bio, revision } = body;
  if (typeof displayName !== 'string') throw new HttpError(400, 'Enter a display name.');
  if (typeof bio !== 'string') throw new HttpError(400, 'Enter About me as text.');
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0)
    throw new HttpError(400, 'Invalid profile revision.');
  const error = profileFieldError(displayName, 'displayName') || profileFieldError(bio, 'bio');
  if (error) throw new HttpError(400, error);
  return { displayName: displayName.trim(), bio: bio.trim(), revision };
}

export function requestedAvatarVersion(value: string | undefined) {
  if (value === undefined) return null;
  const version = Number(value);
  if (!/^[1-9][0-9]{0,9}$/.test(value) || version > 2147483647)
    throw new HttpError(400, 'Invalid avatar version.');
  return version;
}

export function input(value: unknown, allowed: string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new HttpError(400, 'Invalid request.');
  const body = value as Record<string, unknown>;
  if (Object.keys(body).some((key) => !allowed.includes(key)))
    throw new HttpError(400, 'Unexpected request field.');
  return body;
}
export function text(value: unknown, min: number, max: number, label: string) {
  if (typeof value !== 'string' || value.trim().length < min || value.trim().length > max)
    throw new HttpError(400, 'Invalid ' + label + '.');
  return value.trim();
}
export function username(value: unknown) {
  const result = text(value, 3, 32, 'username').toLowerCase();
  if (!/^[a-z0-9_]+$/.test(result))
    throw new HttpError(400, 'Username must use 3–32 letters, numbers or underscores.');
  return result;
}
export function password(value: unknown) {
  if (typeof value !== 'string' || value.length < 12 || value.length > 128)
    throw new HttpError(400, 'Use a password between 12 and 128 characters.');
  return value;
}
export function uuid(value: unknown) {
  if (
    typeof value !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
  )
    throw new HttpError(400, 'Invalid identifier.');
  return value.toLowerCase();
}
