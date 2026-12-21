// Run with Electron. Native playback is simulated, so a test never touches an active session.
const { app, BrowserWindow } = require('electron');
const { EventEmitter, once } = require('node:events');
const { PassThrough } = require('node:stream');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { setTimeout: delay } = require('node:timers/promises');

const root = path.resolve(__dirname, '..');
const testProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'tempo-spotify-test-'));
app.setPath('userData', testProfile);
app.setAppPath(root);
app.on('window-all-closed', () => {});
fs.writeFileSync(path.join(testProfile, 'config.json'), JSON.stringify({
  options: { lastMode: 'legacy', appIcon: 'legacy', spotifyAdBlockSyncRev: 7, spotifyHideUpgrade: false },
  url: 'https://example.invalid/',
}));

async function test() {
  const { setupSpotify } = require('../dist/tempo-spotify.js');
  const config = require('../dist/config.js');
  assert.equal(config.options.appIcon, 'auto');
  assert.equal(config.options.spotifyHideUpgrade, false);
  config.save();
  assert(!fs.readFileSync(path.join(testProfile, 'spotify-desktop.json'), 'utf8').includes('legacy'));

  let installed = false;
  let store = false;
  const exists = fs.existsSync;
  fs.existsSync = file => {
    if (/Spotify\.exe$/i.test(file)) return /WindowsApps/i.test(file) ? store : installed;
    if (path.basename(file) === 'Packages') return false;
    return exists(file);
  };
  const spawned = [];
  cp.spawn = (exe, args) => {
    assert.equal(path.basename(exe), 'SpotifyHost.exe');
    assert.deepEqual(args.slice(3), ['1', '1', '0', '7', '1']);
    const host = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    });
    host.stdin.on('data', chunk => {
      if (chunk.toString() === 'close\n') setImmediate(() => host.emit('close', 0));
    });
    spawned.push(host);
    return host;
  };

  const win = new BrowserWindow({
    show: false, webPreferences: {
      preload: path.join(root, 'dist/preload.js'), sandbox: true, contextIsolation: true,
      partition: 'tempo-spotify-test',
    },
  });
  const wc = win.webContents;
  const loaded = once(wc, 'did-finish-load');
  const run = script => wc.executeJavaScript(script);
  const state = () => run('window.tempoSpotifyControls.getState().then(s=>s.status)');
  const retry = () => run("document.getElementById('btn-retry').click()");
  const expectStatus = async value => {
    for (let i=0; i<50; i++) {
      if ((await state()) === value) return;
      await delay(20);
    }
    assert.equal(await state(), value);
  };
  setupSpotify(win);
  await loaded;
  const url = wc.getURL();
  assert.match(url, /^file:.*spotify-backdrop\.html\?titlebar=1$/);
  await expectStatus('missing');
  assert.equal(spawned.length, 0);
  store = true;
  await retry();
  await expectStatus('store');
  installed = true;
  await retry();
  await expectStatus('loading');
  assert.equal(spawned.length, 1);
  spawned[0].stdout.write('native:updating\r\n');
  await expectStatus('updating');
  spawned[0].stdout.write('native:ready\n');
  await expectStatus('ready');
  spawned[0].emit('close', 0);
  await expectStatus('stopped');
  assert(await run("document.querySelector('#btn-download').hidden && document.querySelector('#btn-retry').textContent === 'Spustit Spotify'"));
  await retry();
  await expectStatus('loading');
  spawned[1].stdout.write('native:error\n');
  await expectStatus('error');
  await retry();
  for (let i=0; i<50 && spawned.length<3; i++) await delay(20);
  assert.equal(spawned.length, 3);
  spawned[2].emit('close', 1);
  await expectStatus('error');
  assert.equal(wc.getURL(), url);
  win.destroy();
  console.log('PASS profile import, local page, missing, store, retry, loading, update, ready, exit, error');
}

app.whenReady().then(test).then(() => app.exit(0)).catch(e => {
  console.error(e);
  app.exit(1);
});
