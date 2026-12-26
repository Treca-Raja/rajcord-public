import assert from 'node:assert/strict';
import path from 'node:path';
import { app, BrowserWindow, type WebContents } from 'electron';
import { callSmokeBrowserFunction } from './browser-function-smoke.js';
import { chooseSmokeOption, selectSmokeSource } from './obs-app-smoke.js';
import { openScreenPicker } from './screen-picker.js';

const profile = process.argv
  .find((arg) => arg.startsWith('--picker-profile='))
  ?.slice('--picker-profile='.length);
const root = path.resolve(__dirname, '../../..');
if (
  !profile ||
  path.dirname(path.resolve(profile)) !== path.join(root, '.local') ||
  !path.basename(profile).startsWith('screen-picker-smoke-')
)
  throw new Error('Owned picker profile required.');
app.setPath('userData', profile);
app.on('window-all-closed', () => {});

async function hasUserActivation(this: Document) {
  return this.defaultView?.navigator.userActivation.isActive;
}

async function checkClosingPicker(owner: BrowserWindow, name: string) {
  let confirmed: unknown;
  let allowClose!: () => void;
  const closeAllowed = new Promise<void>((resolve) => {
    allowClose = resolve;
  });
  const picker = await openScreenPicker({
    owner,
    signal: new AbortController().signal,
    visible: false,
    policy: {
      getSources: () => ({
        ok: true,
        data: {
          version: 1,
          requestId: 'fixture-request',
          remainingMs: 15000,
          sound: 'none',
          sources: [
            { handle: 'similar', label: name + ' copy', kind: 'window', sounds: ['none'] },
            { handle: 'exact', label: name, kind: 'window', sounds: ['none'] },
          ],
        },
      }),
      select: async (_caller, choice) => {
        confirmed = choice;
        // Keep the renderer alive until its click command has returned.
        await closeAllowed;
        picker.close();
        return { ok: true, data: { selected: true } };
      },
      cancel: () => ({ ok: false, code: 'unavailable' }),
      invalidate: () => undefined,
    },
  });
  try {
    const contents = picker.inspect()?.webContents as WebContents | undefined;
    assert.ok(contents);
    const closed = new Promise<void>((resolve) => contents.once('destroyed', resolve));
    picker.ready?.();
    await contents.executeJavaScript(`new Promise((resolve) => {
      const observer = new MutationObserver(ready);
      function ready() {
        if (document.querySelectorAll('button.source').length === 2) {
          observer.disconnect();
          resolve(true);
        }
      }
      observer.observe(document.body, { childList: true, subtree: true });
      ready();
    })`);
    assert.equal(await selectSmokeSource(contents, name), true);
    allowClose();
    await closed;
    assert.deepEqual(confirmed, { requestId: 'fixture-request', handle: 'exact', sound: 'none' });
  } finally {
    allowClose();
    picker.close();
  }
}

