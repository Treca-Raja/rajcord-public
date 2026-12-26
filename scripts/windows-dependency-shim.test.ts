import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';

it.skipIf(process.platform !== 'win32')(
  'resolves a PATH shim relative to its own directory',
  () => {
    const crossEnv = createRequire(import.meta.resolve('cross-env'));
    const { sync: spawn } = crossEnv('cross-spawn') as { sync: typeof spawnSync };
    const fixture = mkdtempSync(path.join(tmpdir(), 'rajcord-shim-'));
    try {
      const bin = path.join(fixture, 'shim bin');
      const cwd = path.join(fixture, 'project');
      mkdirSync(bin);
      mkdirSync(cwd);
      writeFileSync(path.join(bin, 'rajcord-shim.cmd'), '@type "%~dp0fixture.txt"\r\n');
      writeFileSync(path.join(bin, 'fixture.txt'), 'shim resolved');
      const pathKey =
        Object.keys(process.env).find((name) => name.toLowerCase() === 'path') ?? 'PATH';
      const result = spawn('rajcord-shim', [], {
        cwd,
        encoding: 'utf8',
        env: { ...process.env, [pathKey]: [bin, process.env[pathKey]].join(path.delimiter) },
        timeout: 5_000,
      });
      if (result.error) throw result.error;
      expect(result.stderr).toBe('');
      expect(result.status).toBe(0);
      expect(result.stdout.toString().trim()).toBe('shim resolved');
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  },
);
