import assert from 'node:assert/strict';
import test from 'node:test';
import { createDebouncedWriter } from '../src/debounced-writer.js';

function harness() {
  let next = 0;
  const timers = new Map();
  const states = [];
  const writer = createDebouncedWriter({
    setTimer: (callback) => { const id = ++next; timers.set(id, callback); return id; },
    clearTimer: (id) => timers.delete(id),
    onState: (key, state) => states.push([key, state]),
  });
  async function tick() {
    const callbacks = [...timers.values()];
    timers.clear();
    callbacks.forEach((callback) => callback());
    await new Promise((resolve) => setImmediate(resolve));
  }
  return { writer, timers, states, tick };
}

test('multiple keystrokes collapse into one patch; explicit Save flushes immediately', async () => {
  const { writer, timers, tick } = harness();
  const calls = [];
  const write = async (patch) => calls.push(patch);
  writer.schedule('issue:a', { title: 'T' }, write);
  writer.schedule('issue:a', { title: 'Title' }, write);
  writer.schedule('issue:a', { description: 'Context' }, write);
  assert.equal(timers.size, 1);
  assert.deepEqual(calls, []);
  await tick();
  assert.deepEqual(calls, [{ title: 'Title', description: 'Context' }]);
  writer.schedule('issue:a', { title: 'Final' }, write);
  await writer.flush('issue:a');
  await tick();
  assert.equal(calls.length, 2);
  assert.equal(writer.hasUnsaved(), false);
});

test('new edits survive in-flight writes and never run concurrently for one record', async () => {
  const { writer, tick } = harness();
  const calls = [];
  let release;
  const write = (patch) => { calls.push(patch); return new Promise((resolve) => { release = resolve; }); };
  writer.schedule('issue:a', { title: 'first' }, write);
  await tick();
  writer.schedule('issue:a', { title: 'newest' }, write);
  await tick();
  assert.equal(calls.length, 1);
  assert.deepEqual(writer.overlay('issue:a'), { title: 'newest' });
  release();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 2);
  release();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(writer.hasUnsaved(), false);
});

test('failure keeps the latest unsaved fields, distinct entities do not merge', async () => {
  const { writer, tick } = harness();
  const calls = [];
  writer.schedule('issue:a', { description: 'unsaved' }, async () => { throw new Error('offline'); });
  writer.schedule('issue:b', { description: 'different' }, async (patch) => calls.push(patch));
  await tick();
  assert.deepEqual(writer.overlay('issue:a'), { description: 'unsaved' });
  assert.deepEqual(calls, [{ description: 'different' }]);
  writer.schedule('issue:a', { description: 'retry' }, async (patch) => calls.push(patch));
  await writer.flush('issue:a');
  assert.deepEqual(calls[1], { description: 'retry' });
});
