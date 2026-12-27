import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { expect, it } from 'vitest';
import { launch, type Browser } from '../../../../api/src/voice/browser-harness';

const ownerId = 'f6cbec6b-2154-43cf-b785-d66e0bc73187';
const peerId = '7bac9660-787f-4e0c-a394-3454b7e58498';
const longBio = '<script>Visible as text</script>\n' + 'x'.repeat(248);
const savedAvatarImage = Buffer.from(
  'UklGRsIAAABXRUJQVlA4ILYAAAAwEQCdASoAAQABPm02mUmkIyKhICgAgA2JaW7hdrEe3AAAFZu14uTkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ycfwAD+/2Lw///ziX8kfoF6Qf//Ys5bAtCV2nB2QIAAAAAAAAAAAA==',
  'base64',
);
const source = `
import { createElement as h, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AuthContext, apiContract } from '/src/features/account/context.tsx';
import { AccountPanel } from '/src/features/account/AccountPanel.tsx';
import { ProfileCard } from '/src/features/account/ProfileCard.tsx';
import '/src/app/styles.ts';

const owner = {id:${JSON.stringify(ownerId)},username:'profile_owner',displayName:'Fixture owner',status:'approved',isOwner:true};
const peer = {id:${JSON.stringify(peerId)},username:'profile_peer',displayName:'Fixture peer'};
const f = window.profileFixture = {saves:[], avatarSaves:[], ownReads:0, peerReads:[], refreshes:0, errors:[], peerEscapes:0};
let ownProfile = {id:owner.id,username:owner.username,displayName:owner.displayName,bio:'',revision:0};
const json = (body,status=200) => new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
function deferred(requests, data) {
  return new Promise((resolve, reject) => requests.push({...data, resolve, reject}));
}
window.addEventListener('unhandledrejection', event => f.errors.push(String(event.reason)));
window.addEventListener('error', event => f.errors.push(event.message));
document.addEventListener('keydown', event => { if (event.key==='Escape') f.peerEscapes++; });
window.fetch = async (path, options) => {
  const method = options.method;
  if (method==='GET' && path==='/api/account/sessions') return json({sessions:[]});
  if (method==='GET' && path==='/api/admin/accounts') return json({users:[]});
  if (method==='GET' && path==='/api/admin/history') return json({history:[]});
  if (method==='GET' && path==='/api/members/'+owner.id+'/profile') {
    f.ownReads++;
    return json({profile:ownProfile});
  }
  if (method==='GET' && path==='/api/members/'+peer.id+'/profile') {
    return deferred(f.peerReads, {signal:options.signal});
  }
  if (method==='PATCH' && path==='/api/account/profile') {
    return deferred(f.saves, {body:JSON.parse(options.body),csrf:options.headers['X-CSRF-Token']});
  }
  if (method==='POST' && path==='/api/account/profile/avatar') {
    if (!(options.body instanceof FormData)) throw new Error('Expected multipart FormData');
    const image = options.body.get('image');
    const headers = new Headers(options.headers);
    return deferred(f.avatarSaves, {
      body: JSON.parse(options.body.get('profile')),
      keys: [...options.body.keys()].sort(),
      image: image instanceof File ? { name:image.name, type:image.type, size:image.size } : null,
      csrf: headers.get('x-csrf-token'),
      contentType: headers.get('content-type'),
      credentials: options.credentials,
    });
  }
  f.errors.push('Unexpected request '+method+' '+path);
  throw new Error(f.errors.at(-1));
};
f.save = index => {
  const pending = f.saves[index];
  ownProfile = {...ownProfile, displayName:pending.body.displayName, bio:pending.body.bio, revision:ownProfile.revision+1};
  pending.resolve(json({profile:ownProfile}));
};
f.saveAvatar = index => {
  const pending = f.avatarSaves[index];
  const {displayName,bio,action} = pending.body;
  ownProfile = {...ownProfile,displayName,bio,revision:ownProfile.revision+1};
  pending.resolve(json({profile:ownProfile,avatarVersion:action==='replace' ? ownProfile.revision : null}));
};
f.chooseAvatar = async () => {
  const canvas = document.createElement('canvas');
  canvas.width = 320;
  canvas.height = 160;
  const draw = canvas.getContext('2d');
  draw.fillStyle = '#df9233';
  draw.fillRect(0,0,160,160);
  draw.fillStyle = '#285cba';
  draw.fillRect(160,0,160,160);
  const blob = await new Promise(resolve => canvas.toBlob(resolve,'image/png'));
  const transfer = new DataTransfer();
  transfer.items.add(new File([blob],'avatar-fixture.png',{type:'image/png'}));
  const field = document.querySelector('.profile-editor input[type=file]');
  field.files = transfer.files;
  field.dispatchEvent(new Event('change',{bubbles:true}));
};
f.changeBioOnOtherDevice = bio => {
  ownProfile = {...ownProfile,bio,revision:ownProfile.revision+1};
};
f.holdNextAvatarDecode = () => {
  const decode = window.createImageBitmap.bind(window);
  window.createImageBitmap = (...args) => {
    window.createImageBitmap = decode;
    return new Promise((resolve, reject) => {
      f.releaseAvatarDecode = () => decode(...args).then(resolve, reject);
    });
  };
};
f.rejectStaleSave = index => f.saves[index].resolve(json({error:'Your profile changed on another device.'},409));
f.rejectStaleAvatar = index => f.avatarSaves[index].resolve(json({error:'Your profile changed on another device.'},409));
f.respondToPeer = (index,bio,revision) => f.peerReads[index].resolve(json({profile:{...peer,bio,revision}}));

const accountListeners = new Set();
const socket = {
  on(event, callback) { if (event==='account:changed') accountListeners.add(callback); },
  off(event, callback) { if (event==='account:changed') accountListeners.delete(callback); },
};
f.accountChanged = () => { for (const listener of accountListeners) listener(); };
const requestContract = (path,method,body,signal) => apiContract(path,method,body,'fixture-csrf',signal);
const auth = {
  state:{user:owner,csrfToken:'fixture-csrf',expiresAt:new Date(Date.now()+600000).toISOString(),remember:false},
  connected:true,socket,request:requestContract,requestContract,
  refresh:async () => {f.refreshes++;},logout:async () => {},openSettings:() => {},
  notificationSettingsHost:null,voiceSettingsHost:null,
};
function Fixture() {
  const [tab,setTab] = useState('people');
  const [settings,setSettings] = useState(false);
  const [trigger,setTrigger] = useState(null);
  const [rosterVersion,setRosterVersion] = useState(0);
  f.advanceRoster = () => setRosterVersion(version => version+1);
  return h(AuthContext.Provider,{value:auth},
    h('button',{id:'settings-trigger',onClick:() => setSettings(true)},'Open settings'),
    h('div',{id:'fullscreen-target',style:{background:'#1b2938'}},
      h('button',{id:'profile-trigger',onClick:event => setTrigger(event.currentTarget)},'Open peer profile'),
    ),
    settings && h(AccountPanel,{close:() => setSettings(false),tab,setTab,notificationHostRef:() => {},voiceHostRef:() => {}}),
    trigger && h(ProfileCard,{id:peer.id,trigger,rosterVersion,close:() => setTrigger(null),edit:() => {}}),
  );
}
createRoot(document.getElementById('root')).render(h(Fixture));
`;

