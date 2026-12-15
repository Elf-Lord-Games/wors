// Timer policy stays in JavaScript. The kernel supplies monotonic time and
// pumps due work after waking, with no JavaScript execution in an interrupt.
export function createTimers(now) {
  const waiting = new Map();
  let nextId = 1;

  return {
    setTimeout(callback, ms = 0) {
      if (typeof callback !== 'function') throw new TypeError('Expected a timer callback');
      const delay = Number(ms);
      const id = nextId++;
      const deadline = now() + (Number.isFinite(delay) ? Math.max(0, delay) : 0);
      waiting.set(id, { callback, deadline });
      return id;
    },

    clearTimeout(id) {
      waiting.delete(id);
    },

    runDue() {
      const time = now();
      const due = [...waiting.entries()]
        .filter(([, timer]) => timer.deadline <= time)
        .sort(([a, first], [b, second]) => first.deadline - second.deadline || a - b);
      for (const [id, timer] of due) {
        if (waiting.delete(id)) timer.callback();
      }
    },
  };
}
