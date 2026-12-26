import { fileURLToPath } from 'node:url';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { testDatabase } from '../db/test-database.js';
import { AuthService } from '../auth/service.js';
import { createApp } from '../app.js';
import { voiceConfig } from './config.js';
import { launch, setup, type Browser } from './browser-harness.js';
const origin = 'http://127.0.0.1:3004',
  config = voiceConfig();
if (!config) throw new Error('Run voice:setup and voice:up.');
const fixture = await testDatabase(),
  auth = new AuthService(fixture.database.pool);
const appOptions = {
  databaseUrl: fixture.url,
  allowedOrigins: [origin],
  rateLimits: false,
  voiceConfig: { ...config, prefix: 'tricord-smoke-' + randomUUID() + '-' },
  staticRoot: fileURLToPath(new URL('../../../web/dist', import.meta.url)),
};
let server = createApp(appOptions);
const artifacts = fileURLToPath(new URL('../../../../artifacts/', import.meta.url));
await mkdir(artifacts, { recursive: true });
const browsers: Browser[] = [];
const received =
  "Promise.all(window.__peers.map(p=>p.getStats())).then(reports=>reports.flatMap(r=>[...r.values()]).filter(s=>s.type==='inbound-rtp'&&s.kind==='audio').reduce((sum,s)=>sum+(s.bytesReceived||0),0))";