async function withProfileFixture(work: (browser: Browser) => Promise<void>) {
  const server = await createServer({
    configFile: false,
    root: fileURLToPath(new URL('../../..', import.meta.url)),
    server: { host: '127.0.0.1', port: 0 },
    plugins: [
      {
        name: 'profile-browser-fixture',
        resolveId: (id) => (id === '/__profile.js' ? '\0profile-fixture' : undefined),
        load: (id) => (id === '\0profile-fixture' ? source : undefined),
        configureServer(vite) {
          vite.middlewares.use((request, response, next) => {
            if (
              [1, 2].some(
                (revision) => request.url === `/api/members/${ownerId}/avatar?v=${revision}`,
              )
            ) {
              response.setHeader('Content-Type', 'image/webp');
              response.setHeader('Cache-Control', 'private, no-store');
              response.end(savedAvatarImage);
              return;
            }
            if (request.url?.startsWith('/api/members/' + ownerId + '/avatar')) {
              response.statusCode = 404;
              response.end();
              return;
            }
            if (request.url !== '/') return next();
            response.setHeader('Content-Type', 'text/html; charset=utf-8');
            response.end(
              '<html data-appearance="original"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="/__profile.js"></script></html>',
            );
          });
        },
      },
    ],
  });
  let browser: Browser | undefined;
  try {
    await server.listen();
    browser = await launch({ fakeMicrophone: false });
    await browser.call('Emulation.setDeviceMetricsOverride', {
      width: 360,
      height: 740,
      deviceScaleFactor: 1,
      mobile: true,
    });
    await browser.call('Page.navigate', { url: server.resolvedUrls!.local[0] });
    await browser.wait("!!document.querySelector('#settings-trigger')");
    await work(browser);
    expect(await browser.js('profileFixture.errors')).toEqual([]);
    expect(await browser.js('window.__captureCount')).toBe(0);
  } finally {
    try {
      await browser?.close();
    } finally {
      await server.close();
    }
  }
}

