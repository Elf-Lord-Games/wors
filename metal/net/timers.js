// setTimeout and clearTimeout over any millisecond clock. The kernel's event
// loop calls run() and sleeps until next(); tests drive a fake clock.

export function createTimers(now) {
  const pending = new Map();
  let nextId = 1;

  return {
    now,
    setTimeout(fn, ms = 0) {
      const id = nextId++;
      pending.set(id, { at: now() + Math.max(0, Number(ms) || 0), fn });
      return id;
    },
    clearTimeout(id) {
      pending.delete(id);
    },
    /** Run every timer that is due, oldest first. Returns how many ran. */
    run() {
      let ran = 0;
      for (;;) {
        const t = now();
        let due = null;
        for (const [id, timer] of pending) {
          if (timer.at <= t && (due === null || timer.at < pending.get(due).at)) due = id;
        }
        if (due === null) return ran;
        const { fn } = pending.get(due);
        pending.delete(due);
        ran++;
        fn();
      }
    },
    /** Milliseconds until the next timer, or -1 if there is none. */
    next() {
      let at = Infinity;
      for (const timer of pending.values()) at = Math.min(at, timer.at);
      return at === Infinity ? -1 : Math.max(0, at - now());
    },
    get size() {
      return pending.size;
    },
  };
}
