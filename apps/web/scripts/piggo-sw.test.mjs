import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

test('a click on a due notification opens Hoy without navigating an open tab', async () => {
  const listeners = new Map();
  const scope = 'https://piggo.example/';
  const opened = [];
  const self = {
    registration: { scope },
    addEventListener: (type, handler) => listeners.set(type, handler),
    clients: { openWindow: async (url) => { opened.push(url); } },
  };
  runInNewContext(readFileSync(new URL('../public/piggo-sw.js', import.meta.url), 'utf8'), { self, URL });
  let closed = false;
  let pending;
  listeners.get('notificationclick')({
    notification: { tag: 'piggo-due', close: () => { closed = true; } },
    waitUntil: (operation) => { pending = operation; },
  });
  await pending;
  assert.equal(closed, true);
  assert.deepEqual(opened, ['https://piggo.example/?vista=hoy']);
});
