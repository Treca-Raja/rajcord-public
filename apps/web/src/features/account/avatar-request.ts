import {
  InvalidApiResponseError,
  validateApiResponse,
  type ApiResponseFor,
  type ProfileAvatarEdit,
} from '@tricord/shared';

const route = '/account/profile/avatar';
const maxResponseBytes = 16 * 1024;

async function readJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new InvalidApiResponseError();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(text + decoder.decode());
      bytes += value.byteLength;
      if (bytes > maxResponseBytes) {
        reader.cancel().catch(() => {});
        throw new InvalidApiResponseError();
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

export async function saveAvatar(
  edit: ProfileAvatarEdit,
  file: File | undefined,
  userId: string,
  csrfToken: string,
  signal: AbortSignal,
): Promise<ApiResponseFor<typeof route, 'POST'>> {
  const body = new FormData();
  body.set('profile', JSON.stringify(edit));
  if (file) body.set('image', file);
  const response = await fetch('/api' + route, {
    method: 'POST',
    headers: { 'X-CSRF-Token': csrfToken },
    credentials: 'same-origin',
    mode: 'same-origin',
    signal,
    body,
  });
  const data = await readJson(response).catch((cause: unknown) => {
    if (signal.aborted) throw cause;
    if (response.ok) throw new InvalidApiResponseError();
  });
  if (!response.ok) {
    const error =
      data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
        ? data.error
        : 'Request failed.';
    throw Object.assign(new Error(error), { status: response.status });
  }
  validateApiResponse(route, 'POST', data);
  const result = data as ApiResponseFor<typeof route, 'POST'>;
  if (
    result.profile.id !== userId ||
    (result.avatarVersion === null) !== (edit.action === 'remove')
  )
    throw new InvalidApiResponseError();
  return result;
}
