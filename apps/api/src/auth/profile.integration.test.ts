import { randomUUID } from 'node:crypto';
import { io as connect, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type {
  AuthState,
  ChatAck,
  ChatMessage,
  ClientToServerEvents,
  Conversation,
  PresenceDelta,
  PresenceSnapshot,
  ServerToClientEvents,
} from '@tricord/shared';
import { PRESENCE_TIMING } from '@tricord/shared';
import { createApp } from '../app.js';
import { testDatabase } from '../db/test-database.js';
import { AuthService } from './service.js';

const origin = 'http://127.0.0.1:5173';
const password = 'Profile-fixture-' + randomUUID();
const initial = { displayName: 'Profile member', bio: '', revision: 0 };
type Login = AuthState & { cookie: string };
type Client = Socket<ServerToClientEvents, ClientToServerEvents>;
let database: Awaited<ReturnType<typeof testDatabase>>;
let server: ReturnType<typeof createApp>;
let service: AuthService;
let owner: Login;
let address: string;

function get(path: string, account?: Login) {
  return server.app.inject({
    url: '/api' + path,
    headers: account ? { cookie: account.cookie } : {},
  });
}

function write(
  method: 'POST' | 'PATCH' | 'DELETE',
  path: string,
  payload: Record<string, unknown> | undefined,
  account?: Login,
  headerOverrides: Record<string, string> = {},
) {
  return server.app.inject({
    method,
    url: '/api' + path,
    headers: {
      origin,
      ...(account ? { cookie: account.cookie, 'x-csrf-token': account.csrfToken } : {}),
      ...headerOverrides,
    },
    payload,
  });
}

async function login(username: string) {
  const response = await write('POST', '/auth/login', { username, password, remember: false });
  expect(response.statusCode).toBe(200);
  return {
    ...response.json<AuthState>(),
    cookie: response.headers['set-cookie']!.toString().split(';')[0]!,
  };
}

async function member(username: string, approved = true) {
  const user = await service.register({ username, displayName: initial.displayName, password });
  if (approved) await changeStatus(user.id, 'approve');
  return login(user.username);
}

async function changeStatus(id: string, action: 'approve' | 'suspend' | 'remove') {
  expect((await write('POST', '/admin/accounts/' + id, { action }, owner)).statusCode).toBe(200);
}

const memberPath = (id: string) => '/members/' + id + '/profile';

async function waitForBlockedRequest(blocker: number) {
  await expect
    .poll(
      async () => {
        const { rows } = await database.database.pool.query<{ blocked: boolean }>(
          `SELECT EXISTS(SELECT 1 FROM pg_stat_activity
           WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid))) AS blocked`,
          [blocker],
        );
        return rows[0]!.blocked;
      },
      { timeout: 3000 },
    )
    .toBe(true);
}

beforeAll(async () => {
  database = await testDatabase();
  service = new AuthService(database.database.pool);
  const user = await service.bootstrap('profile_owner', 'Profile owner', password);
  server = createApp({ databaseUrl: database.url, allowedOrigins: [origin], rateLimits: false });
  address = await server.app.listen({ host: '127.0.0.1', port: 0 });
  owner = await login(user.username);
});

afterAll(async () => {
  try {
    await server?.app.close();
  } finally {
    await database?.cleanup();
  }
});

it('defaults to a blank bio, persists boundary-size profile edits and lets the account clear its bio', async () => {
  const editor = await member('profile_editor');
  const { id, username } = editor.user;
  const path = memberPath(id);
  const original = await get(path, owner);
  expect(original.statusCode).toBe(200);
  expect(original.headers['cache-control']).toBe('no-store');
  expect(original.json()).toEqual({ profile: { id, username, ...initial } });

  const displayName = 'D'.repeat(80);
  const bio = 'First line\n<script>fixture text</script>\n'.padEnd(280, 'B');
  const saved = await write(
    'PATCH',
    '/account/profile',
    { displayName: ' ' + displayName + ' ', bio: '\t' + bio + '\n', revision: 0 },
    editor,
  );
  expect(saved.statusCode).toBe(200);
  const edited = { id, username, displayName, bio, revision: 1 };
  expect(saved.json()).toEqual({ profile: edited });
  expect((await get(path, await login(username))).json()).toEqual({ profile: edited });
  const stored = await database.database.pool.query(
    'SELECT display_name,bio,profile_revision FROM users WHERE id=$1',
    [id],
  );
  expect(stored.rows).toEqual([{ display_name: displayName, bio, profile_revision: 1 }]);

  const publicIdentity = { ...editor.user, displayName };
  expect((await get('/auth/me', editor)).json().user).toEqual(publicIdentity);
  expect((await get('/members', owner)).json().users).toContainEqual({
    ...publicIdentity,
    avatarVersion: null,
  });

  const cleared = await write(
    'PATCH',
    '/account/profile',
    { displayName, bio: ' \n\t ', revision: 1 },
    editor,
  );
  expect(cleared.statusCode).toBe(200);
  expect((await get(path, owner)).json()).toEqual({
    profile: { ...edited, bio: '', revision: 2 },
  });
});

it('requires approval, session, CSRF and trusted origin and hides inactive profile reads', async () => {
  const approved = await member('profile_approved');
  const pending = await member('profile_pending', false);
  const target = memberPath(approved.user.id);
  const unknown = await get(memberPath(randomUUID()), owner);
  expect(unknown.statusCode).toBe(404);
  const redacted = await get(memberPath(pending.user.id), owner);
  expect(redacted.statusCode).toBe(404);
  expect(redacted.json()).toEqual(unknown.json());
  expect((await get(target)).statusCode).toBe(401);
  expect((await get(target, pending)).statusCode).toBe(403);
  expect((await write('PATCH', '/account/profile', initial)).statusCode).toBe(401);
  expect((await write('PATCH', '/account/profile', initial, pending)).statusCode).toBe(403);
  expect(
    (await write('PATCH', '/account/profile', initial, approved, { 'x-csrf-token': 'wrong' }))
      .statusCode,
  ).toBe(403);
  expect(
    (
      await write('PATCH', '/account/profile', initial, approved, {
        origin: 'https://untrusted.example',
      })
    ).statusCode,
  ).toBe(403);
  expect((await get(target, approved)).json().profile).toMatchObject(initial);

  await changeStatus(approved.user.id, 'suspend');
  expect((await get(memberPath(owner.user.id), approved)).statusCode).toBe(401);
  expect((await write('PATCH', '/account/profile', initial, approved)).statusCode).toBe(401);
  const suspended = await get(target, owner);
  expect(suspended.statusCode).toBe(404);
  expect(suspended.json()).toEqual(unknown.json());
  await changeStatus(approved.user.id, 'remove');
  const removed = await get(target, owner);
  expect(removed.statusCode).toBe(404);
  expect(removed.json()).toEqual(unknown.json());
});

it('rejects malformed, over-limit and foreign profile edits without changing the stored state', async () => {
  const editor = await member('profile_validation');
  const path = memberPath(editor.user.id);
  const original = (await get(path, owner)).json();
  const unchangedOwner = (await get(memberPath(owner.user.id), editor)).json();
  const changes = [
    { displayName: ' ' },
    { displayName: 'D'.repeat(81) },
    { bio: 'B'.repeat(281) },
    { bio: 'null\0character' },
    { bio: null },
    { revision: -1 },
    { revision: 0.5 },
    { revision: '0' },
    { userId: owner.user.id },
    { isOwner: true },
  ];
  for (const change of changes) {
    const rejected = await write('PATCH', '/account/profile', { ...initial, ...change }, editor);
    expect(rejected.statusCode).toBe(400);
  }
  expect((await get(path, owner)).json()).toEqual(original);
  expect((await get(memberPath(owner.user.id), editor)).json()).toEqual(unchangedOwner);
});

it('requires current group membership and a visible nondeleted message for author profile and identity reads', async () => {
  const viewer = await member('profile_history_viewer');
  const formerAuthor = await member('profile_history_author');
  const created = await write(
    'POST',
    '/conversations',
    { kind: 'group', name: 'Profile history' },
    owner,
  );
  expect(created.statusCode).toBe(201);
  const { conversation } = created.json<{ conversation: Conversation }>();
  const path = `/conversations/${conversation.id}`;
  const authorProfile = (messageId: string) => `${path}/messages/${messageId}/author-profile`;
  const batch = (messageIds: string[]) =>
    write('POST', `${path}/author-identities`, { messageIds }, viewer);
  async function join(account: Login) {
    const invitation = await write(
      'POST',
      `${path}/invitations`,
      { userId: account.user.id },
      owner,
    );
    expect(invitation.statusCode).toBe(200);
    const { id } = invitation.json<{ id: string }>();
    expect((await write('POST', `/invitations/${id}`, { accept: true }, account)).statusCode).toBe(
      200,
    );
  }
  async function send(account: Login, body: string) {
    const response = await write(
      'POST',
      `${path}/messages`,
      { body, clientId: randomUUID() },
      account,
    );
    expect(response.statusCode).toBe(200);
    return response.json<{ message: ChatMessage }>().message.id;
  }

  await join(formerAuthor);
  await join(viewer);
  const visible = await send(formerAuthor, 'First membership period');
  expect((await write('POST', `${path}/membership`, { action: 'leave' }, viewer)).statusCode).toBe(
    200,
  );
  const formerMember = await get(authorProfile(visible), viewer);
  expect(formerMember.statusCode).toBe(404);
  expect(Object.keys(formerMember.json())).toEqual(['error']);
  const formerMemberBatch = await batch([visible]);
  expect(formerMemberBatch.statusCode).toBe(404);
  expect(Object.keys(formerMemberBatch.json())).toEqual(['error']);

  // Give the gap and deletion witnesses distinct authors so either leak changes the batch result.
  const absent = await send(owner, 'During absence');
  await join(viewer);
  const deleted = await send(viewer, 'Later deleted');
  expect((await get(authorProfile(deleted), viewer)).statusCode).toBe(200);
  expect((await write('DELETE', `${path}/messages/${deleted}`, undefined, viewer)).statusCode).toBe(
    200,
  );

  const displayName = 'Updated historical author';
  const bio = 'Bio from the message author';
  const edited = await write(
    'PATCH',
    '/account/profile',
    { ...initial, displayName, bio },
    formerAuthor,
  );
  expect(edited.statusCode).toBe(200);
  await changeStatus(formerAuthor.user.id, 'suspend');
  expect((await get(memberPath(formerAuthor.user.id), viewer)).statusCode).toBe(404);

  const summary = { id: formerAuthor.user.id, username: formerAuthor.user.username, displayName };
  const historical = await get(authorProfile(visible), viewer);
  expect(historical.statusCode).toBe(200);
  expect(historical.json()).toEqual({ profile: { ...summary, bio, revision: 1 } });
  const missingId = randomUUID();
  const missing = await get(authorProfile(missingId), viewer);
  expect(missing.statusCode).toBe(404);
  expect(Object.keys(missing.json())).toEqual(['error']);
  for (const hidden of [absent, deleted]) {
    const denied = await get(authorProfile(hidden), viewer);
    expect(denied.statusCode).toBe(404);
    expect(denied.json()).toEqual(missing.json());
  }

  const mixed = await batch([absent, visible, deleted, missingId, visible]);
  expect(mixed.statusCode).toBe(200);
  expect(mixed.json()).toEqual({ authors: [summary] });
  const hiddenOnly = await batch([absent, deleted, missingId]);
  expect(hiddenOnly.statusCode).toBe(200);
  expect(hiddenOnly.json()).toEqual({ authors: [] });
});

it.each([
  ['profile', 'revoked'],
  ['profile', 'expired'],
  ['identities', 'revoked'],
  ['identities', 'expired'],
] as const)('withholds queued author %s reads when the session is %s', async (route, state) => {
  const viewer = await member(`queued_${route}_${state}`);
  const created = await write(
    'POST',
    '/conversations',
    { kind: 'channel', name: `Queued ${route} ${state}` },
    owner,
  );
  expect(created.statusCode).toBe(201);
  const { conversation } = created.json<{ conversation: Conversation }>();
  const path = `/conversations/${conversation.id}`;
  const sent = await write(
    'POST',
    `${path}/messages`,
    { body: 'Author witness', clientId: randomUUID() },
    owner,
  );
  expect(sent.statusCode).toBe(200);
  const { message } = sent.json<{ message: ChatMessage }>();
  const pool = database.database.pool;
  const locker = await pool.connect();
  let read: ReturnType<typeof get> | undefined;
  try {
    await locker.query('BEGIN');
    const { rows } = await locker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    await locker.query('SELECT id FROM conversations WHERE id=$1 FOR UPDATE', [conversation.id]);
    read =
      route === 'profile'
        ? get(`${path}/messages/${message.id}/author-profile`, viewer)
        : write('POST', `${path}/author-identities`, { messageIds: [message.id] }, viewer);
    await waitForBlockedRequest(rows[0]!.pid);
    if (state === 'revoked') {
      expect((await write('POST', '/auth/logout', undefined, viewer)).statusCode).toBe(200);
    } else {
      await pool.query('UPDATE sessions SET expires_at=clock_timestamp() WHERE user_id=$1', [
        viewer.user.id,
      ]);
    }
    expect((await get('/auth/me', viewer)).statusCode).toBe(401);
  } finally {
    try {
      await locker.query('ROLLBACK');
    } finally {
      locker.release();
    }
    await read;
  }
  const result = await read;
  if (route === 'profile') expect(result.statusCode).toBe(404);
  else {
    expect(result.statusCode).toBe(200);
    expect(result.json()).toEqual({ authors: [] });
  }
});

it('commits exactly one of two concurrent edits and preserves the winner’s bio on legacy rename', async () => {
  const editor = await member('profile_concurrent');
  const otherSession = await login(editor.user.username);
  const path = memberPath(editor.user.id);
  const results = await Promise.all([
    write('PATCH', '/account/profile', { ...initial, bio: 'First client' }, editor),
    write('PATCH', '/account/profile', { ...initial, bio: 'Second client' }, otherSession),
  ]);
  expect(results.map((response) => response.statusCode).sort()).toEqual([200, 409]);
  const winner = results.find((response) => response.statusCode === 200)!.json().profile;
  expect(winner.revision).toBe(1);
  expect(winner.bio).toBe(results[0]!.statusCode === 200 ? 'First client' : 'Second client');
  expect((await get(path, owner)).json()).toEqual({ profile: winner });

  const displayName = 'Legacy renamed';
  expect((await write('PATCH', '/account', { displayName }, otherSession)).statusCode).toBe(200);
  const legacyEdit = { ...winner, displayName, revision: 2 };
  expect((await get(path, owner)).json()).toEqual({ profile: legacyEdit });
  expect(
    (await write('PATCH', '/account/profile', { ...initial, revision: 1 }, editor)).statusCode,
  ).toBe(409);
  const retry = await write(
    'PATCH',
    '/account/profile',
    { displayName, bio: 'Reviewed again', revision: legacyEdit.revision },
    editor,
  );
  expect(retry.statusCode).toBe(200);
  expect(retry.json()).toEqual({
    profile: { ...legacyEdit, bio: 'Reviewed again', revision: 3 },
  });
});

it('rejects a legacy rename queued before its session logs out', async () => {
  const editor = await member('profile_revoked_rename');
  const path = memberPath(editor.user.id);
  const original = (await get(path, owner)).json();
  const locker = await database.database.pool.connect();
  let rename: ReturnType<typeof write> | undefined;
  try {
    await locker.query('BEGIN');
    const { rows: locks } = await locker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    await locker.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [editor.user.id]);
    rename = write('PATCH', '/account', { displayName: 'Queued rename' }, editor);
    await waitForBlockedRequest(locks[0]!.pid);
    expect((await write('POST', '/auth/logout', undefined, editor)).statusCode).toBe(200);
    expect((await get('/auth/me', editor)).statusCode).toBe(401);
  } finally {
    try {
      await locker.query('ROLLBACK');
    } finally {
      locker.release();
    }
    await rename;
  }
  expect((await rename).statusCode).toBe(401);
  expect((await get(path, owner)).json()).toEqual(original);
});

