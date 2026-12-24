import { describe, expect, it, vi } from 'vitest';
import {
  browserSmokeCreatedMessageId,
  callBrowserSmokeFunction,
  parseBrowserSmokeMessage,
  trackBrowserSmokeNotices,
} from './browser-smoke-cdp.js';

describe('browser smoke CDP messages', () => {
  it.each([
    [
      'Fetch.requestPaused',
      { requestId: 'fixture', request: { url: 'http://127.0.0.1/fixture' } },
      { requestId: 'fixture', url: 'http://127.0.0.1/fixture' },
    ],
    [
      'Network.requestWillBeSent',
      { request: { url: 'http://127.0.0.1/fixture' } },
      { url: 'http://127.0.0.1/fixture' },
    ],
    [
      'Network.webSocketFrameReceived',
      { response: { payloadData: '42[]' } },
      { payload: '42[]', sessionId: undefined },
    ],
  ])('accepts only the data needed by %s', (method, params, expected) => {
    expect(parseBrowserSmokeMessage(JSON.stringify({ method, params }))).toEqual({
      kind: 'event',
      method,
      ...expected,
    });
  });

  it('accepts successful replies, including attached-session replies, and command errors', () => {
    expect(parseBrowserSmokeMessage('{"id":1,"sessionId":"tab","result":{}}')).toEqual({
      kind: 'result',
      id: 1,
      result: {},
    });
    expect(
      parseBrowserSmokeMessage(
        '{"id":2,"error":{"code":-32000,"message":"Opaque fixture detail"}}',
      ),
    ).toEqual({
      kind: 'error',
      id: 2,
      code: -32000,
    });
  });

  it.each([
    new Uint8Array([]),
    '{',
    'null',
    '[]',
    '{"method":"Network.unknown","params":{}}',
    '{"method":"Fetch.requestPaused","params":[]}',
    '{"method":"Fetch.requestPaused"}',
    '{"method":"Fetch.requestPaused","params":{"requestId":"fixture"}}',
    '{"method":"Fetch.requestPaused","params":{"requestId":"","request":{"url":"http://127.0.0.1"}}}',
    '{"method":"Fetch.requestPaused","params":{"requestId":3,"request":{"url":"http://127.0.0.1"}}}',
    '{"method":"Network.requestWillBeSent","params":{"request":{"url":3}}}',
    '{"method":"Network.webSocketFrameReceived","params":{"response":{"payloadData":3}}}',
    '{"method":"Network.webSocketFrameReceived","sessionId":3,"params":{"response":{"payloadData":"42[]"}}}',
    '{"method":"Network.webSocketFrameReceived","sessionId":"","params":{"response":{"payloadData":"42[]"}}}',
    '{"method":null,"id":1,"result":{}}',
    '{"method":"Fetch.requestPaused","params":{},"id":1}',
    '{"id":"1","result":{}}',
    '{"id":-1,"result":{}}',
    '{"id":1.5,"result":{}}',
    '{"id":1,"result":[]}',
    '{"id":1,"error":{"message":3}}',
    '{"id":1,"error":{"code":"-32000","message":"Unexpected"}}',
    '{"id":1,"result":{},"error":{"message":"Unexpected"}}',
  ])('ignores an invalid or unrelated message %s', (data) => {
    expect(parseBrowserSmokeMessage(data)).toBeUndefined();
  });

  it('ignores malformed and unrelated nested Socket.IO frames', () => {
    expect(browserSmokeCreatedMessageId('42["message:created",{"messageId":"fixture"}]')).toBe(
      'fixture',
    );
    for (const payload of [
      '42["message:created",',
      '42["message:created",{"messageId":2}]',
      '42["presence:updated",{"messageId":"fixture"}]',
      '2',
    ])
      expect(browserSmokeCreatedMessageId(payload)).toBeUndefined();
  });

  it('requires a notice from the root tab and the expected attached tab', () => {
    const notices = trackBrowserSmokeNotices('expected-tab');
    const params = { response: { payloadData: '42["message:created",{"messageId":"fixture"}]' } };
    function receive(sessionId?: string) {
      const event = parseBrowserSmokeMessage(
        JSON.stringify({ method: 'Network.webSocketFrameReceived', params, sessionId }),
      );
      if (event?.kind !== 'event' || event.method !== 'Network.webSocketFrameReceived')
        throw new Error('Expected a parsed WebSocket frame.');
      notices.record(event.payload, event.sessionId);
    }

    receive();
    receive();
    receive('other-tab');
    expect(notices.receivedInBothTabs('fixture')).toBe(false);
    receive('expected-tab');
    expect(notices.receivedInBothTabs('fixture')).toBe(true);
    expect(notices.receivedInBothTabs('other-message')).toBe(false);
  });
});

describe('browser smoke functions', () => {
  const document = { result: { objectId: 'fixture-doc' } };

  function readFixture(this: Document, value: string, enabled: boolean) {
    return enabled ? value : this.title;
  }

  it('sends quoted, multiline, and Unicode values separately from the function declaration', async () => {
    const command = vi.fn(async (method: string, _params: Record<string, unknown>) => {
      if (method === 'Runtime.evaluate') return document;
      if (method === 'Runtime.callFunctionOn') return { result: { value: 'fixture result' } };
      return {};
    });
    const call = command as Parameters<typeof callBrowserSmokeFunction>[0];
    const text = "“Café” 'quoted' \\path\n🎮";
    await expect(callBrowserSmokeFunction(call, readFixture, text, true)).resolves.toBe(
      'fixture result',
    );
    expect(command.mock.calls).toEqual([
      ['Runtime.evaluate', { expression: 'document', objectGroup: expect.any(String) }],
      [
        'Runtime.callFunctionOn',
        {
          objectId: 'fixture-doc',
          functionDeclaration: readFixture.toString(),
          arguments: [{ value: text }, { value: true }],
          returnByValue: true,
          awaitPromise: true,
          userGesture: true,
        },
      ],
      ['Runtime.releaseObjectGroup', { objectGroup: expect.any(String) }],
    ]);
    expect(command.mock.calls[2]?.[1]).toEqual({
      objectGroup: command.mock.calls[0]?.[1].objectGroup,
    });
  });

  it('releases the object group when execution fails and preserves the original error', async () => {
    const command = vi.fn(async (method: string) => {
      if (method === 'Runtime.evaluate') return document;
      if (method === 'Runtime.releaseObjectGroup') throw new Error('Browser disconnected.');
      return { exceptionDetails: {}, result: {} };
    });
    const call = command as Parameters<typeof callBrowserSmokeFunction>[0];
    await expect(callBrowserSmokeFunction(call, readFixture, 'fixture', false)).rejects.toThrow(
      'Browser smoke function failed.',
    );
    expect(command).toHaveBeenLastCalledWith('Runtime.releaseObjectGroup', {
      objectGroup: expect.any(String),
    });
  });
});
