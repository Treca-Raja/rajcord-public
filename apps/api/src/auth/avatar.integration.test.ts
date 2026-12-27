import { randomUUID } from 'node:crypto';
import { request } from 'node:http';
import type { Socket } from 'node:net';
import sharp from 'sharp';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { AuthState, ChatMessage, Conversation } from '@tricord/shared';
import { createApp } from '../app.js';
import { testDatabase } from '../db/test-database.js';
import { AuthService } from './service.js';

const origin = 'http://127.0.0.1:5173';
const password = 'Avatar-fixture-' + randomUUID();
const avatarPath = '/account/profile/avatar';
const memberAvatar = (id: string) => '/members/' + id + '/avatar';
const memberProfile = (id: string) => '/members/' + id + '/profile';
const initial = { displayName: 'Avatar member', bio: '', revision: 0 };
const crop = { x: 80, y: 8, size: 48 };
const replacement = { ...initial, action: 'replace', crop };
const removal = { ...initial, action: 'remove' };
type Login = AuthState & { cookie: string };
type Image = { content: Buffer; mime: string };
type Part = { name: string; image: Image } | { name: string; text: string };
type AvatarResult = {
  profile: typeof initial & { id: string; username: string };
  avatarVersion: number | null;
};
let database: Awaited<ReturnType<typeof testDatabase>>;
let server: ReturnType<typeof createApp>;
let service: AuthService;
let owner: Login;
let png: Image;
let address: string;
const transfers = new Map<string, { socket?: Socket; status?: number }>();

function get(path: string, account?: Login) {
  return server.app.inject({
    url: '/api' + path,
    headers: account ? { cookie: account.cookie } : {},
  });
}

