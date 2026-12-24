type BrowserMessage =
  | { kind: 'event'; method: 'Fetch.requestPaused'; requestId: string; url: string }
  | { kind: 'event'; method: 'Network.requestWillBeSent'; url: string }
  | {
      kind: 'event';
      method: 'Network.webSocketFrameReceived';
      payload: string;
      sessionId: string | undefined;
    }
  | { kind: 'result'; id: number; result: Record<string, unknown> }
  | { kind: 'error'; id: number; code: number };

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseJson(data: string): unknown {
  try {
    return JSON.parse(data) as unknown;
  } catch (error) {
    if (error instanceof SyntaxError) return;
    throw error;
  }
}

export function parseBrowserSmokeMessage(data: unknown): BrowserMessage | undefined {
  if (typeof data !== 'string') return;
  const message = parseJson(data);
  if (!isObject(message)) return;
  if ('method' in message) {
    if ('id' in message || !isObject(message.params)) return;
    const { sessionId } = message;
    const { requestId, request, response } = message.params;
    switch (message.method) {
      case 'Fetch.requestPaused':
        if (
          typeof requestId === 'string' &&
          requestId &&
          isObject(request) &&
          typeof request.url === 'string'
        )
          return { kind: 'event', method: message.method, requestId, url: request.url };
        break;
      case 'Network.requestWillBeSent':
        if (isObject(request) && typeof request.url === 'string')
          return { kind: 'event', method: message.method, url: request.url };
        break;
      case 'Network.webSocketFrameReceived':
        if (!isObject(response) || typeof response.payloadData !== 'string') break;
        if (sessionId !== undefined && (typeof sessionId !== 'string' || !sessionId)) break;
        return {
          kind: 'event',
          method: message.method,
          payload: response.payloadData,
          sessionId,
        };
    }
    return;
  }
  const { id, error, result } = message;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) return;
  if ('error' in message) {
    if (
      !('result' in message) &&
      isObject(error) &&
      typeof error.message === 'string' &&
      typeof error.code === 'number' &&
      Number.isSafeInteger(error.code)
    )
      return { kind: 'error', id, code: error.code };
    return;
  }
  if (isObject(result)) return { kind: 'result', id, result };
}

export function browserSmokeCreatedMessageId(payload: string): string | undefined {
  if (!payload.startsWith('42[')) return;
  const event = parseJson(payload.slice(2));
  if (Array.isArray(event) && event[0] === 'message:created' && isObject(event[1])) {
    const { messageId } = event[1];
    return typeof messageId === 'string' ? messageId : undefined;
  }
}

export function trackBrowserSmokeNotices(attachedSessionId: string) {
  const primary = new Set<string>();
  const secondary = new Set<string>();
  return {
    record(payload: string, sessionId: string | undefined) {
      const messageId = browserSmokeCreatedMessageId(payload);
      if (messageId === undefined) return;
      if (sessionId === undefined) primary.add(messageId);
      if (sessionId === attachedSessionId) secondary.add(messageId);
    },
    receivedInBothTabs(messageId: string) {
      return primary.has(messageId) && secondary.has(messageId);
    },
  };
}

type BrowserCommand = <T>(method: string, params: Record<string, unknown>) => Promise<T>;
let browserObjectGroup = 0;

export async function callBrowserSmokeFunction<Args extends (string | boolean)[], Result>(
  call: BrowserCommand,
  fn: (this: Document, ...args: Args) => Result,
  ...args: Args
): Promise<Result> {
  const objectGroup = 'rajcord-auth-smoke-' + ++browserObjectGroup;
  let completed = false;
  try {
    const document = await call<{ result: { objectId?: string }; exceptionDetails?: unknown }>(
      'Runtime.evaluate',
      { expression: 'document', objectGroup },
    );
    const { objectId } = document.result;
    if (document.exceptionDetails || !objectId)
      throw new Error('Browser smoke document is unavailable.');
    const response = await call<{ result: { value: Result }; exceptionDetails?: unknown }>(
      'Runtime.callFunctionOn',
      {
        objectId,
        functionDeclaration: fn.toString(),
        arguments: args.map((value) => ({ value })),
        returnByValue: true,
        awaitPromise: true,
        userGesture: true,
      },
    );
    if (response.exceptionDetails) throw new Error('Browser smoke function failed.');
    completed = true;
    return response.result.value;
  } finally {
    // A navigation may already have discarded the objects. Preserve the original action error.
    await call('Runtime.releaseObjectGroup', { objectGroup }).catch((error: unknown) => {
      if (completed) throw error;
    });
  }
}

export function writeComposerDraft(this: Document, value: string) {
  const input = this.querySelector<HTMLTextAreaElement>('textarea[name=message]');
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
  if (!input || !setValue) throw new Error('Message composer is unavailable.');
  input.focus();
  setValue.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

export function notificationSenderPreference(
  this: Document,
  username: string,
  labelPrefix: '' | 'Mute alerts from ' | 'Prioritize alerts from ',
  requireChecked: boolean,
): boolean {
  const row = Array.from(this.querySelectorAll('.notification-sender')).find(
    (candidate) => candidate.querySelector('span > small')?.textContent === '@' + username,
  );
  if (!row || !labelPrefix) return Boolean(row);
  const input = Array.from(row.querySelectorAll('input')).find((candidate) =>
    candidate.getAttribute('aria-label')?.startsWith(labelPrefix),
  );
  if (!input || input.matches(':disabled') || (requireChecked && !input.checked)) return false;
  input.click();
  return true;
}

export function selectNotificationMode(this: Document, value: 'default' | 'muted'): boolean {
  const input = this.querySelector<HTMLSelectElement>('.notification-settings select');
  if (!input || input.matches(':disabled')) return false;
  input.value = value;
  if (input.value !== value) return false;
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
}