function socket(account: Login): Client {
  return connect(address, {
    transports: ['websocket'],
    autoConnect: false,
    reconnection: false,
    timeout: PRESENCE_TIMING.snapshotTimeoutMs,
    extraHeaders: { origin, cookie: account.cookie },
    auth: { csrfToken: account.csrfToken },
  });
}

function start(client: Client) {
  return new Promise<void>((resolve, reject) => {
    client.once('connect', resolve);
    client.once('connect_error', reject);
    client.connect();
  });
}

function nextRosterChange(client: Client, revision: number) {
  return new Promise<PresenceDelta>((resolve, reject) => {
    const timer = setTimeout(() => {
      client.off('presence:changed', changed);
      reject(new Error('Peer did not receive the bio-only roster invalidation.'));
    }, PRESENCE_TIMING.snapshotTimeoutMs);
    function changed(delta: PresenceDelta) {
      if (delta.revision <= revision) return;
      clearTimeout(timer);
      client.off('presence:changed', changed);
      resolve(delta);
    }
    client.on('presence:changed', changed);
  });
}

it('invalidates a connected peer’s roster after a bio-only update without broadcasting profile data', async () => {
  const editor = await member('profile_presence');
  const editorSocket = socket(editor);
  const viewerSocket = socket(owner);
  try {
    await Promise.all([start(editorSocket), start(viewerSocket)]);
    const snapshot: ChatAck<PresenceSnapshot> = await viewerSocket
      .timeout(PRESENCE_TIMING.snapshotTimeoutMs)
      .emitWithAck('presence:snapshot');
    if (!snapshot.ok) throw new Error(snapshot.error);
    expect(snapshot.data.onlineIds).toEqual([owner.user.id, editor.user.id].sort());

    const bio = 'Changed while both clients are online';
    const [delta, response] = await Promise.all([
      nextRosterChange(viewerSocket, snapshot.data.revision),
      write('PATCH', '/account/profile', { ...initial, bio }, editor),
    ]);
    expect(response.statusCode).toBe(200);
    expect(delta).toEqual({
      epoch: snapshot.data.epoch,
      revision: snapshot.data.revision + 1,
      rosterChanged: true,
      changes: [],
    });
    expect((await get(memberPath(editor.user.id), owner)).json()).toEqual({
      profile: { id: editor.user.id, username: editor.user.username, ...initial, bio, revision: 1 },
    });
  } finally {
    editorSocket.disconnect();
    viewerSocket.disconnect();
  }
});
