import fs from 'node:fs';
import path from 'node:path';
import type { BrowserWindow } from 'electron';
import { Menu, session } from 'electron';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
// Private test harness: enabled only by --auth-smoke with a separate disposable profile.
export async function runAuthSmoke(win: BrowserWindow, target: string) {
  const chatOnly = process.env.TRICORD_CHAT_SMOKE_ONLY === '1';
  const raw = process.env.TRICORD_SMOKE_INPUT;
  delete process.env.TRICORD_SMOKE_INPUT;
  if (!raw) throw new Error('Smoke fixture required.');
  const payload = JSON.parse(raw) as {
    stage: 'temporary' | 'remember' | 'restore';
    username: string;
    password: string;
  };
  const js = (source: string) => win.webContents.executeJavaScript(source, true);
  async function wait(expression: string) {
    const end = Date.now() + 15000;
    while (Date.now() < end) {
      if (await js(expression)) return;
      await delay(100);
    }
    throw new Error('Desktop UI assertion timed out: ' + expression);
  }
  async function click(label: string) {
    await js(
      "(()=>{const button=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===" +
        JSON.stringify(label) +
        ");if(!button)throw new Error('Button missing');button.click();})()",
    );
  }
  async function fill(values: Record<string, string>) {
    await js(
      '(()=>{const values=' +
        JSON.stringify(values) +
        ";for(const [key,value] of Object.entries(values)){const input=document.querySelector('input[name='+key+']');if(!input)throw new Error('Input missing');input.value=value;input.dispatchEvent(new Event('input',{bubbles:true}));}})()",
    );
  }
  async function login(remember: boolean) {
    await wait("!!document.querySelector('input[name=username]')");
    await fill({ username: payload.username, password: payload.password });
    if (remember) await js("document.querySelector('input[name=remember]').click()");
    await js("document.querySelector('form').requestSubmit()");
  }
  async function checkLinks() {
    for (const href of [
      'https://example.com/desktop',
      'https://example.com/docs',
      'https://example.com/reply',
    ]) {
      const selector = '.message-body a[href="' + href + '"]';
      await wait('!!document.querySelector(' + JSON.stringify(selector) + ')');
      assert.equal(
        await js(
          '(()=>{const a=document.querySelector(' +
            JSON.stringify(selector) +
            ');return a.target==="_blank" && a.rel==="noopener noreferrer" && a.title===a.href})()',
        ),
        true,
      );
    }
  }
  await wait("!!document.querySelector('.auth-card,.shell')");
  assert.equal(
    await js(
      "typeof require==='undefined'&&typeof process==='undefined'&&window.tricordDesktop.platform==='win32'",
    ),
    true,
  );
  if (payload.stage === 'temporary') {
    assert.equal(
      Menu.getApplicationMenu()?.getMenuItemById('reset-microphone-permission')?.enabled,
      false,
      'Reset stays disabled until the trusted audio UI subscribes',
    );
    await click('Create an account');
    await fill({
      username: payload.username,
      password: payload.password,
      displayName: 'Desktop test member',
    });
    await js("document.querySelector('form').requestSubmit()");
    await wait("!!document.querySelector('input[name=remember]')");
    await login(false);
    await wait("!!document.querySelector('[data-account-status=pending]')");
    assert.equal(await js("!!document.querySelector('.shell')"), false);
    console.log('TRICORD_SMOKE_PENDING');
    await wait("!!document.querySelector('[data-connection=connected]')");
    await js("document.querySelector('button[aria-controls=workspace-activity]').click()");
    await wait("!!document.querySelector('[data-presence-state=ready] [data-presence=online]')");
    const originalSize = win.getSize();
    win.setSize(720, 820);
    await wait(
      "innerWidth<=750 && document.querySelector('button[aria-controls=workspace-activity]')?.getAttribute('aria-expanded')==='false' && !document.querySelector('#workspace-activity')",
    );
    await js(
      "document.querySelector('button[aria-controls=workspace-activity]').focus();document.querySelector('button[aria-controls=workspace-activity]').click()",
    );
    await wait("!!document.querySelector('[role=dialog][aria-label=Activity]')");
    assert.equal(
      await js("!!document.activeElement.closest('[role=dialog][aria-label=Activity]')"),
      true,
      'Opening Activity must move focus into its drawer',
    );
    assert.equal(
      await js('document.documentElement.scrollWidth<=innerWidth'),
      true,
      'Narrow desktop layout must not overflow horizontally',
    );
    await js("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
    await wait("!document.querySelector('[role=dialog][aria-label=Activity]')");
    assert.equal(await js("document.activeElement?.getAttribute('aria-label')"), 'Activity');
    win.setSize(originalSize[0]!, originalSize[1]!);

    if (!chatOnly) {
      assert.equal(
        await js(
          "navigator.mediaDevices.getUserMedia({video:true}).then(s=>{s.getTracks().forEach(t=>t.stop());return false}).catch(e=>e.name==='NotAllowedError')",
        ),
        true,
      );
      await js(`window.deviceProbes=[];const capture=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia=async(...args)=>{const stream=await capture(...args);window.deviceProbes.push(stream);return stream};void 0;`);
      await js(`window.originalDeviceEnumeration=navigator.mediaDevices.enumerateDevices.bind(navigator.mediaDevices);
        window.deviceInventoryGate=new Promise(resolve=>window.releaseDeviceInventory=resolve);
        navigator.mediaDevices.enumerateDevices=async()=>{await window.deviceInventoryGate;return window.originalDeviceEnumeration()};void 0;`);
      await js("document.querySelector('.profile-settings').click()");
      await click('Voice & audio');
      await wait(
        "document.querySelector('[data-audio-devices-status]')?.dataset.audioDevicesStatus==='loading'",
      );
      assert.equal(
        await js('!!document.querySelector(\'select[aria-label="Voice microphone"]\')'),
        true,
      );
      assert.equal(await js('window.deviceProbes.length'), 0);
      const audioArtifacts = path.resolve(__dirname, '../../../artifacts');
      fs.mkdirSync(audioArtifacts, { recursive: true });
      fs.writeFileSync(
        path.join(audioArtifacts, 'audio-setup-loading.png'),
        (await win.capturePage()).toPNG(),
      );
      await js(
        'navigator.mediaDevices.enumerateDevices=window.originalDeviceEnumeration;window.releaseDeviceInventory();void 0;',
      );
      await wait(
        "['ready','permission-needed'].includes(document.querySelector('[data-audio-devices-status]')?.dataset.audioDevicesStatus)",
      );
      assert.equal(
        await js('window.deviceProbes.length'),
        0,
        'Opening audio setup must not capture',
      );
      if (
        await js(
          "document.querySelector('[data-audio-devices-status]').dataset.audioDevicesStatus==='permission-needed'",
        )
      )
        await click('Allow microphone access');
      await wait(
        "document.querySelector('[data-audio-devices-status]')?.dataset.audioDevicesStatus==='ready'",
      );
      assert.equal(
        await js("window.deviceProbes.every(s=>s.getTracks().every(t=>t.readyState==='ended'))"),
        true,
      );
      const probes = await js('window.deviceProbes.length');
      await js('document.querySelector(\'[aria-label="Close settings"]\').click()');
      await wait("!document.querySelector('.voice-preferences')");
      await js("document.querySelector('.profile-settings').click()");
      await click('Voice & audio');
      await wait(
        "document.querySelector('[data-audio-devices-status]')?.dataset.audioDevicesStatus==='ready'",
      );
      assert.equal(
        await js('window.deviceProbes.length'),
        probes,
        'Granted setup must refresh without another probe',
      );
      await wait(
        'document.querySelector(\'select[aria-label="Voice microphone"]\').options.length>1',
      );
      assert.equal(
        await js(
          "document.querySelector('.voice-preferences').scrollWidth<=document.querySelector('.voice-preferences').clientWidth",
        ),
        true,
      );
      win.setSize(720, 820);
      await wait('innerWidth<=720');
      await js("document.querySelector('.voice-preferences').scrollIntoView({block:'center'})");
      assert.equal(await js('document.documentElement.scrollWidth<=innerWidth'), true);
      assert.equal(
        await js(
          "document.querySelector('.voice-preferences').scrollWidth<=document.querySelector('.voice-preferences').clientWidth",
        ),
        true,
      );
      fs.writeFileSync(
        path.join(audioArtifacts, 'audio-setup-narrow.png'),
        (await win.capturePage()).toPNG(),
      );
      win.setSize(originalSize[0]!, originalSize[1]!);
      for (const label of ['Voice microphone', 'Voice speakers']) {
        await js(
          "(()=>{const select=document.querySelector('select[aria-label=" +
            JSON.stringify(label) +
            "]');select.value=select.options[1].value;select.dispatchEvent(new Event('change',{bubbles:true}))})()",
        );
      }
      await js('document.querySelector(\'[aria-label="Close settings"]\').click()');
      await js("document.querySelector('[data-voice-channel-id]').click()");
      await wait(
        "document.querySelector('[data-voice-status]')?.dataset.voiceStatus==='connected'",
      );
      await js('document.querySelector(\'button[aria-label="Unmute microphone"]\').click()');
      await wait(
        "fetch('/test/voice-published').then(response=>response.json()).then(result=>result.published)",
      );
      await js('document.querySelector(\'[aria-label="Back to channel"]\')?.click()');
      await wait("!document.querySelector('#screen-panel')");
      await js(`(()=>{const field=document.querySelector('textarea[name=message]');window.permissionDraftField=field;
        window.permissionOriginalDraft=field.value;Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,'Microphone reset draft');
        field.dispatchEvent(new Event('input',{bubbles:true}));field.focus()})()`);
      const reset = Menu.getApplicationMenu()?.getMenuItemById('reset-microphone-permission');
      assert.ok(reset);
      assert.equal(reset.enabled, true);
      reset.click();
      await wait("!document.querySelector('[data-voice-status]')");
      await wait(
        "window.deviceProbes.every(stream=>stream.getTracks().every(track=>track.readyState==='ended'))",
      );
      await wait(
        "fetch('/test/voice-published').then(response=>response.json()).then(result=>!result.published)",
      );
      assert.equal(
        await js(
          "window.permissionDraftField===document.querySelector('textarea[name=message]')&&window.permissionDraftField.value==='Microphone reset draft'&&document.activeElement===window.permissionDraftField",
        ),
        true,
      );
      await js("document.querySelector('.profile-settings').click()");
      await click('Voice & audio');
      await wait(
        "document.querySelector('[data-audio-devices-status]')?.dataset.audioDevicesStatus==='permission-needed'",
      );
      assert.equal(
        await js('document.querySelector(\'select[aria-label="Voice microphone"]\').value'),
        '',
      );
      assert.equal(
        await js('document.querySelector(\'select[aria-label="Voice speakers"]\').value'),
        '',
      );
      await click('Allow microphone access');
      await wait(
        "document.querySelector('[data-audio-devices-status]')?.dataset.audioDevicesStatus==='ready'",
      );
      await js(
        "(()=>{const field=window.permissionDraftField;Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,window.permissionOriginalDraft);field.dispatchEvent(new Event('input',{bubbles:true}))})()",
      );
      console.log('TRICORD_SMOKE_MICROPHONE_RESET_PASS');
      console.log('TRICORD_SMOKE_AUDIO_DISCOVERY_PASS');
    }

    assert.equal(
      await js("window.tricordDesktop.notify({conversationId:'https://evil.test',mention:true})"),
      false,
    );
    assert.equal(
      await js('window.tricordDesktop.enableNotifications()'),
      true,
      'Notification opt-in must succeed',
    );
    assert.equal(
      await js('window.tricordDesktop.notify({conversationId:crypto.randomUUID(),mention:false})'),
      true,
    );
    await wait("!!document.querySelector('textarea[name=message]')");
    assert.equal(
      await js(`(async()=>{
        const input=document.querySelector('textarea[name=message]');
        const family=getComputedStyle(input).fontFamily;
        const fonts=await document.fonts.load('14px "Rajcord Composer Emoji"','👩🏽‍💻 🇭🇷 🍉');
        return family.includes('Rajcord Composer Emoji')&&fonts.length===1&&fonts[0].status==='loaded';
      })()`),
      true,
    );
    await js(
      "(()=>{const input=document.querySelector('textarea[name=message]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'Electron says hello https://example.com/desktop [Docs](https://example.com/docs)');input.dispatchEvent(new Event('input',{bubbles:true}));})()",
    );
    await js('document.querySelector(\'button[aria-label="Send message"]\').click()');
    await wait("document.querySelector('textarea[name=message]').value===''");
    await wait("document.querySelector('.message-scroll').innerText.includes('Reply to Electron')");
    await checkLinks();

    if (!chatOnly) {
      assert.equal(
        await js(
          "navigator.mediaDevices.getUserMedia({video:true}).then(s=>{s.getTracks().forEach(t=>t.stop());return false}).catch(e=>e.name==='NotAllowedError')",
        ),
        true,
      );
      await js("document.querySelector('.profile-settings').click()");
      await click('Voice & audio');
      await click('Find audio devices');
      await wait(
        'document.querySelector(\'select[aria-label="Voice microphone"]\').options.length>1',
      );
      for (const label of ['Voice microphone', 'Voice speakers']) {
        await js(
          "(()=>{const s=document.querySelector('select[aria-label=" +
            JSON.stringify(label) +
            "]');s.value=s.options[1].value;s.dispatchEvent(new Event('change',{bubbles:true}))})()",
        );
      }
      await wait("!!document.querySelector('[data-voice-channel-id]')");
      await js('document.querySelector(\'[aria-label="Close settings"]\').click()');
      await js(`window.soundCalls=[];window.nativeSoundPlay=HTMLMediaElement.prototype.play;
        HTMLMediaElement.prototype.play=async function(){await window.nativeSoundPlay.call(this);if(this.dataset.appSound)window.soundCalls.push({kind:this.dataset.appSound,sink:this.sinkId,volume:this.volume,at:Date.now()})};
        document.querySelector('.sound-settings').open=true`);
      assert.equal(
        await js("document.querySelector('.sound-settings button').getAttribute('aria-pressed')"),
        'false',
      );
      await click('Enable sounds');
      await click('Preview sound');
      await wait('window.soundCalls.length===1');
      assert.ok(await js('window.soundCalls[0].sink.length>0'));
      assert.equal(await js('window.soundCalls[0].volume'), 0.35);
      await wait('Date.now()-window.soundCalls.at(-1).at>=300');
      await js(
        "document.querySelector('[aria-label=\"Close settings\"]')?.click();document.querySelector('[data-voice-channel-id]').click()",
      );
      await wait(
        "document.querySelector('[data-voice-status]')?.dataset.voiceStatus==='connected'",
      );
      assert.equal(
        await js(
          "document.querySelector('button[aria-label=\"Unmute microphone\"]')?.getAttribute('aria-pressed')",
        ),
        'true',
      );
      await js('document.querySelector(\'button[aria-label="Unmute microphone"]\').click()');
      await wait("fetch('/test/voice-published').then(r=>r.json()).then(r=>r.published)");
      await js(
        "document.querySelector('.profile-audio-controls button[aria-label=Deafen]').click()",
      );
      await wait(
        "document.querySelector('.profile-audio-controls button[aria-label=\"Enable audio\"]')?.getAttribute('aria-pressed')==='true'",
      );
      await wait('window.soundCalls.length===2');
      await click('Preview sound');
      assert.equal(await js('window.soundCalls.length'), 2, 'Deafen must suppress sound preview');
      await click('Disable sounds');
      await js('document.querySelector(\'button[aria-label="Leave voice"]\').click()');
      await wait("!document.querySelector('[data-voice-status]')");
    }

    await js("document.querySelector('button[aria-label=Settings]').click()");
    await wait("!!document.querySelector('.profile-editor input[name=displayName]')");
    await js(`(() => {
      const name = document.querySelector('.profile-editor input[name=displayName]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(name, 'Verified desktop member');
      name.dispatchEvent(new Event('input', { bubbles: true }));
      const bio = document.querySelector('.profile-editor textarea[name=bio]');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(bio, 'An Electron profile');
      bio.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await wait(
      "document.querySelector('.profile-editor-preview strong')?.textContent==='Verified desktop member' && document.querySelector('.profile-editor-preview .profile-bio')?.textContent==='An Electron profile'",
    );
    await js(`(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 256;
      const context = canvas.getContext('2d');
      context.fillStyle = '#543bd1';
      context.fillRect(0, 0, canvas.width, canvas.height);
      const png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      const selection = new DataTransfer();
      selection.items.add(new File([png], 'electron-avatar.png', { type: 'image/png' }));
      const input = document.querySelector('.profile-avatar-editor input[type=file]');
      input.files = selection.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await wait(
      "document.querySelector('.profile-editor-preview .profile-avatar-image')?.dataset.loaded==='true'",
    );
    await click('Save profile');
    await wait("document.body.innerText.includes('Profile saved.')");
    await wait(
      "document.querySelector('.profile-identity strong')?.textContent==='Verified desktop member'",
    );
    await click('Sign out of Rajcord');
    await wait("!!document.querySelector('input[name=username]')");
    await login(false);
    await wait("!!document.querySelector('.shell')");
    win.minimize();
    assert.equal((await session.defaultSession.fetch(target + '/api/auth/me')).status, 200);
    assert.equal(
      (await session.defaultSession.cookies.get({ name: 'tricord_session' }))[0]?.session,
      true,
    );
  } else if (payload.stage === 'remember') {
    assert.equal(await js("!!document.querySelector('input[name=username]')"), true);
    await login(true);
    await wait("!!document.querySelector('[data-connection=connected]')");
    assert.equal(
      (await session.defaultSession.cookies.get({ name: 'tricord_session' }))[0]?.session,
      false,
    );
  } else {
    await wait("!!document.querySelector('[data-connection=connected]')");
    await wait(
      "document.querySelector('.profile-identity strong')?.textContent==='Verified desktop member'",
    );
    await wait(
      "document.querySelector('.message-scroll')?.innerText.includes('Electron says hello')",
    );
    await wait(
      "document.querySelector('.message-scroll')?.innerText.includes('Reply to Electron')",
    );
    await checkLinks();
    await js(`[...document.querySelectorAll('.chat-author-profile')].find(button =>
      button.textContent === 'Verified desktop member').click()`);
    await wait(
      "document.querySelector('.profile-dialog .profile-bio')?.textContent==='An Electron profile'",
    );
    await wait(
      "document.querySelector('.profile-dialog .profile-avatar-image')?.dataset.loaded==='true'",
    );
    await click('Edit profile');
    await wait("document.querySelector('.profile-editor textarea')?.value==='An Electron profile'");
    await wait("!!document.querySelector('[role=dialog]')");
    await click('Sign out of Rajcord');
    await wait("!!document.querySelector('input[name=username]')");
  }
  assert.equal(
    await js(
      "Object.keys(localStorage).every(key=>(key.startsWith('rajcord-sounds:')&&Object.keys(JSON.parse(localStorage.getItem(key))).sort().join(',')==='enabled,volume')||(key==='rajcord.voice.devices'&&Object.keys(JSON.parse(localStorage.getItem(key))).sort().join(',')==='input,output')||['tricord-notification','rajcord-appearance'].some(prefix=>key.startsWith(prefix)))",
    ),
    true,
  );
  fs.writeFileSync(
    path.join(process.env.TRICORD_TEST_PROFILE!, 'smoke-' + payload.stage + '.json'),
    JSON.stringify({ passed: true }),
  );
}
