import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { initialize } from './init.mjs';
import { avatarFixturePng, avatarFixtureSide } from '../avatar-smoke-fixture.mjs';

const image = process.argv[2] ?? 'tricord-server:alpha';
const project = 'tricord-hosting-test-' + randomBytes(6).toString('hex');
const directory = mkdtempSync(path.join(tmpdir(), project + '-'));
const config = path.join(directory, 'runtime');
const ip = '8.8.8.8'; // Advertised fixture address only; clients resolve HTTPS explicitly to loopback.
const publicHost = 'rajcord-fixture.test';
const turnHost = 'turn.rajcord-fixture.test';
const run = (command, args, options = {}) =>
  execFileSync(command, args, {
    timeout: 240000,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    ...options,
  });
const environment = {
  ...process.env,
  TRICORD_ENVIRONMENT: 'staging',
  TRICORD_CONFIG_DIR: config,
  TRICORD_IMAGE: image,
};
const composeArgs = [
  'compose',
  '--project-name',
  project,
  '--file',
  'infrastructure/hosting/compose.yaml',
  '--file',
  path.join(directory, 'override.yaml'),
];
const compose = (args, options = {}) =>
  run('docker', [...composeArgs, ...args], { env: environment, ...options });
let started = false;
let phase = 'operator fixtures';
try {
  const root = path.resolve(import.meta.dirname, '../..');
  const operations = run('docker', [
    'run',
    '--rm',
    '--network',
    'none',
    '--user',
    '0',
    '--mount',
    `type=bind,source=${path.join(root, 'scripts/hosting')},target=/fixture/scripts/hosting,readonly`,
    '--mount',
    `type=bind,source=${path.join(root, 'infrastructure/hosting')},target=/fixture/infrastructure/hosting,readonly`,
    '--entrypoint',
    'bash',
    image,
    '-c',
    'bash /fixture/scripts/hosting/operations-test.sh && bash /fixture/scripts/hosting/ssh-test.sh',
  ]);
  process.stdout.write(operations);
  phase = 'fixture configuration and certificate';
  initialize('staging', ip, config, publicHost, turnHost);
  const certs = path.join(config, 'letsencrypt', 'live', 'tricord');
  mkdirSync(certs, { recursive: true });
  const openssl =
    process.platform === 'win32' && existsSync('C:/Program Files/Git/usr/bin/openssl.exe')
      ? 'C:/Program Files/Git/usr/bin/openssl.exe'
      : 'openssl';
  const certificate = path.join(certs, 'fullchain.pem');
  const writeCertificate = (key, options = []) =>
    run(openssl, [
      'req',
      '-x509',
      '-newkey',
      key,
      ...options,
      '-nodes',
      '-days',
      '2',
      '-subj',
      '/CN=Rajcord disposable hosting fixture',
      '-addext',
      `subjectAltName=DNS:${publicHost},DNS:${turnHost}`,
      '-keyout',
      path.join(certs, 'privkey.pem'),
      '-out',
      certificate,
    ]);
  writeCertificate('rsa:2048');
  writeFileSync(
    path.join(directory, 'override.yaml'),
    `services:
  postgres:
    volumes: !override
      - type: tmpfs
        target: /var/lib/postgresql/data
  livekit:
    ports: !reset []
    # Linux fixture files belong to the runner; production files belong to root.
    # Match that owner without granting DAC override or relaxing mode 600.
    user: '${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}'
  proxy:
    ports: !override ['127.0.0.1::443/tcp']
  certbot:
    networks: !reset []
    network_mode: none
volumes: !reset {}
`,
  );
  // Parse without printing expanded env_file secrets, and enforce no named fixture volumes.
  phase = 'Compose configuration';
  const parsed = JSON.parse(compose(['--profile', 'tools', 'config', '--format', 'json']));
  assert.equal(Object.keys(parsed.volumes ?? {}).length, 0);
  assert.equal(parsed.services.postgres.ports, undefined);
  assert.equal(parsed.services.app.ports, undefined);
  assert.equal(parsed.services.livekit.ports?.length ?? 0, 0);
  assert.equal(parsed.services.certbot.network_mode, 'none');
  const certbotTag = parsed.services.certbot.image.match(/:v(\d+\.\d+\.\d+)@sha256:/);
  assert.ok(certbotTag);
  started = true;
  phase = 'Certbot executable';
  const certbotVersion = compose([
    'run',
    '--interactive=false',
    '-T',
    '--rm',
    '--no-deps',
    'certbot',
    '--version',
  ]);
  assert.equal(certbotVersion.toString().trim(), `certbot ${certbotTag[1]}`);
  phase = 'database startup';
  compose(['up', '-d', '--wait', '--wait-timeout', '120', 'postgres']);
  phase = 'migrations';
  compose(['run', '--rm', '--no-deps', 'app', 'node', 'dist/migrate.js']);
  phase = 'application and proxy startup';
  compose(['up', '-d', '--wait', '--wait-timeout', '180', 'app', 'proxy']);
  phase = 'proxy syntax';
  compose(['exec', '-T', 'proxy', 'nginx', '-t']);
  const port = compose(['port', 'proxy', '443']).toString().trim().split(':').at(-1);
  assert.match(port, /^[0-9]+$/);
  const headersFile = path.join(directory, 'headers');
  const requestBytes = (route, extra = []) =>
    run('curl', [
      '--fail',
      '--silent',
      '--show-error',
      '--noproxy',
      '*',
      '--max-time',
      '20',
      '--cacert',
      certificate,
      '--resolve',
      `${publicHost}:${port}:127.0.0.1`,
      '--dump-header',
      headersFile,
      ...extra,
      `https://${publicHost}:${port}${route}`,
    ]);
  const request = (route, extra) => requestBytes(route, extra).toString();
  phase = 'trusted HTTPS readiness';
  assert.equal(JSON.parse(request('/ready')).database, 'connected');
  assert.match(request('/'), /<title>Rajcord/);
  assert.equal(
    JSON.parse(request('/health', ['--header', 'X-Forwarded-For: spoofed, 1.2.3.4'])).status,
    'ok',
  );
  const password = randomBytes(24).toString('hex');
  phase = 'registration and secure login cookies';
  const post = (route, body) =>
    request(route, [
      '--header',
      `Origin: https://${publicHost}`,
      '--header',
      'Content-Type: application/json',
      '--data-binary',
      JSON.stringify(body),
    ]);
  post('/api/auth/register', {
    username: 'hosting_fixture',
    displayName: 'Disposable fixture',
    password,
  });
  post('/api/auth/login', { username: 'hosting_fixture', password, remember: false });
  const headers = readFileSync(headersFile, 'utf8');
  assert.match(headers, /set-cookie:.*; Secure/i);
  assert.match(headers, /set-cookie:.*; HttpOnly/i);
  assert.match(headers, /set-cookie:.*SameSite=Strict/i);
  phase = 'avatar upload through the HTTPS proxy';
  compose(['exec', '-T', 'app', 'node', '--input-type=module'], {
    input: `
      import {createDatabase} from './dist/db/client.js';
      import {AuthService} from './dist/auth/service.js';
      const db = createDatabase(process.env.DATABASE_URL);
      try { await new AuthService(db.pool).bootstrap('avatar_fixture', 'Avatar Fixture', ${JSON.stringify(password)}); }
      finally { await db.pool.end(); }
    `,
  });
  const owner = JSON.parse(
    post('/api/auth/login', {
      username: 'avatar_fixture',
      password,
      remember: false,
    }),
  );
  const cookie = /^set-cookie:\s*(tricord_session=[^;\r\n]+)/im.exec(
    readFileSync(headersFile, 'utf8'),
  )?.[1];
  assert.ok(cookie);
  const avatarFile = path.join(directory, 'avatar.png');
  const avatarBytes = avatarFixturePng();
  assert.ok(avatarBytes.length > 16 * 1024);
  writeFileSync(avatarFile, avatarBytes);
  const authenticated = [
    '--header',
    `Origin: https://${publicHost}`,
    '--header',
    `Cookie: ${cookie}`,
    '--header',
    `X-CSRF-Token: ${owner.csrfToken}`,
  ];
  const uploadPath = '/api/account/profile/avatar';
  const avatarPath = `/api/members/${owner.user.id}/avatar`;
  const saved = JSON.parse(
    request(uploadPath, [
      ...authenticated,
      '--form-string',
      'profile=' +
        JSON.stringify({
          displayName: owner.user.displayName,
          bio: '',
          revision: 0,
          action: 'replace',
          crop: { x: 0, y: 0, size: avatarFixtureSide },
        }),
      '--form',
      `image=@${avatarFile};type=image/png`,
    ]),
  );
  assert.equal(saved.avatarVersion, 1);
  const accepted = requestBytes(avatarPath + '?v=1', authenticated);
  assert.equal(accepted.toString('ascii', 0, 4), 'RIFF');
  assert.equal(accepted.toString('ascii', 8, 12), 'WEBP');
  const status = (route, extra = []) =>
    request(route, [
      '--no-fail',
      '--output',
      path.join(directory, 'discard-response'),
      '--write-out',
      '%{http_code}',
      ...extra,
    ]);
  assert.equal(status(avatarPath), '401');
  assert.equal(
    status('/api/account/profile', [
      ...authenticated,
      '--request',
      'PATCH',
      '--header',
      'Content-Type: application/json',
      '--data-binary',
      JSON.stringify({ bio: 'x'.repeat(16 * 1024) }),
    ]),
    '413',
  );
  const removed = JSON.parse(
    request(uploadPath, [
      ...authenticated,
      '--form-string',
      'profile=' +
        JSON.stringify({
          displayName: saved.profile.displayName,
          bio: '',
          revision: saved.profile.revision,
          action: 'remove',
        }),
    ]),
  );
  assert.equal(removed.avatarVersion, null);
  assert.equal(status(avatarPath + '?v=1', authenticated), '404');
  const checkTurnTls = () =>
    compose(['exec', '-T', 'app', 'node', '--input-type=module'], {
      input: `
      import {connect} from 'node:tls';
      import {setTimeout as delay} from 'node:timers/promises';
      const options = {
        host: 'livekit',
        port: 5349,
        servername: '${turnHost}',
        ca: ${JSON.stringify(readFileSync(certificate, 'utf8'))},
      };
      for (let attempt = 1; ; attempt++) {
        try {
          await new Promise((resolve, reject) => {
            const socket = connect(options, () => { socket.end(); resolve(); });
            socket.setTimeout(5000, () => socket.destroy(new Error('TURN TLS timeout')));
            socket.on('error', reject);
          });
          break;
        } catch (error) {
          if (attempt === 10 || error.code !== 'ECONNREFUSED') throw error;
          await delay(1000);
        }
      }
    `,
    });
  phase = 'RSA TURN TLS';
  checkTurnTls();
  phase = 'private voice control';
  compose(['exec', '-T', 'app', 'node', '--input-type=module'], {
    input: `
    import assert from 'node:assert/strict';
    import {RoomServiceClient} from 'livekit-server-sdk';
    const client = new RoomServiceClient(process.env.LIVEKIT_URL, process.env.LIVEKIT_API_KEY, process.env.LIVEKIT_API_SECRET);
    const room = await client.createRoom({name: 'disposable-hosting-fixture', emptyTimeout: 10});
    assert.equal(room.name, 'disposable-hosting-fixture');
    await client.deleteRoom(room.name);
  `,
  });
  phase = 'P-384 certificate replacement';
  writeCertificate('ec', ['-pkeyopt', 'ec_paramgen_curve:secp384r1']);
  compose(['exec', '-T', 'proxy', 'nginx', '-t']);
  compose(['exec', '-T', 'proxy', 'nginx', '-s', 'reload']);
  compose(['restart', 'livekit']);
  phase = 'P-384 HTTPS readiness';
  assert.equal(
    JSON.parse(request('/ready', ['--retry', '4', '--retry-all-errors', '--retry-max-time', '10']))
      .database,
    'connected',
  );
  phase = 'P-384 TURN TLS';
  checkTurnTls();
  console.log(
    'PASS: isolated hosted Compose, Certbot executable, tmpfs database, migrations, RSA and P-384 domain HTTPS and TURN TLS identities, forwarding-header replacement, Secure login cookies, scoped avatar uploads and private LiveKit control.',
  );
} catch (error) {
  console.error(`Hosted-stack verification failed during ${phase}.`);
  if (Number.isInteger(error.status)) console.error(`Command exit status: ${error.status}.`);
  if (started) {
    try {
      const states = compose(['ps', '--all', '--format', 'json']).toString().trim();
      const services = states.startsWith('[')
        ? JSON.parse(states)
        : states
            .split('\n')
            .filter(Boolean)
            .map((line) => JSON.parse(line));
      for (const service of services)
        console.error(
          `Fixture service ${service.Service}: state=${service.State}, health=${service.Health || 'none'}, exit=${service.ExitCode}.`,
        );
    } catch {
      console.error('Fixture service state could not be read.');
    }
  }
  console.error(
    error instanceof assert.AssertionError
      ? 'A hosted fixture assertion failed; response headers and cookies were not printed.'
      : 'Hosted-stack verification failed. Raw container configuration and credentials were not printed.',
  );
  process.exitCode = 1;
} finally {
  if (started) {
    try {
      compose(['down', '--remove-orphans']);
    } catch {
      process.exitCode = 1;
      console.error('Disposable hosted-stack cleanup failed.');
    }
  }
  if (
    path.dirname(directory) === path.resolve(tmpdir()) &&
    path.basename(directory).startsWith(project + '-')
  )
    rmSync(directory, { recursive: true, force: true });
}
