import { Busboy } from '@fastify/busboy';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { IncomingMessage } from 'node:http';
import type { Readable } from 'node:stream';
import { MIMEType } from 'node:util';
import { PROFILE_AVATAR_MAX_AXIS, PROFILE_AVATAR_MAX_FILE_BYTES } from '@tricord/shared';
import { encodeAvatar } from './avatar-image.js';
import { approved, type AuthService, type Identity } from './service.js';
import { HttpError, input, profileEdit } from './validation.js';

const MAX_PROFILE_BYTES = 4096;
const MAX_BODY_BYTES = PROFILE_AVATAR_MAX_FILE_BYTES + 16384;
const MAX_UPLOADS = 2;
const invalidMultipart = () => new HttpError(400, 'Invalid avatar upload.');
const oversized = () => new HttpError(413, 'Avatar uploads must be 5 MiB or smaller.');

async function readBody(payload: Readable, contentLength: string | undefined) {
  const declared = contentLength === undefined ? undefined : Number(contentLength);
  if (declared !== undefined && declared > MAX_BODY_BYTES) throw oversized();
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of payload.iterator({ destroyOnReturn: false })) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += bytes.length;
      if (size > MAX_BODY_BYTES) {
        payload.resume();
        throw oversized();
      }
      chunks.push(bytes);
    }
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw invalidMultipart();
  }
  if (declared !== undefined && size !== declared) throw invalidMultipart();
  return Buffer.concat(chunks, size);
}

function multipartType(header: string | undefined) {
  if (!header) throw invalidMultipart();
  try {
    const mime = new MIMEType(header);
    const boundary = mime.params.get('boundary');
    if (
      mime.essence !== 'multipart/form-data' ||
      !boundary ||
      !/^[a-zA-Z0-9'()+_,./:=? -]{1,70}$/.test(boundary) ||
      boundary.endsWith(' ')
    )
      throw invalidMultipart();
    return { contentType: mime.toString(), boundary };
  } catch {
    throw invalidMultipart();
  }
}

function countMultipartParts(body: Buffer, boundary: string) {
  const opening = Buffer.from(`--${boundary}\r\n`);
  const delimiter = Buffer.from(`\r\n--${boundary}`);
  if (!body.subarray(0, opening.length).equals(opening)) throw invalidMultipart();

  // Busboy drops parts without Content-Disposition and permits epilogues. Check the
  // envelope so a valid edit plus a malformed or ignored part cannot reach storage.
  let offset = opening.length;
  for (let count = 1; count <= 2; count++) {
    const next = body.indexOf(delimiter, offset);
    if (next === -1) break;
    const end = next + delimiter.length;
    const suffix = body.toString('ascii', end, end + 2);
    if (suffix === '--') {
      const tail = body.subarray(end + 2);
      if (tail.length === 0 || (tail.length === 2 && tail[0] === 13 && tail[1] === 10))
        return count;
      break;
    }
    if (suffix !== '\r\n') break;
    offset = end + 2;
  }
  throw invalidMultipart();
}

function formParts(body: Buffer, contentType: string, partCount: number) {
  return new Promise<{ profile: Buffer; image?: { source: Buffer; mime: string } }>(
    (resolve, reject) => {
      const parser = new Busboy({
        headers: { 'content-type': contentType },
        // Read the profile field as bytes so an invalid UTF-8 sequence cannot become stored text.
        isPartAFile: () => true,
        limits: {
          files: 2,
          parts: 2,
          fileSize: PROFILE_AVATAR_MAX_FILE_BYTES,
          headerPairs: 6,
          headerSize: 2048,
        },
      });
      let profile: Buffer | undefined;
      let image: { source: Buffer; mime: string } | undefined;
      const seen = new Set<string>();
      parser.on('error', () => reject(invalidMultipart()));
      parser.on('partsLimit', () => reject(invalidMultipart()));
      parser.on('filesLimit', () => reject(invalidMultipart()));
      parser.on('file', (name, stream, filename, encoding, mime) => {
        stream.on('error', () => reject(invalidMultipart()));
        if (
          seen.has(name) ||
          !['7bit', '8bit', 'binary'].includes(encoding) ||
          (name === 'profile'
            ? filename !== undefined || !['text/plain', 'application/json'].includes(mime)
            : name !== 'image' || !filename)
        ) {
          stream.resume();
          reject(invalidMultipart());
          return;
        }
        seen.add(name);
        const chunks: Buffer[] = [];
        let size = 0;
        const max = name === 'profile' ? MAX_PROFILE_BYTES : PROFILE_AVATAR_MAX_FILE_BYTES;
        stream.on('limit', () => reject(oversized()));
        stream.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > max) reject(oversized());
          else chunks.push(chunk);
        });
        stream.on('end', () => {
          if (size > max || stream.truncated) return;
          const bytes = Buffer.concat(chunks, size);
          if (name === 'profile') profile = bytes;
          else image = { source: bytes, mime };
        });
      });
      parser.on('finish', () => {
        if (!profile || seen.size !== partCount) reject(invalidMultipart());
        else resolve({ profile, image });
      });
      parser.end(body);
    },
  );
}

