import assert from 'node:assert/strict';
import path from 'node:path';
import { app, BrowserWindow } from 'electron';
import { chooseSmokeOption } from './obs-app-smoke.js';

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
      <option value="Software &amp; 'hardware'">Software</option>
      <optgroup label="Unavailable" disabled><option value="disabled">Disabled</option></optgroup>
    </select></fieldset>`;
    const { webContents } = win;
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    await webContents.executeJavaScript(`
      window.selectedOptions = [];
      document.addEventListener('change', (event) => window.selectedOptions.push(event.target.value));
    `);
    const choose = async (value?: string) => {
      const selected = await chooseSmokeOption(webContents, 'OBS "encoder"', value);
      assert.equal(webContents.debugger.isAttached(), false);
      return selected;
    };
    const literalValue = "Software & 'hardware'";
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
      /Could not set the smoke-test option/,
    );
    assert.equal(webContents.debugger.isAttached(), false);
    await webContents.executeJavaScript('delete document.querySelectorAll');
    assert.equal(await choose(), true, 'Omitting the value selects the second option.');
    assert.equal(await choose(literalValue), true);
    assert.deepEqual(await webContents.executeJavaScript('window.selectedOptions'), [
      'auto',
      literalValue,
    ]);
    console.log('PASS: Electron OBS option selection, change events and debugger cleanup.');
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