function write(
  method: 'POST' | 'PATCH' | 'DELETE',
  path: string,
  payload: Record<string, unknown> | Buffer | undefined,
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

function multipartBody(parts: Part[]) {
  const boundary = 'fixture-' + randomUUID();
  const payload = Buffer.concat([
    ...parts.flatMap((part) => {
      const start = `--${boundary}\r\nContent-Disposition: form-data; name="${part.name}"`;
      return 'image' in part
        ? [
            Buffer.from(
              `${start}; filename="fixture-upload"\r\nContent-Type: ${part.image.mime}\r\n\r\n`,
            ),
            part.image.content,
            Buffer.from('\r\n'),
          ]
        : [Buffer.from(`${start}\r\n\r\n${part.text}\r\n`)];
    }),
    Buffer.from(`--${boundary}--\r\n`),
  ]);
  return { payload, boundary, contentType: 'multipart/form-data; boundary=' + boundary };
}

function multipart(parts: Part[], account?: Login, headerOverrides: Record<string, string> = {}) {
  const { payload, contentType } = multipartBody(parts);
  return write('POST', avatarPath, payload, account, {
    'content-type': contentType,
    ...headerOverrides,
  });
}

function upload(
  profile: Record<string, unknown>,
  account?: Login,
  image?: Image,
  headerOverrides?: Record<string, string>,
) {
  const parts: Part[] = [{ name: 'profile', text: JSON.stringify(profile) }];
  if (image) parts.push({ name: 'image', image });
  return multipart(parts, account, headerOverrides);
}

function avatarTransfer(profile: Record<string, unknown>, account: Login, image: Image) {
  const { payload, contentType } = multipartBody([
    { name: 'profile', text: JSON.stringify(profile) },
    { name: 'image', image },
  ]);
  const id = randomUUID();
  const observation: { socket?: Socket; status?: number } = {};
  transfers.set(id, observation);
  const client = request(address + '/api' + avatarPath, {
    method: 'POST',
    headers: {
      origin,
      cookie: account.cookie,
      'x-csrf-token': account.csrfToken,
      'x-observe-fixture-socket': id,
      'content-type': contentType,
      'content-length': payload.length,
    },
  });
  client.on('error', () => {});
  client.on('response', (response) => response.resume());
  return {
    client,
    observation,
    payload,
    async abort() {
      const socket = observation.socket;
      client.destroy();
      transfers.delete(id);
      // A partial HTTP body can raise a parser error before the server closes the socket.
      if (socket) await expect.poll(() => socket.closed, { timeout: 4000 }).toBe(true);
    },
  };
}

async function login(username: string) {
  const response = await write('POST', '/auth/login', { username, password, remember: false });
  expect(response.statusCode).toBe(200);
  return {
    ...response.json<AuthState>(),
    cookie: response.headers['set-cookie']!.toString().split(';')[0]!,
  };
}

async function changeStatus(id: string, action: 'approve' | 'suspend' | 'remove') {
  expect((await write('POST', '/admin/accounts/' + id, { action }, owner)).statusCode).toBe(200);
}

async function member(username: string, approve = true) {
  const user = await service.register({ username, displayName: initial.displayName, password });
  if (approve) await changeStatus(user.id, 'approve');
  return login(user.username);
}

function picture() {
  const width = 128;
  const height = 96;
  const data = Buffer.alloc(width * height * 3);
  // The noisy region pushes the PNG past the normal JSON limit. The orange region
  // identifies the requested crop and distinguishes its EXIF-rotated coordinate space.
  let seed = 7919;
  for (let pixel = 0; pixel < width * height; pixel++) {
    if (pixel % width >= 80) {
      data.set([241, 112, 33], pixel * 3);
    } else {
      for (let channel = 0; channel < 3; channel++) {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
        data[pixel * 3 + channel] = seed >>> 24;
      }
    }
  }
  return sharp(data, { raw: { width, height, channels: 3 } });
}

async function normalized(response: Awaited<ReturnType<typeof get>>) {
  expect(response.statusCode).toBe(200);
  expect(response.headers['cache-control']).toEqual(expect.stringContaining('private'));
  expect(response.headers['cache-control']).toEqual(expect.stringContaining('no-store'));
  expect(response.headers['x-content-type-options']).toBe('nosniff');
  expect(response.headers['content-type']).toBe('image/webp');
  expect(response.rawPayload.length).toBeGreaterThan(0);
  expect(response.rawPayload.length).toBeLessThanOrEqual(128 * 1024);
  const metadata = await sharp(response.rawPayload).metadata();
  expect(metadata).toMatchObject({ format: 'webp', width: 256, height: 256 });
  expect(metadata.exif).toBeUndefined();
  expect(metadata.icc).toBeUndefined();
  expect(metadata.xmp).toBeUndefined();
  return response.rawPayload;
}

beforeAll(async () => {
  database = await testDatabase();
  service = new AuthService(database.database.pool);
  const user = await service.bootstrap('avatar_owner', 'Avatar owner', password);
  server = createApp({ databaseUrl: database.url, allowedOrigins: [origin], rateLimits: false });
  server.app.addHook('preParsing', async (req, _reply, payload) => {
    const result = transfers.get(String(req.headers['x-observe-fixture-socket']));
    // Wait until Fastify has entered the route's content parser after this hook.
    if (result)
      setImmediate(() => {
        result.socket = req.raw.socket;
      });
    return payload;
  });
  server.app.addHook('onSend', async (req, reply, payload) => {
    const result = transfers.get(String(req.headers['x-observe-fixture-socket']));
    if (result) result.status = reply.statusCode;
    return payload;
  });
  address = await server.app.listen({ host: '127.0.0.1', port: 0 });
  owner = await login(user.username);
  png = { content: await picture().png().toBuffer(), mime: 'image/png' };
});

afterAll(async () => {
  try {
    await server?.app.close();
  } finally {
    await database?.cleanup();
  }
});

it('normalizes actual PNG, EXIF-oriented JPEG and WebP, saving avatar and profile in one revision', async () => {
  const editor = await member('avatar_formats');
  const target = memberAvatar(editor.user.id);
  expect(png.content.length).toBeGreaterThan(16 * 1024);
  const images = [
    { ...png, crop },
    {
      mime: 'image/jpeg',
      content: await picture().withMetadata({ orientation: 6 }).jpeg().toBuffer(),
      crop: { x: 8, y: 80, size: 48 },
    },
    { mime: 'image/webp', content: await picture().webp().toBuffer(), crop },
  ];
  let previous: number | null = null;
  for (const [revision, image] of images.entries()) {
    const displayName = 'Uploaded ' + image.mime;
    const bio = 'Saved together with ' + image.mime;
    const saved = await upload(
      { ...replacement, displayName, bio, revision, crop: image.crop },
      editor,
      image,
    );
    expect(saved.statusCode, saved.body).toBe(200);
    const { avatarVersion, profile } = saved.json<AvatarResult>();
    expect(Number.isSafeInteger(avatarVersion)).toBe(true);
    expect(avatarVersion).not.toBe(previous);
    expect(saved.json()).toEqual({
      profile: {
        id: editor.user.id,
        username: editor.user.username,
        displayName,
        bio,
        revision: revision + 1,
      },
      avatarVersion,
    });
    expect((await get(memberProfile(editor.user.id), owner)).json()).toEqual({ profile });

    const imageBytes = await normalized(await get(target + '?v=' + avatarVersion, owner));
    const pixels = await sharp(imageBytes)
      .extract({ left: 128, top: 128, width: 1, height: 1 })
      .raw()
      .toBuffer();
    expect(pixels[0]).toBeGreaterThan(210);
    expect(pixels[1]).toBeGreaterThan(85);
    expect(pixels[1]).toBeLessThan(145);
    expect(pixels[2]).toBeLessThan(65);
    expect((await get(target, owner)).rawPayload).toEqual(imageBytes);
    if (previous !== null)
      expect((await get(target + '?v=' + previous, owner)).statusCode).toBe(404);
    previous = avatarVersion;
  }
});

it('requires an approved session, trusted origin and CSRF and masks inactive and unknown members', async () => {
  const editor = await member('avatar_permissions');
  const pending = await member('avatar_pending', false);
  const target = memberAvatar(editor.user.id);
  const submissions = [
    { response: upload(replacement, undefined, png), status: 401 },
    { response: upload(replacement, pending, png), status: 403 },
    { response: upload(replacement, editor, png, { 'x-csrf-token': '' }), status: 403 },
    { response: upload(replacement, editor, png, { 'x-csrf-token': 'invalid' }), status: 403 },
    { response: upload(replacement, editor, png, { origin: '' }), status: 403 },
    {
      response: upload(replacement, editor, png, { origin: 'https://other.example' }),
      status: 403,
    },
  ];
  for (const { response, status } of submissions) expect((await response).statusCode).toBe(status);
  expect((await get(memberProfile(editor.user.id), owner)).json().profile).toMatchObject(initial);
  expect((await get(target, owner)).statusCode).toBe(404);
  expect((await upload(replacement, editor, png)).statusCode).toBe(200);
  expect((await get(target)).statusCode).toBe(401);
  expect((await get(target, pending)).statusCode).toBe(403);
  const missing = await get(memberAvatar(randomUUID()), owner);
  expect(missing.statusCode).toBe(404);
  expect((await get(memberAvatar(pending.user.id), owner)).body).toBe(missing.body);
  await changeStatus(editor.user.id, 'suspend');
  expect((await get(target, editor)).statusCode).toBe(401);
  expect((await upload({ ...removal, revision: 1 }, editor)).statusCode).toBe(401);
  const inactive = await get(target, owner);
  expect(inactive.statusCode).toBe(404);
  expect(inactive.body).toBe(missing.body);
});

it('rejects malformed multipart, spoofed image bytes, animation and oversized images without changing the saved profile', async () => {
  const editor = await member('avatar_invalid');
  const saved = await upload({ ...replacement, bio: 'Keep this profile' }, editor, png);
  expect(saved.statusCode).toBe(200);
  const { profile, avatarVersion } = saved.json<AvatarResult>();
  const target = memberAvatar(editor.user.id) + '?v=' + avatarVersion;
  const original = await normalized(await get(target, owner));
  const change = {
    ...replacement,
    displayName: 'Must not commit',
    bio: 'Discard this',
    revision: 1,
  };
  const profilePart = { name: 'profile', text: JSON.stringify(change) };
  const filePart = { name: 'image', image: png };
  const { payload, boundary, contentType } = multipartBody([profilePart, filePart]);
  const formEnd = Buffer.from(`--${boundary}--\r\n`);
  const extraPart = Buffer.from(`--${boundary}\r\nContent-Type: text/plain\r\n\r\nunnamed\r\n`);
  const frameBytes = 128 * 96 * 3;
  const frames = Buffer.concat([Buffer.alloc(frameBytes, 64), Buffer.alloc(frameBytes, 192)]);
  const animated = await sharp(frames, {
    raw: { width: 128, height: 192, pageHeight: 96, channels: 3 },
  })
    .webp({ delay: [150, 200] })
    .toBuffer();
  expect((await sharp(animated, { animated: true }).metadata()).pages).toBe(2);
  const oversized = await sharp({
    create: { width: 12_000, height: 80, channels: 3, background: 'orange' },
  })
    .png()
    .toBuffer();
  const tooManyPixels = await sharp({
    create: { width: 4000, height: 4001, channels: 3, background: 'orange' },
  })
    .png()
    .toBuffer();
  const errors = [
    {
      label: 'malformed JSON',
      request: () => multipart([{ name: 'profile', text: '{' }, filePart], editor),
    },
    { label: 'missing profile', request: () => multipart([filePart], editor) },
    {
      label: 'duplicate profile',
      request: () => multipart([profilePart, profilePart, filePart], editor),
    },
    {
      label: 'duplicate image',
      request: () => multipart([profilePart, filePart, filePart], editor),
    },
    {
      label: 'unexpected field',
      request: () =>
        multipart([profilePart, filePart, { name: 'userId', text: owner.user.id }], editor),
    },
    {
      label: 'part without Content-Disposition',
      request: () =>
        write(
          'POST',
          avatarPath,
          Buffer.concat([payload.subarray(0, -formEnd.length), extraPart, formEnd]),
          editor,
          { 'content-type': contentType },
        ),
    },
    {
      label: 'garbage after closing boundary',
      request: () =>
        write('POST', avatarPath, Buffer.concat([payload, Buffer.from('unexpected')]), editor, {
          'content-type': contentType,
        }),
    },
    {
      label: 'foreign profile target',
      request: () => upload({ ...change, userId: owner.user.id }, editor, png),
    },
    { label: 'missing image', request: () => upload(change, editor) },
    { label: 'image on remove', request: () => upload({ ...removal, revision: 1 }, editor, png) },
    {
      label: 'fractional crop',
      request: () => upload({ ...change, crop: { ...crop, x: 0.5 } }, editor, png),
    },
    {
      label: 'out-of-bounds crop',
      request: () => upload({ ...change, crop: { ...crop, x: 81 } }, editor, png),
    },
    {
      label: 'spoofed PNG',
      request: () => upload(change, editor, { mime: 'image/png', content: Buffer.from('<svg/>') }),
    },
    {
      label: 'MIME mismatch with a valid PNG',
      request: () => upload(change, editor, { ...png, mime: 'image/jpeg' }),
    },
    {
      label: 'empty image',
      request: () => upload(change, editor, { ...png, content: Buffer.alloc(0) }),
    },
    {
      label: 'truncated PNG',
      request: () => upload(change, editor, { ...png, content: png.content.subarray(0, 40) }),
    },
    {
      label: 'animated WebP',
      request: () => upload(change, editor, { mime: 'image/webp', content: animated }),
    },
    {
      label: 'excessive width',
      request: () => upload(change, editor, { mime: 'image/png', content: oversized }),
    },
    {
      label: 'excessive pixel count with both dimensions inside the width limit',
      request: () => upload(change, editor, { mime: 'image/png', content: tooManyPixels }),
    },
  ];
  for (const { label, request } of errors) {
    const rejected = await request();
    expect(rejected.statusCode, `${label}: ${rejected.body}`).toBe(400);
  }
  const overLimit = await upload(change, editor, {
    ...png,
    content: Buffer.alloc(5 * 1024 * 1024 + 1),
  });
  expect(overLimit.statusCode).toBe(413);
  expect((await get(memberProfile(editor.user.id), owner)).json()).toEqual({ profile });
  expect((await get(target, owner)).rawPayload).toEqual(original);
});

it('serves message-author avatars only through a visible, nondeleted witness in a current membership', async () => {
  const viewer = await member('avatar_history_viewer');
  const author = await member('avatar_history_author');
  expect((await upload(replacement, author, png)).statusCode).toBe(200);
  expect((await upload(replacement, owner, png)).statusCode).toBe(200);
  const created = await write(
    'POST',
    '/conversations',
    { kind: 'group', name: 'Avatar history' },
    owner,
  );
  expect(created.statusCode).toBe(201);
  const { conversation } = created.json<{ conversation: Conversation }>();
  const path = '/conversations/' + conversation.id;
  const witnessed = (id: string) => `${path}/messages/${id}/author-avatar`;

  async function join(account: Login) {
    const invitation = await write(
      'POST',
      path + '/invitations',
      { userId: account.user.id },
      owner,
    );
    expect(invitation.statusCode).toBe(200);
    const { id } = invitation.json<{ id: string }>();
    expect((await write('POST', '/invitations/' + id, { accept: true }, account)).statusCode).toBe(
      200,
    );
  }

  async function send(account: Login, body: string) {
    const response = await write(
      'POST',
      path + '/messages',
      { body, clientId: randomUUID() },
      account,
    );
    expect(response.statusCode).toBe(200);
    return response.json<{ message: ChatMessage }>().message.id;
  }

  await join(author);
  const beforeJoining = await send(author, 'Before the viewer joined');
  await join(viewer);
  const visible = await send(author, 'Original membership period');
  const toDelete = await send(author, 'Deleted after it was visible');
  const viewerImage = await normalized(await get(witnessed(visible), viewer));
  expect(await normalized(await get(witnessed(toDelete), viewer))).toEqual(viewerImage);
  expect((await get(witnessed(visible))).statusCode).toBe(401);
  expect((await get(witnessed(visible) + '?v=1', viewer)).rawPayload).toEqual(viewerImage);
  expect((await get(witnessed(visible) + '?v=2', viewer)).statusCode).toBe(404);
  expect((await write('POST', path + '/membership', { action: 'leave' }, viewer)).statusCode).toBe(
    200,
  );
  expect((await get(witnessed(visible), viewer)).statusCode).toBe(404);
  const gap = await send(owner, 'Between membership periods');
  await join(viewer);
  expect(
    (await write('DELETE', path + '/messages/' + toDelete, undefined, author)).statusCode,
  ).toBe(200);
  await changeStatus(author.user.id, 'suspend');
  expect((await get(memberAvatar(author.user.id), viewer)).statusCode).toBe(404);
  expect(await normalized(await get(witnessed(visible), viewer))).toEqual(viewerImage);

  const unrelated = await write(
    'POST',
    '/conversations',
    { kind: 'group', name: 'Other group' },
    viewer,
  );
  expect(unrelated.statusCode).toBe(201);
  const { conversation: otherGroup } = unrelated.json<{ conversation: Conversation }>();
  const missing = await get(witnessed(randomUUID()), viewer);
  expect(missing.statusCode).toBe(404);
  for (const hidden of [
    witnessed(beforeJoining),
    witnessed(gap),
    witnessed(toDelete),
    `/conversations/${otherGroup.id}/messages/${gap}/author-avatar`,
  ]) {
    const response = await get(hidden, viewer);
    expect(response.statusCode).toBe(404);
    expect(response.body).toBe(missing.body);
  }
});

it('commits one competing replace or remove, rejects stale retries and preserves the avatar on text-only edits', async () => {
  const editor = await member('avatar_concurrent');
  const otherSession = await login(editor.user.username);
  const target = memberAvatar(editor.user.id);
  const first = await upload(replacement, editor, png);
  expect(first.statusCode).toBe(200);
  const priorVersion = first.json<AvatarResult>().avatarVersion;
  const [replace, remove] = await Promise.all([
    upload({ ...replacement, revision: 1, bio: 'Replacement wins' }, editor, png),
    upload({ ...removal, revision: 1, bio: 'Removal wins' }, otherSession),
  ]);
  expect([replace.statusCode, remove.statusCode].sort()).toEqual([200, 409]);
  const removed = remove.statusCode === 200;
  const winner = (removed ? remove : replace).json<AvatarResult>();
  expect(winner.profile).toMatchObject({
    bio: removed ? 'Removal wins' : 'Replacement wins',
    revision: 2,
  });
  expect((await get(memberProfile(editor.user.id), owner)).json()).toEqual({
    profile: winner.profile,
  });
  expect((await get(target + '?v=' + priorVersion, owner)).statusCode).toBe(404);
  if (removed) {
    expect(winner.avatarVersion).toBeNull();
    expect((await get(target, owner)).statusCode).toBe(404);
    expect((await upload({ ...replacement, revision: 1 }, editor, png)).statusCode).toBe(409);
  } else {
    expect(winner.avatarVersion).not.toBe(priorVersion);
    expect((await upload({ ...removal, revision: 1 }, otherSession)).statusCode).toBe(409);
    await normalized(await get(target + '?v=' + winner.avatarVersion, owner));
  }

  const retry = await upload(
    { ...replacement, revision: 2, bio: 'Retry at the current revision' },
    editor,
    png,
  );
  expect(retry.statusCode).toBe(200);
  const retriedVersion = retry.json<AvatarResult>().avatarVersion;
  const currentPath = target + '?v=' + retriedVersion;
  const pixels = await normalized(await get(currentPath, owner));
  const text = await write(
    'PATCH',
    '/account/profile',
    { ...initial, displayName: 'Text only', revision: 3 },
    editor,
  );
  expect(text.statusCode).toBe(200);
  expect((await get(currentPath, owner)).rawPayload).toEqual(pixels);

  const cleared = await upload(
    { ...removal, displayName: 'Initials restored', revision: 4 },
    editor,
  );
  expect(cleared.statusCode).toBe(200);
  expect(cleared.json()).toEqual({
    profile: {
      id: editor.user.id,
      username: editor.user.username,
      displayName: 'Initials restored',
      bio: '',
      revision: 5,
    },
    avatarVersion: null,
  });
  expect((await get(target, owner)).statusCode).toBe(404);
  expect((await get(currentPath, owner)).statusCode).toBe(404);
});

it('bounds simultaneous multipart transfers and releases admission after interrupted uploads', async () => {
  const editor = await member('avatar_admission');
  const active = [
    avatarTransfer(replacement, editor, png),
    avatarTransfer(replacement, editor, png),
  ];
  try {
    for (const { client, payload } of active) client.write(payload.subarray(0, 128));
    await expect
      .poll(() => active.every(({ observation }) => observation.socket), {
        timeout: 3000,
      })
      .toBe(true);

    const blocked = await upload(replacement, editor, png);
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json().error).toMatch(/uploads are busy/i);
    expect(active.map(({ observation }) => observation.status)).toEqual([undefined, undefined]);
    const ready = await fetch(address + '/ready');
    expect(ready.status).toBe(200);
    expect(await ready.json()).toEqual({ status: 'ok', database: 'connected' });
    expect((await get(memberProfile(editor.user.id), owner)).json().profile).toMatchObject(initial);
  } finally {
    await Promise.all(active.map((transfer) => transfer.abort()));
  }
  let retried: Awaited<ReturnType<typeof upload>> | undefined;
  await expect
    .poll(
      async () => {
        retried = await upload(replacement, editor, png);
        return retried.statusCode;
      },
      { timeout: 3000 },
    )
    .not.toBe(429);
  expect(retried?.statusCode).toBe(200);
  expect(retried?.json<AvatarResult>().profile.revision).toBe(1);
});