function parseProfile(value: Buffer) {
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(value));
  } catch {
    throw invalidMultipart();
  }
  const body = input(json, ['displayName', 'bio', 'revision', 'action', 'crop']);
  const edit = profileEdit(body);
  if (body.action === 'remove' && !Object.hasOwn(body, 'crop')) return { edit, crop: null };
  if (body.action !== 'replace') throw invalidMultipart();
  const { x, y, size } = input(body.crop, ['x', 'y', 'size']);
  if (
    typeof x !== 'number' ||
    !Number.isInteger(x) ||
    x < 0 ||
    x >= PROFILE_AVATAR_MAX_AXIS ||
    typeof y !== 'number' ||
    !Number.isInteger(y) ||
    y < 0 ||
    y >= PROFILE_AVATAR_MAX_AXIS ||
    typeof size !== 'number' ||
    !Number.isInteger(size) ||
    size < 1 ||
    size > PROFILE_AVATAR_MAX_AXIS
  )
    throw new HttpError(400, 'Invalid avatar crop.');
  return { edit, crop: { x, y, size } };
}

type AvatarUpload = {
  auth: Identity;
  edit: ReturnType<typeof profileEdit>;
  image: Buffer | null;
};

export function registerAvatarUpload(
  app: FastifyInstance,
  service: AuthService,
  current: (req: FastifyRequest) => Promise<Identity>,
  notify: (id: string) => void,
  config: { rateLimit: { max: number; timeWindow: number } | false },
) {
  const authorized = new WeakMap<FastifyRequest, Identity>();
  let processing = 0;
  app.removeAllContentTypeParsers();
  app.addContentTypeParser(
    /^multipart\/form-data\b/i,
    async (req: FastifyRequest, payload: IncomingMessage) => {
      const auth = authorized.get(req);
      if (!auth) throw new HttpError(401, 'Sign in required.');
      const { contentType, boundary } = multipartType(req.headers['content-type']);
      if (processing >= MAX_UPLOADS)
        throw new HttpError(429, 'Avatar uploads are busy. Try again.');
      processing++;
      try {
        const body = await readBody(payload, req.headers['content-length']);
        const parts = await formParts(body, contentType, countMultipartParts(body, boundary));
        const { edit, crop } = parseProfile(parts.profile);
        if (crop && parts.image) {
          const image = await encodeAvatar(parts.image.source, parts.image.mime, crop);
          return { auth, edit, image } satisfies AvatarUpload;
        }
        if (crop || parts.image) throw invalidMultipart();
        return { auth, edit, image: null } satisfies AvatarUpload;
      } finally {
        processing--;
      }
    },
  );
  app.post<{ Body: AvatarUpload }>(
    '/api/account/profile/avatar',
    {
      config,
      onRequest: async (req) => {
        authorized.set(req, approved(await current(req)));
      },
    },
    async (req, reply: FastifyReply) => {
      const { auth, edit, image } = req.body ?? {};
      if (!auth || !edit || image === undefined) throw invalidMultipart();
      const result = await service.saveAvatarProfile(auth, edit, image, () => {
        if (req.raw.aborted || reply.raw.destroyed) throw invalidMultipart();
      });
      notify(auth.user.id);
      return result;
    },
  );
}