async function run() {
  await app.whenReady();
  const win = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  try {
    const html = `<!doctype html><fieldset disabled><select aria-label='OBS "encoder"'>
      <option value="">Choose an encoder</option>
      <option value="auto">Automatic</option>
      <option value="Software &amp; 'hardware' &#92; &#8232;">Software</option>
      <optgroup label="Unavailable" disabled><option value="disabled">Disabled</option></optgroup>
    </select></fieldset>
    <button class="source" title="Rajcord &quot;fixture&quot; &amp; &#39;capture&#39; copy">Copy</button>
    <button class="source" title="Rajcord &quot;fixture&quot; &amp; &#39;capture&#39;">Fixture</button>
    <button id="confirm" disabled>Confirm</button>`;
    const { webContents } = win;
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    assert.equal(await callSmokeBrowserFunction(webContents, hasUserActivation, [], true), true);
    assert.equal(webContents.debugger.isAttached(), false);
    await webContents.executeJavaScript(`
      window.selectedOptions = [];
      document.addEventListener('change', (event) => window.selectedOptions.push(event.target.value));
    `);
    const choose = async (value?: string) => {
      const selected = await chooseSmokeOption(webContents, 'OBS "encoder"', value);
      assert.equal(webContents.debugger.isAttached(), false);
      return selected;
    };
    const literalValue = "Software & 'hardware' \\ \u2028";
    assert.equal(await choose(literalValue), false, 'A disabled fieldset must block selection.');
    await webContents.executeJavaScript("document.querySelector('fieldset').disabled = false");
    assert.equal(await choose('disabled'), false, 'A disabled option group must block selection.');
    assert.equal(await choose('missing'), false);
    assert.deepEqual(await webContents.executeJavaScript('window.selectedOptions'), []);
    assert.equal(await webContents.executeJavaScript("document.querySelector('select').value"), '');
    await webContents.executeJavaScript(`
      void (document.querySelectorAll = () => { throw new Error('Fixture renderer failure'); });
    `);
    await assert.rejects(
      chooseSmokeOption(webContents, 'OBS "encoder"', literalValue),
      /Smoke renderer function setRendererSelectOption failed/,
    );
    assert.equal(webContents.debugger.isAttached(), false);
    await webContents.executeJavaScript('delete document.querySelectorAll');
    assert.equal(await choose(), true, 'Omitting the value selects the second option.');
    assert.equal(await choose(literalValue), true);
    assert.deepEqual(await webContents.executeJavaScript('window.selectedOptions'), [
      'auto',
      literalValue,
    ]);
    await webContents.executeJavaScript(`
      window.pickerClicks = [];
      const confirm = document.querySelector('#confirm');
      document.querySelectorAll('button.source').forEach((button) => {
        button.addEventListener('click', () => {
          window.pickerClicks.push(button.title);
          confirm.disabled = false;
        });
      });
      confirm.addEventListener('click', () => window.pickerClicks.push('confirmed'));
    `);
    const fixtureName = 'Rajcord "fixture" & \'capture\'';
    assert.equal(await selectSmokeSource(webContents, 'Rajcord "fixture"'), false);
    assert.deepEqual(await webContents.executeJavaScript('window.pickerClicks'), []);
    await webContents.executeJavaScript(`{
      const source = document.querySelectorAll('button.source')[1];
      const duplicate = source.cloneNode(true);
      duplicate.id = 'duplicate-source';
      duplicate.disabled = true;
      source.after(duplicate);
    }`);
    assert.equal(await selectSmokeSource(webContents, fixtureName), false);
    assert.deepEqual(await webContents.executeJavaScript('window.pickerClicks'), []);
    await webContents.executeJavaScript("document.querySelector('#duplicate-source').remove()");
    await webContents.executeJavaScript(
      "document.querySelectorAll('button.source')[1].hidden = true",
    );
    assert.equal(await selectSmokeSource(webContents, fixtureName), false);
    assert.deepEqual(await webContents.executeJavaScript('window.pickerClicks'), []);
    await webContents.executeJavaScript(
      "document.querySelectorAll('button.source')[1].hidden = false",
    );
    assert.equal(await selectSmokeSource(webContents, fixtureName), true);
    assert.deepEqual(await webContents.executeJavaScript('window.pickerClicks'), [
      fixtureName,
      'confirmed',
    ]);
    await webContents.executeJavaScript(
      "document.querySelectorAll('button.source')[1].disabled = true",
    );
    assert.equal(await selectSmokeSource(webContents, fixtureName), false);
    assert.deepEqual(await webContents.executeJavaScript('window.pickerClicks'), [
      fixtureName,
      'confirmed',
    ]);
    assert.equal(webContents.debugger.isAttached(), false);
    await checkClosingPicker(win, fixtureName);
    console.log(
      'PASS: Electron OBS option and exact source selection, events and debugger cleanup.',
    );
  } finally {
    win.destroy();
  }
}

const timeout = setTimeout(() => {
  console.error('Electron OBS option smoke timed out.');
  app.exit(1);
}, 15_000);

void run()
  .then(
    () => app.exit(0),
    (error: unknown) => {
      console.error(error);
      app.exit(1);
    },
  )
  .finally(() => clearTimeout(timeout));
