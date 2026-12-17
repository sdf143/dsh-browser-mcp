// Unit tests for pure helpers in browser.js (no browser is launched).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { stateFileName, resolveScreenshotPath, executableCandidates, resolveExecutable } from '../src/browser.js';

test('stateFileName keeps plain ids and never collides on escaped ids', () => {
  assert.equal(stateFileName('default'), 'default.json');
  assert.equal(stateFileName('work-2_x'), 'work-2_x.json');
  const a = stateFileName('a b');
  const b = stateFileName('a_b');
  assert.match(a, /^a_b-[0-9a-f]{8}\.json$/);
  assert.equal(b, 'a_b.json');
  assert.notEqual(a, b);
  assert.equal(stateFileName('../../etc/passwd'), stateFileName('../../etc/passwd'));
  assert.equal(/[/\\]/.test(stateFileName('../../etc/passwd')), false);
  assert.match(stateFileName(''), /^session-[0-9a-f]{8}\.json$/);
  assert.equal(stateFileName('x'.repeat(200)).length <= 60 + 1 + 8 + 5, true);
});

test('resolveScreenshotPath keeps files inside the output directory', () => {
  const dir = path.resolve('out');
  assert.equal(resolveScreenshotPath(dir, 'page.png', 'default'), path.join(dir, 'page.png'));
  assert.equal(resolveScreenshotPath(dir, 'page', 'default'), path.join(dir, 'page.png'));
  assert.equal(resolveScreenshotPath(dir, '../../evil.png', 'default'), path.join(dir, 'evil.png'));
  assert.equal(resolveScreenshotPath(dir, '..\\..\\evil.png', 'default'), path.join(dir, 'evil.png'));
  assert.equal(resolveScreenshotPath(dir, 'C:\\Windows\\System32\\x.png', 'default'), path.join(dir, 'x.png'));
  assert.equal(resolveScreenshotPath(dir, 'a/b/c.png', 'default'), path.join(dir, 'c.png'));
  assert.equal(path.dirname(resolveScreenshotPath(dir, '...', 'default')), dir);
  const auto = resolveScreenshotPath(dir, '', 'my session/1');
  assert.equal(path.dirname(auto), dir);
  assert.match(path.basename(auto), /^shot-my_session_1-.*\.png$/);
  const weird = resolveScreenshotPath(dir, 'a<b>c:d"e|f?g*h.png', 'default');
  assert.equal(path.dirname(weird), dir);
  assert.equal(weird.endsWith('.png'), true);
});

test('executableCandidates covers standard Chrome/Edge installs on every platform', () => {
  const windows = executableCandidates(
    { executablePath: ' D:\\Tools\\chrome.exe ' },
    {
      platform: 'win32',
      homeDir: 'D:\\Home',
      env: {
        ProgramFiles: 'D:\\Apps',
        'ProgramFiles(x86)': 'D:\\Apps32',
        LOCALAPPDATA: 'D:\\Local'
      }
    }
  );
  assert.equal(windows[0], 'D:\\Tools\\chrome.exe');
  assert.ok(windows.includes(path.win32.join('D:\\Apps', 'Google', 'Chrome', 'Application', 'chrome.exe')));
  assert.ok(windows.includes(path.win32.join('D:\\Apps32', 'Microsoft', 'Edge', 'Application', 'msedge.exe')));
  assert.ok(windows.includes(path.win32.join('D:\\Local', 'Google', 'Chrome', 'Application', 'chrome.exe')));
  assert.equal(windows.some((p) => p.startsWith('/')), false);

  const mac = executableCandidates(
    {},
    { platform: 'darwin', homeDir: '/Users/alice', env: {} }
  );
  assert.ok(mac.includes('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'));
  assert.ok(mac.includes('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'));
  assert.ok(mac.includes('/Users/alice/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'));

  const linux = executableCandidates(
    {},
    { platform: 'linux', homeDir: '/home/alice', env: {} }
  );
  assert.ok(linux.includes('/usr/bin/google-chrome'));
  assert.ok(linux.includes('/usr/bin/microsoft-edge-stable'));
  assert.ok(linux.includes('/snap/bin/chromium'));
});

test('resolveExecutable ignores missing configured and Playwright paths', () => {
  const options = {
    platform: 'linux',
    homeDir: '/home/alice',
    env: {},
    bundledExecutablePath: '/not-downloaded/chrome'
  };
  assert.equal(
    resolveExecutable(
      { executablePath: '/missing/chrome' },
      { ...options, existsSync: (p) => p === '/usr/bin/chromium' }
    ),
    '/usr/bin/chromium'
  );
  assert.equal(
    resolveExecutable(
      {},
      { ...options, existsSync: (p) => p === '/not-downloaded/chrome', bundledExecutablePath: '/not-downloaded/chrome' }
    ),
    '/not-downloaded/chrome'
  );
  assert.equal(
    resolveExecutable(
      {},
      { ...options, existsSync: () => false, bundledExecutablePath: '/not-downloaded/chrome' }
    ),
    null
  );
});