it.each(['logout', 'disconnect'])(
  'keeps prior bytes and revision when a queued avatar replacement is canceled by %s',
  async (cancellation) => {
    const editor = await member('avatar_' + cancellation);
    const saved = await upload(replacement, editor, png);
    expect(saved.statusCode).toBe(200);
    const { profile, avatarVersion } = saved.json<AvatarResult>();
    const target = memberAvatar(editor.user.id) + '?v=' + avatarVersion;
    const prior = await normalized(await get(target, owner));
    const locker = await database.database.pool.connect();
    let queued: ReturnType<typeof upload> | undefined;
    let transfer: ReturnType<typeof avatarTransfer> | undefined;
    try {
      await locker.query('BEGIN');
      const { rows: locks } = await locker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      await locker.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [editor.user.id]);
      const profileEdit = { ...replacement, displayName: 'Canceled update', revision: 1 };
      if (cancellation === 'logout') {
        queued = upload(profileEdit, editor, png);
      } else {
        transfer = avatarTransfer(profileEdit, editor, png);
        transfer.client.end(transfer.payload);
      }
      await expect
        .poll(
          async () => {
            const { rows } = await database.database.pool.query<{ blocked: boolean }>(
              `SELECT EXISTS(SELECT 1 FROM pg_stat_activity
          WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid))) AS blocked`,
              [locks[0]!.pid],
            );
            return rows[0]!.blocked;
          },
          { timeout: 3000 },
        )
        .toBe(true);
      if (transfer) {
        expect(transfer.observation.socket).toBeDefined();
        await transfer.abort();
      } else {
        expect((await write('POST', '/auth/logout', undefined, editor)).statusCode).toBe(200);
      }
    } finally {
      try {
        await transfer?.abort();
      } finally {
        try {
          await locker.query('ROLLBACK');
        } finally {
          locker.release();
        }
      }
      await queued;
    }
    if (queued) expect((await queued).statusCode).toBe(401);
    // Wait for the queued writer to finish even though the client did not receive a response.
    await lockerAfterWrite(editor.user.id);
    expect((await get(memberProfile(editor.user.id), owner)).json()).toEqual({ profile });
    expect((await get(target, owner)).rawPayload).toEqual(prior);
  },
);

async function lockerAfterWrite(userId: string) {
  await database.database.pool.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [userId]);
}
