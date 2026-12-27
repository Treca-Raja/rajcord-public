import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { profileFieldError } from '@tricord/shared';
import type { Server } from 'socket.io';
import { AuthService, identity, approved, equal, SESSION_COOKIE, publicUser } from './service.js';
import {
  HttpError,
  input,
  text,
  uuid,
  password,
  profileEdit,
  requestedAvatarVersion,
} from './validation.js';
import { hashPassword, checkPassword } from './password.js';
import { PasswordRecoveryService } from './password-recovery.js';
import { registerAvatarUpload } from './avatar-upload.js';

export function registerAuth(
  app: FastifyInstance,
  pool: Pool,
  io: Server,
  secure: boolean,
  limits: boolean,
) {
  const service = new AuthService(pool);
  const recovery = new PasswordRecoveryService(pool);
  const token = (req: FastifyRequest) => req.cookies[SESSION_COOKIE] ?? '';
  const current = async (req: FastifyRequest) => {
    const auth = await identity(pool, token(req));
    if (!auth) throw new HttpError(401, 'Sign in required.');
    if (
      !['GET', 'HEAD'].includes(req.method) &&
      !equal(req.headers['x-csrf-token'], auth.csrfToken)
    )
      throw new HttpError(403, 'Invalid CSRF token.');
    return auth;
  };
  const cookieOptions = { httpOnly: true, secure, sameSite: 'strict' as const, path: '/' };
  const notify = (id: string) => io.to('user:' + id).emit('account:changed');
  const disconnect = (id: string) => {
    notify(id);
    io.in('user:' + id).disconnectSockets(true);
  };
  const authLimit = (max: number) => ({
    rateLimit: limits ? { max, timeWindow: 60000 } : (false as const),
  });
  app.post('/api/auth/register', { config: authLimit(5) }, async (req, reply) => {
    const user = await service.register(input(req.body, ['username', 'displayName', 'password']));
    return reply.code(201).send({ user });
  });
  app.post('/api/auth/login', { config: authLimit(10) }, async (req, reply) => {
    const previous = await identity(pool, token(req));
    const { auth, token: raw } = await service.login(
      input(req.body, ['username', 'password', 'remember', 'deviceLabel']),
      token(req),
    );
    if (previous) io.in('session:' + previous.sessionId).disconnectSockets(true);
    reply.setCookie(SESSION_COOKIE, raw, {
      ...cookieOptions,
      ...(auth.remember ? { maxAge: 30 * 86400 } : {}),
    });
    return {
      user: auth.user,
      csrfToken: auth.csrfToken,
      expiresAt: auth.expiresAt.toISOString(),
      remember: auth.remember,
    };
  });
  app.post('/api/auth/password/reset', { config: authLimit(5) }, async (req, reply) => {
    const body = input(req.body, ['username', 'code', 'newPassword']);
    const id = await recovery.reset(body.username, body.code, body.newPassword);
    disconnect(id);
    reply.header('Cache-Control', 'no-store');
    return { ok: true };
  });
  app.post<{ Params: { id: string } }>(
    '/api/admin/password-recovery/:id',
    { config: authLimit(3) },
    async (req, reply) => {
      await current(req);
      const body = input(req.body, ['currentPassword']);
      const issued = await recovery.issue(token(req), uuid(req.params.id), body.currentPassword);
      reply.header('Cache-Control', 'no-store');
      return issued;
    },
  );
  // Ten clients can exhaust the shared API burst while loading chat. Session
  // verification must keep its own bounded budget so call authorization survives.
  app.get('/api/auth/me', { config: authLimit(120) }, async (req) => {
    const auth = await current(req);
    return {
      user: auth.user,
      csrfToken: auth.csrfToken,
      expiresAt: auth.expiresAt.toISOString(),
      remember: auth.remember,
    };
  });
  // Revocation responses must not delete the shared cookie: late headers could erase a later login.
  app.post('/api/auth/logout', async (req) => {
    const auth = await current(req);
    await pool.query('UPDATE sessions SET revoked_at=now() WHERE id=$1', [auth.sessionId]);
    io.in('session:' + auth.sessionId).disconnectSockets(true);
    return { ok: true };
  });
  app.get('/api/account/sessions', async (req) => {
    const auth = await current(req);
    const { rows } = await pool.query(
      'SELECT id,device_label,created_at,expires_at,remember FROM sessions WHERE user_id=$1 AND revoked_at IS NULL AND expires_at>now() ORDER BY created_at DESC',
      [auth.user.id],
    );
    return { sessions: rows.map((row) => ({ ...row, current: row.id === auth.sessionId })) };
  });
  app.delete<{ Params: { id: string } }>('/api/account/sessions/:id', async (req) => {
    const auth = await current(req),
      id = uuid(req.params.id);
    const changed = await pool.query(
      'UPDATE sessions SET revoked_at=now() WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL',
      [id, auth.user.id],
    );
    if (changed.rowCount) io.in('session:' + id).disconnectSockets(true);
    return { ok: true };
  });
  app.patch('/api/account', async (req) => {
    const auth = await current(req),
      body = input(req.body, ['displayName']);
    const displayName = text(body.displayName, 1, 80, 'display name');
    const error = profileFieldError(displayName, 'displayName');
    if (error) throw new HttpError(400, error);
    await service.saveProfile(auth, displayName);
    notify(auth.user.id);
    return { ok: true };
  });
  app.get<{ Params: { id: string } }>(
    '/api/members/:id/profile',
    { config: authLimit(40) },
    async (req) => {
      const auth = approved(await current(req));
      const { rows } = await pool.query(
        `SELECT u.id,u.username,u.display_name AS "displayName",u.bio,u.profile_revision AS revision
         FROM users u JOIN sessions s ON s.id=$2
         JOIN users viewer ON viewer.id=s.user_id
         WHERE u.id=$1 AND u.status='approved' AND viewer.status='approved'
           AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()`,
        [uuid(req.params.id), auth.sessionId],
      );
      if (!rows[0]) throw new HttpError(404, 'This profile is unavailable.');
      return { profile: rows[0] };
    },
  );
  app.patch('/api/account/profile', { config: authLimit(20) }, async (req) => {
    const auth = approved(await current(req));
    const { displayName, bio, revision } = profileEdit(
      input(req.body, ['displayName', 'bio', 'revision']),
    );
    const profile = await service.saveProfile(auth, displayName, { bio, revision });
    notify(auth.user.id);
    return { profile };
  });
  app.register(async (child) =>
    registerAvatarUpload(child, service, current, notify, authLimit(20)),
  );
  app.get<{ Params: { id: string }; Querystring: { v?: string } }>(
    '/api/members/:id/avatar',
    { config: authLimit(240) },
    async (req, reply) => {
      const auth = approved(await current(req));
      const version = requestedAvatarVersion(req.query.v);
      const { rows } = await pool.query<{ image: Buffer }>(
        `SELECT a.image FROM profile_avatars a JOIN users u ON u.id=a.user_id
         JOIN sessions s ON s.id=$2 JOIN users viewer ON viewer.id=s.user_id
         WHERE u.id=$1 AND u.status='approved' AND viewer.status='approved'
           AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()
           AND ($3::integer IS NULL OR a.version=$3)`,
        [uuid(req.params.id), auth.sessionId, version],
      );
      if (!rows[0]) throw new HttpError(404, 'This avatar is unavailable.');
      return reply
        .header('Cache-Control', 'private, no-store')
        .type('image/webp')
        .send(rows[0].image);
    },
  );
  app.post('/api/account/password', { config: authLimit(5) }, async (req) => {
    const auth = await current(req),
      body = input(req.body, ['currentPassword', 'newPassword']);
    const old = password(body.currentPassword),
      next = password(body.newPassword);
    const row = (
      await pool.query('SELECT password_hash FROM credentials WHERE user_id=$1', [auth.user.id])
    ).rows[0];
    if (!row || !(await checkPassword(row.password_hash, old)))
      throw new HttpError(400, 'Current password is incorrect.');
    const encoded = await hashPassword(next);
    await service.transaction(async (db) => {
      if (!(await identity(db, token(req)))) throw new HttpError(401, 'Sign in required.');
      const changed = await db.query(
        'UPDATE credentials SET password_hash=$1,changed_at=now() WHERE user_id=$2 AND password_hash=$3',
        [encoded, auth.user.id, row.password_hash],
      );
      if (!changed.rowCount) throw new HttpError(409, 'Password changed. Sign in again.');
      await db.query('DELETE FROM password_recovery_codes WHERE user_id=$1', [auth.user.id]);
      await db.query('UPDATE sessions SET revoked_at=now() WHERE user_id=$1', [auth.user.id]);
    });
    disconnect(auth.user.id);
    return { ok: true };
  });
  app.get('/api/members', { config: authLimit(120) }, async (req) => {
    approved(await current(req));
    const { rows } = await pool.query(
      `SELECT u.*,a.version avatar_version,EXISTS(SELECT 1 FROM platform WHERE owner_id=u.id) is_owner
       FROM users u LEFT JOIN profile_avatars a ON a.user_id=u.id WHERE u.status='approved' ORDER BY u.username`,
    );
    return {
      users: rows.map((row) => ({ ...publicUser(row), avatarVersion: row.avatar_version })),
    };
  });
  app.get('/api/admin/accounts', async (req) => {
    const auth = approved(await current(req));
    const { rows } = await pool.query(
      'SELECT u.*,EXISTS(SELECT 1 FROM platform WHERE owner_id=u.id) is_owner FROM users u WHERE status=ANY($1::approval_status[]) ORDER BY created_at',
      [
        auth.user.isOwner
          ? ['pending', 'approved', 'suspended', 'rejected', 'removed']
          : ['pending'],
      ],
    );
    return { users: rows.map(publicUser) };
  });
  app.get('/api/admin/history', async (req) => {
    approved(await current(req));
    const { rows } = await pool.query(
      'SELECT h.id,h.action,h.created_at,a.username actor,t.username target FROM approval_history h JOIN users a ON a.id=h.actor_id JOIN users t ON t.id=h.target_id ORDER BY h.created_at DESC LIMIT 100',
    );
    return { history: rows };
  });
  app.post<{ Params: { id: string } }>('/api/admin/accounts/:id', async (req) => {
    await current(req);
    const body = input(req.body, ['action']);
    if (!['approve', 'reject', 'suspend', 'remove', 'restore'].includes(String(body.action)))
      throw new HttpError(400, 'Invalid action.');
    const id = uuid(req.params.id),
      status = await service.changeStatus(token(req), id, String(body.action));
    if (['suspended', 'removed'].includes(status)) disconnect(id);
    else notify(id);
    return { ok: true, status };
  });
  app.post('/api/owner/transfer', async (req) => {
    await current(req);
    const body = input(req.body, ['userId']),
      id = uuid(body.userId),
      previous = await service.transfer(token(req), id);
    notify(previous);
    notify(id);
    return { ok: true };
  });
}
