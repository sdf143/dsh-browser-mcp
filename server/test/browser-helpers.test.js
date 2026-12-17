// Unit tests for pure helpers in browser.js (no browser is launched).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { stateFileName, resolveScreenshotPath } from '../src/browser.js';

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