async function replaceField(browser: Browser, name: 'displayName' | 'bio', text: string) {
  await browser.js(
    `(() => {const field=document.querySelector('.profile-editor [name=${name}]');field.focus();field.select()})()`,
  );
  await browser.call('Input.insertText', { text });
}

async function pressKey(browser: Browser, key: 'Enter' | 'Escape' | 'ArrowLeft' | 'ArrowRight') {
  const keyCodes = { Enter: 13, Escape: 27, ArrowLeft: 37, ArrowRight: 39 };
  const event = { key, code: key, windowsVirtualKeyCode: keyCodes[key] };
  await browser.call('Input.dispatchKeyEvent', {
    type: 'keyDown',
    ...event,
    ...(key === 'Enter' ? { text: '\r', unmodifiedText: '\r' } : {}),
  });
  await browser.call('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
}

it('previews and cancels edits, retaining a failed save draft for an explicit retry', async () => {
  await withProfileFixture(async (browser) => {
    await browser.click('Open settings');
    await browser.click('My account');
    await browser.wait("document.querySelector('.profile-editor [name=bio]')?.value===''");
    expect(await browser.js('profileFixture.ownReads')).toBe(1);
    expect(
      await browser.js(
        "document.querySelector('.profile-editor form button[type=submit]').disabled",
      ),
    ).toBe(true);

    await replaceField(browser, 'displayName', 'Draft name');
    await replaceField(browser, 'bio', 'First draft');
    await browser.wait(
      "document.querySelector('.profile-editor-preview strong')?.textContent==='Draft name' && document.querySelector('.profile-editor-preview p')?.textContent==='First draft'",
    );
    await browser.click('Cancel');
    await browser.wait(
      "document.querySelector('.profile-editor [name=displayName]').value==='Fixture owner' && !document.querySelector('.profile-editor-preview p')",
    );
    expect(await browser.js('profileFixture.saves.length')).toBe(0);

    await replaceField(browser, 'displayName', 'Updated name');
    await replaceField(browser, 'bio', 'Keep this draft');
    await browser.click('Save profile');
    await browser.wait('profileFixture.saves.length===1');
    expect(await browser.js("document.querySelector('.profile-editor [name=bio]').readOnly")).toBe(
      true,
    );
    await browser.js("profileFixture.saves[0].reject(new TypeError('Profile connection lost'))");
    await browser.wait(
      "document.querySelector('.profile-editor [role=alert]')?.textContent==='Profile connection lost'",
    );
    expect(await browser.js("document.querySelector('.profile-editor [name=bio]').value")).toBe(
      'Keep this draft',
    );
    expect(await browser.js('profileFixture.refreshes')).toBe(0);

    await browser.click('Save profile');
    await browser.wait('profileFixture.saves.length===2');
    expect(await browser.js('profileFixture.saves.map(({body,csrf}) => ({body,csrf}))')).toEqual(
      Array.from({ length: 2 }, () => ({
        body: { displayName: 'Updated name', bio: 'Keep this draft', revision: 0 },
        csrf: 'fixture-csrf',
      })),
    );
    await browser.js('profileFixture.save(1)');
    await browser.wait(
      "document.querySelector('.profile-editor [role=status]')?.textContent==='Profile saved.' && profileFixture.refreshes===1",
    );
    expect(
      await browser.js(
        "document.querySelector('.profile-editor form button[type=submit]').disabled",
      ),
    ).toBe(true);
    expect(
      await browser.js("document.querySelector('.profile-editor-preview p').textContent"),
    ).toBe('Keep this draft');
  });
});

it('crops an avatar by keyboard at 360px, cancels locally, retries one atomic save and restores the initial on removal', async () => {
  await withProfileFixture(async (browser) => {
    const editor = '.profile-editor';
    const preview = editor + ' .profile-editor-preview .profile-summary';
    const file = editor + ' input[type=file]';
    const submit = editor + ' button[type=submit]';
    const initial = `document.querySelector('${preview} .avatar')?.textContent.trim()`;
    const draftVisible = `document.querySelector('${preview} img')?.src.startsWith('data:')`;
    await browser.click('Open settings');
    await browser.click('My account');
    await browser.wait(`!!document.querySelector('${file}')`);
    await browser.wait(initial + "==='F'");

    await browser.js('profileFixture.chooseAvatar()');
    await browser.wait(draftVisible);
    await replaceField(browser, 'bio', 'Canceled along with the image');
    await browser.click('Cancel');
    await browser.wait(
      `!document.querySelector('${preview} img') && document.querySelector('${editor} [name=bio]').value===''`,
    );
    expect(
      await browser.js('profileFixture.avatarSaves.length + profileFixture.saves.length'),
    ).toBe(0);

    await browser.js('profileFixture.chooseAvatar()');
    await browser.wait(draftVisible);
    const cropSize = `[...document.querySelectorAll('${editor} input[type=range]')].find(field => [...field.labels].some(label => label.textContent.includes('Crop size')))`;
    const horizontal = `[...document.querySelectorAll('${editor} input[type=range]')].find(field => [...field.labels].some(label => label.textContent.includes('Horizontal crop position')))`;
    const vertical = `[...document.querySelectorAll('${editor} input[type=range]')].find(field => [...field.labels].some(label => label.textContent.includes('Vertical crop position')))`;
    const beforeSize = await browser.js(cropSize + '.valueAsNumber');
    await browser.js(cropSize + '.focus()');
    await pressKey(browser, 'ArrowLeft');
    const size = await browser.js(cropSize + '.valueAsNumber');
    expect(size).toBeLessThan(beforeSize as number);
    const beforeX = await browser.js(horizontal + '.valueAsNumber');
    await browser.js(horizontal + '.focus()');
    await pressKey(browser, 'ArrowRight');
    const x = await browser.js(horizontal + '.valueAsNumber');
    expect(x).toBeGreaterThan(beforeX as number);
    const y = await browser.js(vertical + '.valueAsNumber');
    expect(
      await browser.js(`(() => {
        const slider=${horizontal};
        const rect=slider.getBoundingClientRect();
        return { focused:document.activeElement===slider, viewport:innerWidth,
          inViewport:rect.left>=0 && rect.right<=innerWidth };
      })()`),
    ).toEqual({ focused: true, viewport: 360, inViewport: true });

    await replaceField(browser, 'displayName', 'Avatar fixture saved');
    await replaceField(browser, 'bio', 'Keep this crop and bio');
    await browser.js(`document.querySelector('${submit}').focus()`);
    await pressKey(browser, 'Enter');
    await browser.wait('profileFixture.avatarSaves.length===1');
    expect(await browser.js('profileFixture.saves.length')).toBe(0);
    await browser.js(
      "profileFixture.avatarSaves[0].reject(new TypeError('Avatar connection lost'))",
    );
    await browser.wait(
      `document.querySelector('${editor} [role=alert]')?.textContent==='Avatar connection lost'`,
    );
    expect(await browser.js(draftVisible)).toBe(true);
    expect(await browser.js(`document.querySelector('${editor} [name=bio]').value`)).toBe(
      'Keep this crop and bio',
    );
    expect(await browser.js('profileFixture.refreshes')).toBe(0);

    await browser.click('Save profile');
    await browser.wait('profileFixture.avatarSaves.length===2');
    expect(
      await browser.js('profileFixture.avatarSaves.map(({resolve,reject,...request}) => request)'),
    ).toEqual(
      Array.from({ length: 2 }, () => ({
        body: {
          displayName: 'Avatar fixture saved',
          bio: 'Keep this crop and bio',
          revision: 0,
          action: 'replace',
          crop: { x, y, size },
        },
        keys: ['image', 'profile'],
        image: { name: 'avatar-fixture.png', type: 'image/png', size: expect.any(Number) },
        csrf: 'fixture-csrf',
        contentType: null,
        credentials: 'same-origin',
      })),
    );
    await browser.js('profileFixture.saveAvatar(1)');
    await browser.wait(
      `document.querySelector('${preview} img[data-loaded=true]')?.src.endsWith('/avatar?v=1') && profileFixture.refreshes===1`,
    );

    await browser.click('Remove avatar');
    await browser.wait(`!document.querySelector('${preview} img') && ${initial}==='A'`);
    expect(await browser.js('profileFixture.avatarSaves.length')).toBe(2);
    await browser.click('Save profile');
    await browser.wait('profileFixture.avatarSaves.length===3');
    expect(await browser.js('profileFixture.avatarSaves[2].body')).toEqual({
      displayName: 'Avatar fixture saved',
      bio: 'Keep this crop and bio',
      revision: 1,
      action: 'remove',
    });
    expect(await browser.js('profileFixture.avatarSaves[2].keys')).toEqual(['profile']);
    await browser.js('profileFixture.saveAvatar(2)');
    await browser.wait(
      `document.querySelector('${editor} [role=status]')?.textContent==='Profile saved.' && profileFixture.refreshes===2`,
    );
    expect(await browser.js(initial)).toBe('A');
    expect(await browser.js(`!!document.querySelector('${preview} img')`)).toBe(false);
    expect(await browser.js('profileFixture.saves.length')).toBe(0);
  });
});

it('keeps the selection revision through asynchronous decode and rebases the staged crop only after conflict', async () => {
  await withProfileFixture(async (browser) => {
    const remoteBio = 'Bio updated while the image opens';
    const draftName = 'Name typed while the image opens';
    const bio = "document.querySelector('.profile-editor [name=bio]')?.value";
    const preview = "document.querySelector('.profile-editor-preview > .profile-summary img')";
    const expectedCrop = { x: 80, y: 0, size: 160 };
    await browser.click('Open settings');
    await browser.click('My account');
    await browser.wait(bio + "===''");
    await browser.js('profileFixture.holdNextAvatarDecode(); profileFixture.chooseAvatar()');
    await browser.wait("typeof profileFixture.releaseAvatarDecode==='function'");
    await browser.js(
      `profileFixture.changeBioOnOtherDevice(${JSON.stringify(remoteBio)});profileFixture.accountChanged()`,
    );
    await browser.wait(bio + '===' + JSON.stringify(remoteBio));
    expect(await browser.js('profileFixture.ownReads')).toBe(2);
    await replaceField(browser, 'displayName', draftName);
    expect(
      await browser.js("document.querySelector('.profile-editor button[type=submit]').disabled"),
    ).toBe(true);

    await browser.js('profileFixture.releaseAvatarDecode()');
    await browser.wait(preview + "?.src.startsWith('data:')");
    const originalPreview = await browser.js(preview + '.src');
    await browser.click('Save profile');
    await browser.wait('profileFixture.avatarSaves.length===1');
    expect(await browser.js('profileFixture.avatarSaves[0].body')).toEqual({
      displayName: draftName,
      bio: '',
      revision: 0,
      action: 'replace',
      crop: expectedCrop,
    });
    await browser.js('profileFixture.rejectStaleAvatar(0)');
    await browser.wait(
      "document.querySelector('.profile-current-version .profile-bio')?.textContent===" +
        JSON.stringify(remoteBio),
    );
    expect(await browser.js(bio)).toBe(remoteBio);
    expect(
      await browser.js("document.querySelector('.profile-editor [name=displayName]').value"),
    ).toBe(draftName);
    expect(await browser.js(preview + '.src')).toBe(originalPreview);
    expect(await browser.js('profileFixture.avatarSaves.length')).toBe(1);
    expect(await browser.js('profileFixture.refreshes')).toBe(0);

    await browser.click('Save profile');
    await browser.wait('profileFixture.avatarSaves.length===2');
    expect(await browser.js('profileFixture.avatarSaves[1].body')).toEqual({
      displayName: draftName,
      bio: remoteBio,
      revision: 1,
      action: 'replace',
      crop: expectedCrop,
    });
    await browser.js('profileFixture.saveAvatar(1)');
    await browser.wait(
      preview + "?.dataset.loaded==='true' && " + preview + "?.src.endsWith('/avatar?v=2')",
    );
    expect(await browser.js('profileFixture.refreshes')).toBe(1);
    expect(await browser.js('profileFixture.saves.length')).toBe(0);
  });
});

it('preserves a remote bio change when retrying a conflicting local name edit', async () => {
  await withProfileFixture(async (browser) => {
    const draftName = 'Name from this device';
    const remoteBio = 'Bio from another device';
    await browser.click('Open settings');
    await browser.click('My account');
    await browser.wait("document.querySelector('.profile-editor [name=bio]')?.value===''");
    await replaceField(browser, 'displayName', draftName);
    await browser.js(`profileFixture.changeBioOnOtherDevice(${JSON.stringify(remoteBio)})`);
    await browser.click('Save profile');
    await browser.wait('profileFixture.saves.length===1');
    expect(await browser.js('profileFixture.saves[0].body')).toEqual({
      displayName: draftName,
      bio: '',
      revision: 0,
    });
    await browser.js('profileFixture.rejectStaleSave(0)');
    await browser.wait(
      "document.querySelector('.profile-current-version h4')?.textContent==='Current saved profile'",
    );
    expect(await browser.js('profileFixture.ownReads')).toBe(2);
    expect(await browser.js('profileFixture.saves.length')).toBe(1);
    expect(
      await browser.js("document.querySelector('.profile-current-version strong').textContent"),
    ).toBe('Fixture owner');
    expect(
      await browser.js(
        "document.querySelector('.profile-current-version .profile-bio').textContent",
      ),
    ).toBe(remoteBio);
    expect(
      await browser.js("document.querySelector('.profile-editor [name=displayName]').value"),
    ).toBe(draftName);
    expect(await browser.js("document.querySelector('.profile-editor [name=bio]').value")).toBe(
      remoteBio,
    );

    await browser.click('Save profile');
    await browser.wait('profileFixture.saves.length===2');
    expect(await browser.js('profileFixture.saves[1].body')).toEqual({
      displayName: draftName,
      bio: remoteBio,
      revision: 1,
    });
    await browser.js('profileFixture.save(1)');
    await browser.wait(
      "document.querySelector('.profile-editor [role=status]')?.textContent==='Profile saved.'",
    );
    expect(await browser.js("!!document.querySelector('.profile-current-version')")).toBe(false);
    expect(
      await browser.js(
        "document.querySelector('.profile-editor-preview .profile-bio').textContent",
      ),
    ).toBe(remoteBio);
  });
});

it('keeps a long plain-text profile within 360px and restores keyboard focus after a pending close', async () => {
  await withProfileFixture(async (browser) => {
    const card = 'dialog[aria-label="Member profile"]';
    const trigger = "document.querySelector('#profile-trigger')";
    await browser.js(trigger + '.focus()');
    expect(await browser.js('document.activeElement===' + trigger)).toBe(true);
    await pressKey(browser, 'Enter');
    await browser.wait('profileFixture.peerReads.length===1');
    expect(await browser.js("document.activeElement.getAttribute('aria-label')")).toBe(
      'Close profile',
    );
    await pressKey(browser, 'Escape');
    await browser.wait(`!document.querySelector('${card}') && document.activeElement===${trigger}`);
    expect(await browser.js('profileFixture.peerReads[0].signal.aborted')).toBe(true);
    expect(await browser.js('profileFixture.peerEscapes')).toBe(0);

    await pressKey(browser, 'Enter');
    await browser.wait('profileFixture.peerReads.length===2');
    await browser.js(`profileFixture.respondToPeer(1,${JSON.stringify(longBio)},1)`);
    await browser.wait(`!!document.querySelector('${card} .profile-bio')`);
    await browser.js("profileFixture.respondToPeer(0,'Obsolete response',0)");
    expect(await browser.js(`document.querySelector('${card} .profile-bio').textContent`)).toBe(
      longBio,
    );
    expect(
      await browser.js(`(() => {
        const dialog=document.querySelector('${card}');
        const bio=dialog.querySelector('.profile-bio');
        const rect=dialog.getBoundingClientRect();
        return {width:innerWidth,inViewport:rect.left>=0 && rect.right<=innerWidth,
          wraps:bio.scrollWidth<=bio.clientWidth,plainText:bio.childElementCount===0};
      })()`),
    ).toEqual({ width: 360, inViewport: true, wraps: true, plainText: true });
    expect(
      await browser.js(`document.querySelector('${card}').textContent.includes('Edit profile')`),
    ).toBe(false);

    await browser.js('profileFixture.advanceRoster()');
    await browser.wait('profileFixture.peerReads.length===3');
    expect(await browser.js('profileFixture.peerReads[1].signal.aborted')).toBe(true);
    await browser.js("profileFixture.respondToPeer(2,'Updated peer bio',2)");
    await browser.wait(
      `document.querySelector('${card} .profile-bio')?.textContent==='Updated peer bio'`,
    );
    await pressKey(browser, 'Escape');
    await browser.wait(`!document.querySelector('${card}') && document.activeElement===${trigger}`);
  });
});

it('keeps an open profile visible and focused across native fullscreen transitions', async () => {
  await withProfileFixture(async (browser) => {
    const card = 'dialog[aria-label="Member profile"]';
    const trigger = "document.querySelector('#profile-trigger')";
    const fullscreen = "document.querySelector('#fullscreen-target').requestFullscreen()";
    await browser.call('Page.bringToFront');
    const open = async (read: number) => {
      await browser.js(trigger + '.focus()');
      await pressKey(browser, 'Enter');
      await browser.wait(`profileFixture.peerReads.length===${read}`);
      await browser.js(`(() => {
        const dialog=profileFixture.dialog=document.querySelector('${card}');
        dialog.style.backgroundColor='rgb(230,19,172)';
      })()`);
    };
    const check = async (read: number, closeKey: 'Enter' | 'Escape') => {
      await browser.js(`profileFixture.respondToPeer(${read - 1},'Visible profile',1)`);
      await browser.wait(
        `document.querySelector('${card} .profile-bio')?.textContent==='Visible profile'`,
      );
      expect(
        await browser.js(`(() => {
          const dialog=document.querySelector('${card}');
          const close=dialog.querySelector('[aria-label="Close profile"]');
          const rect=close.getBoundingClientRect();
          return {
            sameDialog:dialog===profileFixture.dialog,
            modal:dialog.matches(':modal'),
            focused:document.activeElement===close,
            visible:close.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2)),
          };
        })()`),
      ).toEqual({ sameDialog: true, modal: true, focused: true, visible: true });
      // A covered modal can still win hit testing. Sample the painted dialog padding.
      await browser.js(
        'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))',
      );
      const { data } = await browser.call('Page.captureScreenshot', { format: 'png' });
      expect(
        await browser.js(`(async () => {
          const rect=profileFixture.dialog.getBoundingClientRect();
          const image=new Image();
          image.src=${JSON.stringify(`data:image/png;base64,${data}`)};
          await image.decode();
          const x=Math.floor((rect.x+rect.width/2)*image.width/innerWidth);
          const y=Math.floor((rect.y+8)*image.height/innerHeight);
          const canvas=document.createElement('canvas');
          canvas.width=canvas.height=1;
          const context=canvas.getContext('2d');
          context.drawImage(image,-x,-y);
          return Array.from(context.getImageData(0,0,1,1).data);
        })()`),
      ).toEqual([230, 19, 172, 255]);
      await pressKey(browser, closeKey);
      await browser.wait(
        `!document.querySelector('${card}') && document.activeElement===${trigger}`,
      );
    };

    await open(1);
    await browser.js(fullscreen);
    await browser.wait("document.fullscreenElement?.id==='fullscreen-target'");
    await check(1, 'Enter');
    expect(await browser.js('document.fullscreenElement?.id')).toBe('fullscreen-target');

    await open(2);
    await browser.js('document.exitFullscreen()');
    await browser.wait('document.fullscreenElement===null');
    await check(2, 'Escape');
  });
});
