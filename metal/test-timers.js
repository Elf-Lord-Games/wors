import assert from 'node:assert/strict';
import test from 'node:test';
import { createTimers } from './runtime-timers.js';

test('due timers run in deadline and registration order, outside scheduling', () => {
  let now = 0;
  const events = [];
  const timers = createTimers(() => now);
  timers.setTimeout(() => events.push('late'), 20);
  timers.setTimeout(() => events.push('first'), 5);
  timers.setTimeout(() => events.push('second'), 5);
  timers.runDue();
  assert.deepEqual(events, []);

  now = 25;
  timers.runDue();
  assert.deepEqual(events, ['first', 'second', 'late']);
});

test('callbacks can cancel a due timer and schedule work for the next dispatch', () => {
  const events = [];
  const timers = createTimers(() => 0);
  timers.setTimeout(() => {
    events.push('first');
    timers.clearTimeout(canceled);
    timers.setTimeout(() => events.push('next'));
  });
  const canceled = timers.setTimeout(() => events.push('canceled'));
  timers.runDue();
  assert.deepEqual(events, ['first']);

  timers.runDue();
  assert.deepEqual(events, ['first', 'next']);
});