try {
  await server.app.listen({ host: '127.0.0.1', port: 3004 });
  const password = randomUUID() + '-Voice';
  const owner = await auth.bootstrap('voice_owner', 'Voice owner', password);
  const member = await auth.register({
    username: 'voice_friend',
    displayName: 'Voice friend',
    password,
  });
  const first = await auth.login({ username: owner.username, password, remember: true }, undefined);
  await auth.changeStatus(first.token, member.id, 'approve');
  const second = await auth.login(
    { username: member.username, password, remember: true },
    undefined,
  );
  const a = await launch();
  browsers.push(a);
  await a.call('Page.addScriptToEvaluateOnNewDocument', {
    source: `window.__noiseGraphs=[];window.__microphoneCaptures=[];
      const originalCapture=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia=async constraints=>{
        const stream=await originalCapture(constraints);
        if (constraints.audio?.deviceId?.exact) window.__microphoneCaptures.push({track:stream.getAudioTracks()[0],constraints});
        return stream;
      };
      window.AudioWorkletNode=class extends AudioWorkletNode {
        constructor(context,name,options){super(context,name,options);this.isRNNoise=name==='rajcord-rnnoise'}
        connect(destination,...options){
          if(this.isRNNoise)window.__noiseGraphs.push({node:this,output:destination.stream.getAudioTracks()[0]});
          return super.connect(destination,...options);
        }
      };
      window.__sending=track=>window.__peers.some(peer=>peer.getSenders().some(sender=>sender.track===track));`,
  });
  const b = await launch();
  browsers.push(b);
  await setup(a, first.token, origin);
  await setup(b, second.token, origin);
  for (const browser of [a, b])
    await browser.wait("document.querySelectorAll('.voice-members li').length===2");
  await a.js(`window.soundEvents=[];window.nativeSoundPlay=HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play=async function(){await window.nativeSoundPlay.call(this);if(this.dataset.appSound)window.soundEvents.push({kind:this.dataset.appSound,at:Date.now()})};document.querySelector('.sound-settings').open=true`);
  await a.click('Enable sounds');
  assert.equal(
    await a.js('window.soundEvents.length'),
    0,
    'Enabling mid-call must not replay the roster',
  );
  await b.js('document.querySelector(\'button[aria-label="Leave voice"]\').click()');
  await a.wait('window.soundEvents.some(e=>e.kind==="leave")');
  await a.wait('Date.now()-window.soundEvents.at(-1).at>=300');
  await b.js(
    `document.querySelector('[aria-label="Close settings"]')?.click();document.querySelector('[data-voice-channel-id]').click()`,
  );
  await a.wait('window.soundEvents.length===2');
  assert.deepEqual(await a.js('window.soundEvents.map(e=>e.kind)'), ['leave', 'join']);
  for (const browser of [a, b]) {
    await browser.wait("document.querySelectorAll('.voice-members li').length===2");
    await browser.js('document.querySelector(\'button[aria-label="Unmute microphone"]\').click()');
  }
  await a.wait('(' + received + ').then(bytes=>bytes>1000)');
  await b.wait('(' + received + ').then(bytes=>bytes>1000)');
  await a.wait(
    'window.__noiseGraphs.length===1 && window.__sending(window.__noiseGraphs[0].output)',
  );
  assert.equal(await a.js('window.__noiseGraphs[0].node.context.sampleRate'), 48000);
  assert.equal(await a.js('window.__noiseGraphs[0].output.getSettings().channelCount'), 1);
  assert.equal(
    await a.js('window.__microphoneCaptures[0].track.getSettings().noiseSuppression'),
    false,
  );
  await a.js("document.querySelector('.profile-settings').click()");
  await a.click('Voice & audio');
  await a.wait(
    "document.querySelector('.voice-processing').textContent.includes('Applied: RNNoise')",
  );
  await a.js("window.__noiseGraphs[0].node.dispatchEvent(new Event('processorerror'))");
  await a.wait(`window.__microphoneCaptures.length===2 && window.__sending(window.__microphoneCaptures[1].track) &&
    window.__microphoneCaptures[0].track.readyState==='ended' && window.__noiseGraphs[0].output.readyState==='ended' &&
    window.__noiseGraphs[0].node.context.state==='closed' && document.querySelector('.voice-processing').textContent.includes('Browser fallback')`);
  assert.equal(
    await a.js('window.__microphoneCaptures[1].track.getSettings().noiseSuppression'),
    true,
  );
  assert.equal(await a.js('window.__microphoneCaptures[1].track.enabled'), true);
  // This steady tone is only a stimulus for the independent playback-gain checks below.
  await a.js(`Array.from(document.querySelectorAll('.voice-processing-option')).find(label=>
    label.textContent.includes('Noise suppression')).querySelector('input').click()`);
  await a.wait(
    'window.__microphoneCaptures.length===3 && window.__sending(window.__microphoneCaptures[2].track)',
  );
  assert.equal(
    await a.js('window.__microphoneCaptures[2].track.getSettings().noiseSuppression'),
    false,
  );
  assert.equal(await a.js('window.__noiseGraphs.length'), 1);
  assert.equal(
    await a.js(
      'new Set(window.__microphoneCaptures.map(c=>c.constraints.audio.deviceId.exact)).size',
    ),
    1,
  );
  await a.js('document.querySelector(\'[aria-label="Close settings"]\').click()');
  assert.ok(
    (await server.voice!.media.listParticipants([...server.voice!.leases.values()][0]!.room)).every(
      (p) => p.tracks.every((t) => t.source === 2),
    ),
  );
  const openOwnerVolume = () =>
    b.js(`[...document.querySelectorAll('.voice-member')].find(button =>
    button.querySelector('.truncate')?.textContent?.startsWith('Voice owner')).click()`);
  await openOwnerVolume();
  await b.wait("!!document.querySelector('.voice-participant-popup input')");
  await b.js(
    "(()=>{const slider=document.querySelector('.voice-participant-popup input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(slider,'0.25');slider.dispatchEvent(new Event('input',{bubbles:true}));slider.dispatchEvent(new Event('change',{bubbles:true}));})()",
  );
  assert.equal(
    await a.js(`(async () => {
      const me = await fetch('/api/auth/me').then(response => response.json());
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 256;
      const context = canvas.getContext('2d');
      context.fillStyle = '#3a637e';
      context.fillRect(0, 0, canvas.width, canvas.height);
      const png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      const form = new FormData();
      form.set('profile', JSON.stringify({
        displayName: 'Voice owner renamed', bio: '', revision: 0, action: 'replace',
        crop: { x: 0, y: 0, size: 256 },
      }));
      form.set('image', png, 'voice-avatar.png');
      return (await fetch('/api/account/profile/avatar', {
        method: 'POST',
        headers: { 'X-CSRF-Token': me.csrfToken },
        body: form,
      })).status;
    })()`),
    200,
  );
  await b.wait(`document.querySelector('.voice-participant-popup strong')?.textContent==='Voice owner renamed' &&
    document.querySelector('.voice-participant-popup input')?.value==='0.25' &&
    [...document.querySelectorAll('.voice-member')].some(button =>
      button.querySelector('.truncate')?.textContent==='Voice owner renamed' &&
      button.querySelector('.profile-avatar-image')?.dataset.loaded==='true')`);
  const openOutputSettings = async () => {
    await b.js("document.querySelector('.profile-settings').click()");
    await b.click('Voice & audio');
    await b.wait('!!document.querySelector(\'[aria-label="Voice output volume"]\')');
  };
  await b.js('document.querySelector(\'[aria-label="Close user volume"]\').click()');
  await openOutputSettings();
  const capturesBeforeBoost = await b.js('window.__captureCount');
  const selectedSpeaker = await b.js(
    'document.querySelector(\'select[aria-label="Voice speakers"]\').value',
  );
  await b.js(`window.__NativeAudioContext=AudioContext;window.__voiceContexts=[];
    window.AudioContext=class extends window.__NativeAudioContext {
      constructor(...args){super(...args);window.__voiceContexts.push(this)}
      createMediaStreamSource(stream){window.__voiceRaw=stream;return super.createMediaStreamSource(stream)}
      createMediaStreamDestination(){const node=super.createMediaStreamDestination();window.__voiceProcessed=node.stream;window.__gainContext=this;return node}
    }`);
  const master = async (value: number) => {
    await b.js(`(()=>{const s=document.querySelector('input[aria-label="Voice output volume"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(s,'${value}');
      s.dispatchEvent(new Event('input',{bubbles:true}));s.dispatchEvent(new Event('change',{bubbles:true}))})()`);
    await b.wait(
      `document.querySelector('.voice-output-volume output').textContent==='${Math.round(value * 100)}%'`,
    );
  };
  assert.equal(
    await b.js('document.querySelector(\'input[aria-label="Voice output volume"]\').max'),
    '2',
  );
  assert.equal(
    await b.js('document.querySelector(\'input[aria-label="Voice output volume"]\').value'),
    '1',
  );
  await master(2);
  await b.wait(
    "!!window.__voiceProcessed&&[...document.querySelectorAll('audio[data-voice-audio]')].some(e=>e.srcObject===window.__voiceProcessed&&!e.paused&&!e.muted)",
  );
  await b.js(`window.__voiceAnalyzers=[window.__voiceRaw,window.__voiceProcessed].map(stream=>{
    const context=window.__voiceContexts[0],analyser=context.createAnalyser();analyser.fftSize=2048;
    window.__NativeAudioContext.prototype.createMediaStreamSource.call(context,stream).connect(analyser);return analyser;
  });window.__voiceLevels=()=>window.__voiceAnalyzers.map(a=>{const samples=new Float32Array(a.fftSize);
    a.getFloatTimeDomainData(samples);return Math.sqrt(samples.reduce((sum,v)=>sum+v*v,0)/samples.length)});
    window.__voiceMeasure=async()=>{const energy=[0,0];for(let i=0;i<100;i++){
      window.__voiceLevels().forEach((level,index)=>energy[index]+=level*level);
      await new Promise(resolve=>setTimeout(resolve,10));
    }return energy.map(sum=>Math.sqrt(sum/100))}`);
  await b.wait('window.__voiceLevels().every(level=>level>0.001)');
  const amplification = (await b.js('window.__voiceMeasure()')) as number[];
  const ratio = amplification[1]! / amplification[0]!;
  assert.ok(ratio > 1.8 && ratio < 2.2, '200% must double received voice PCM amplitude: ' + ratio);
  assert.equal(await b.js("document.querySelector('audio[data-voice-audio]').volume"), 0.25);
  assert.equal(
    await b.js("document.querySelector('audio[data-voice-audio]').sinkId"),
    selectedSpeaker,
  );
  const boostScreenshot = await b.call('Page.captureScreenshot', { format: 'png' });
  await writeFile(
    path.join(artifacts, 'voice-output-volume.png'),
    Buffer.from(boostScreenshot.data as string, 'base64'),
  );
  await master(0);
  await b.wait('window.__voiceLevels()[1]<0.00001');
  const silent = (await b.js('window.__voiceMeasure()')) as number[];
  assert.ok(
    silent[0]! > 0.001 && silent[1]! < 0.00001,
    '0% must silence a non-silent incoming voice stream',
  );
  await master(1);
  await b.wait('window.__voiceLevels()[1]>0.001');
  const unity = (await b.js('window.__voiceMeasure()')) as number[];
  assert.ok(
    Math.abs(unity[1]! / unity[0]! - 1) < 0.1,
    '100% must restore unity gain: ' + JSON.stringify(unity),
  );
  await master(2);
  assert.equal(
    await b.js('window.__captureCount'),
    capturesBeforeBoost,
    'Output volume must not open a microphone',
  );
  await b.js('document.querySelector(\'[aria-label="Close settings"]\').click()');
  await b.js('document.querySelector(\'.profile-audio-controls [aria-label="Deafen"]\').click()');
  await b.wait(
    "[...document.querySelectorAll('audio[data-voice-audio]')].every(e=>e.paused&&e.muted)",
  );
  await openOutputSettings();
  await master(1.5);
  assert.equal(
    await b.js(
      "[...document.querySelectorAll('audio[data-voice-audio]')].every(e=>e.paused&&e.muted)",
    ),
    true,
  );
  await b.js('document.querySelector(\'[aria-label="Close settings"]\').click()');
  await b.js(
    'document.querySelector(\'.profile-audio-controls [aria-label="Enable audio"]\').click()',
  );
  await b.wait(
    "[...document.querySelectorAll('audio[data-voice-audio]')].some(e=>!e.paused&&!e.muted)",
  );

  await a.js('document.querySelector(\'button[aria-label="Mute microphone"]\').click()');
  await b.wait(
    "[...document.querySelectorAll('.voice-member')].some(button=>button.textContent.includes('Voice owner') && button.querySelector('[aria-label=Muted]'))",
  );
  await a.js('document.querySelector(\'.profile-audio-controls [aria-label="Deafen"]\').click()');
  await a.wait("[...document.querySelectorAll('audio[data-voice-audio]')].every(e=>e.paused)");
  await a.js(
    'document.querySelector(\'.profile-audio-controls [aria-label="Enable audio"]\').click()',
  );
  const opened = await a.js('window.__voiceOpens');
  const cuesBeforeReconnect = await a.js('window.soundEvents.length');
  const lease = server.voice!.leases.get(owner.id)!;
  lease.close?.();
  await a.wait('window.__voiceOpens>' + opened);
  await a.wait("document.querySelector('[data-voice-status]')?.dataset.voiceStatus==='connected'");
  await a.wait("document.querySelectorAll('.voice-members li').length===2");
  assert.equal(
    await a.js('window.soundEvents.length'),
    cuesBeforeReconnect,
    'Reconnect must not replay join cues',
  );
  assert.equal(
    await a.js(
      "document.querySelector('button[aria-label=\"Unmute microphone\"]')?.getAttribute('aria-pressed')",
    ),
    'true',
  );

  await b.js(
    'window.__boostedBeforeRestart=window.__voiceProcessed.getTracks()[0];window.__gainContextBeforeRestart=window.__gainContext',
  );
  const oldReservation = server.voice!.leases.get(owner.id)!.id;
  await server.app.close();
  server = createApp(appOptions);
  await server.app.listen({ host: '127.0.0.1', port: 3004 });
  for (let attempt = 0; attempt < 200 && server.voice!.leases.size !== 2; attempt++)
    await delay(100);
  assert.equal(server.voice!.leases.size, 2, 'Both clients must recover after API restart');
  assert.notEqual(server.voice!.leases.get(owner.id)!.id, oldReservation);
  await a.wait("document.querySelector('[data-voice-status]')?.dataset.voiceStatus==='connected'");
  await b.wait("document.querySelector('[data-voice-status]')?.dataset.voiceStatus==='connected'");
  await b.wait("document.querySelectorAll('.voice-members li').length===2");
  await openOwnerVolume();
  await b.wait("!!document.querySelector('.voice-participant-popup input')");
  await b.js(
    "(()=>{const slider=document.querySelector('.voice-participant-popup input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(slider,'0.25');slider.dispatchEvent(new Event('input',{bubbles:true}));slider.dispatchEvent(new Event('change',{bubbles:true}));})()",
  );
  await b.wait(
    "[...document.querySelectorAll('audio[data-voice-audio]')].some(e=>e.volume===0.25)",
  );
  await b.js('document.querySelector(\'[aria-label="Close user volume"]\').click()');
  await openOutputSettings();
  assert.equal(
    await b.js('document.querySelector(\'input[aria-label="Voice output volume"]\').value'),
    '1.5',
    'API restart must preserve the master output setting',
  );
  await b.wait(
    "window.__boostedBeforeRestart.readyState==='ended'&&window.__voiceProcessed.getTracks()[0].readyState==='live'&&window.__gainContext===window.__gainContextBeforeRestart",
  );

  await a.js("document.querySelector('.profile-settings').click()");
  await a.click('Voice & audio');
  await a.wait('!!document.querySelector(\'[aria-label="Voice microphone"]\')');
  const selectedInput = await a.js(
    'document.querySelector(\'select[aria-label="Voice microphone"]\').value',
  );
  const selectedOutput = await a.js(
    'document.querySelector(\'select[aria-label="Voice speakers"]\').value',
  );
  const beforeHotPlug = await a.js('window.__captureCount');
  await a.js(
    "window.__enumerate=navigator.mediaDevices.enumerateDevices.bind(navigator.mediaDevices);navigator.mediaDevices.enumerateDevices=async()=>[...(await window.__enumerate()),{kind:'audioinput',deviceId:'synthetic-usb',label:'Synthetic USB microphone'}];navigator.mediaDevices.dispatchEvent(new Event('devicechange'))",
  );
  await a.wait(
    '!!document.querySelector(\'select[aria-label="Voice microphone"] option[value=synthetic-usb]\')',
  );
  assert.equal(
    await a.js('document.querySelector(\'select[aria-label="Voice microphone"]\').value'),
    selectedInput,
  );
  assert.equal(await a.js('window.__captureCount'), beforeHotPlug);
  await a.js(
    "navigator.mediaDevices.enumerateDevices=window.__enumerate;navigator.mediaDevices.dispatchEvent(new Event('devicechange'))",
  );
  await a.wait(
    '!document.querySelector(\'select[aria-label="Voice microphone"] option[value=synthetic-usb]\')',
  );

  // Simulate a missing exact input. No default capture is allowed.
  const captures = await a.js('window.__captureCount');
  await a.js(
    "navigator.mediaDevices.enumerateDevices=async()=> (await window.__enumerate()).filter(d=>d.kind!=='audioinput');navigator.mediaDevices.dispatchEvent(new Event('devicechange'))",
  );
  await a.wait("document.body.innerText.includes('microphone is missing')");
  await delay(300);
  assert.equal(await a.js('window.__captureCount'), captures);
  assert.equal(await a.js("window.__captures.every(t=>t.readyState==='ended')"), true);
  assert.equal(
    await a.js('document.querySelector(\'select[aria-label="Voice microphone"]\').value'),
    '',
  );
  await a.js('navigator.mediaDevices.enumerateDevices=window.__enumerate');

  await a.js(
    "navigator.mediaDevices.enumerateDevices=async()=> (await window.__enumerate()).filter(d=>d.kind!=='audiooutput');navigator.mediaDevices.dispatchEvent(new Event('devicechange'))",
  );
  await a.wait("document.body.innerText.includes('speakers are missing')");
  assert.equal(
    await a.js(
      "[...document.querySelectorAll('audio[data-voice-audio]')].every(e=>e.paused&&e.muted)",
    ),
    true,
  );
  await a.js(
    "navigator.mediaDevices.enumerateDevices=window.__enumerate;navigator.mediaDevices.dispatchEvent(new Event('devicechange'))",
  );
  await a.wait(
    "document.querySelector('[data-audio-devices-status]')?.dataset.audioDevicesStatus==='ready'",
  );
  assert.equal(
    await a.js('document.querySelector(\'select[aria-label="Voice microphone"]\').value'),
    '',
  );
  assert.equal(
    await a.js('document.querySelector(\'select[aria-label="Voice speakers"]\').value'),
    '',
  );
  for (const [label, id] of [
    ['Voice microphone', selectedInput],
    ['Voice speakers', selectedOutput],
  ]) {
    await a.js(
      "(()=>{const s=document.querySelector('select[aria-label=" +
        JSON.stringify(label) +
        "]');s.value=" +
        JSON.stringify(id) +
        ";s.dispatchEvent(new Event('change',{bubbles:true}))})()",
    );
  }
  await a.wait("document.querySelector('select[aria-label=\"Voice microphone\"]').value!==''");
  assert.equal(
    await a.js(
      "document.querySelector('button[aria-label=\"Unmute microphone\"]').getAttribute('aria-pressed')",
    ),
    'true',
  );
  assert.equal(
    await a.js(
      "document.querySelector('.profile-audio-controls [aria-label=\"Deafen\"]').getAttribute('aria-pressed')",
    ),
    'false',
  );

  const shot = await b.call('Page.captureScreenshot', { format: 'png' });
  await writeFile(
    path.join(artifacts, 'voice-browser.png'),
    Buffer.from(String(shot.data), 'base64'),
  );
  const previousLease = server.voice!.leases.get(owner.id)!;
  previousLease.expires = 0;
  await server.voice!.reconcile();
  await a.wait(
    "document.querySelector('[data-voice-status]')?.dataset.voiceStatus==='reconnecting'",
  );
  await a.wait("document.querySelector('[data-voice-status]')?.dataset.voiceStatus==='connected'");
  assert.notEqual(server.voice!.leases.get(owner.id)?.id, previousLease.id);
  const stale = server.voice!.leases.get(member.id)!.id;
  await auth.changeStatus(first.token, member.id, 'suspend');
  await server.voice!.reconcile();
  await b.wait("document.querySelectorAll('audio[data-voice-audio]').length===0");
  await b.wait(
    "window.__gainContext.state==='closed'&&window.__voiceProcessed.getTracks().every(track=>track.readyState==='ended')",
  );
  await assert.rejects(server.voice!.authorize(second.token, stale));
  await a.js('document.querySelector(\'button[aria-label="Leave voice"]\').click()');
  await a.wait("!document.querySelector('[data-voice-status]')");
  await delay(500);
  assert.equal(server.voice!.leases.size, 0);
  const checks = [
    'two isolated approved sessions',
    'automatic granted-permission inventory without capture or selection',
    'hot-plug updates device choices without capture or changing selection',
    'explicit same-device recovery after simulated unplug/replug preserves mute/deafen',
    'explicit input/output selection',
    'both join muted',
    'bidirectional received audio bytes',
    'production RNNoise worklet sends a 48 kHz mono derived track with Chromium suppression disabled',
    'processor failure falls back once to Chromium on the exact microphone and releases its graph',
    'switching suppression off publishes the direct capture with browser suppression off',
    'microphone-only media grants',
    'remote mute state',
    'deafen stops playback',
    'signaling reconnect',
    'mute preserved on recovery',
    'missing input never selects fallback',
    'suspension removes media',
    'revoked credential rejected',
    'manual leave stops recovery',
    'expired reservation recovers with live authentication',
    'both clients recover after API restart',
    'participant volume changes playback',
    'live profile name and avatar changes preserve participant volume',
    'master voice output defaults to 100% and doubles received PCM at 200%',
    'master zero silences and 100% restores unity gain',
    'boost preserves exact speakers, participant attenuation and capture count',
    'deafen remains effective while changing boosted volume',
    'reconnect preserves master gain and replaces derived tracks',
    'revocation closes gain contexts and stops derived tracks',
    'missing output mutes playback without fallback',
    'opt-in mid-call produces no historical cues',
    'real peer leave/rejoin plays distinct sound cues',
    'signaling reconnect does not replay membership sounds',
  ];
  await writeFile(
    path.join(artifacts, 'voice-browser.json'),
    JSON.stringify(
      { passed: true, amplificationRatio: ratio, unityRatio: unity[1]! / unity[0]!, checks },
      null,
      2,
    ),
  );
  console.log(
    'PASS: ' +
      checks.length +
      ' real browser voice checks with synthetic audio through local LiveKit.',
  );
} finally {
  for (const browser of browsers) await browser.close();
  await server.app.close();
  for (const room of await server.voice!.media.listRooms())
    if (room.name.startsWith(server.voice!.prefix)) await server.voice!.media.deleteRoom(room.name);
  await fixture.cleanup();
}
