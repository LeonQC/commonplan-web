// Keep one trailing-edge timer and one in-flight PATCH per record.
// An older response cannot erase a newer draft. A failed PATCH retains the
// unsaved fields and is retried only after another edit or explicit Save.
export function createDebouncedWriter({ delay = 600, onState = () => {},
  setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const records = new Map();
  const valid = (patch) => ['title', 'name'].every(
    (field) => !(field in patch) || patch[field].trim().length > 0,
  );
  function entry(key) {
    if (!records.has(key)) records.set(key, { pending: {}, active: null, timer: null, run: null, immediate: false });
    return records.get(key);
  }
  function cancelTimer(row) {
    if (row.timer !== null) clearTimer(row.timer);
    row.timer = null;
  }
  function arm(key, row) {
    cancelTimer(row);
    if (!valid(row.pending)) {
      onState(key, 'Title required');
      return;
    }
    row.timer = setTimer(() => { row.timer = null; void flush(key); }, delay);
  }
  function schedule(key, patch, write, immediate = false) {
    const row = entry(key);
    row.pending = { ...row.pending, ...patch };
    row.write = write;
    onState(key, 'Unsaved changes');
    if (immediate) return flush(key);
    arm(key, row);
  }
  async function flush(key) {
    const row = records.get(key);
    if (!row) return;
    cancelTimer(row);
    if (row.run) {
      row.immediate = true;
      return row.run;
    }
    if (!Object.keys(row.pending).length || !valid(row.pending)) return;
    const patch = row.pending;
    const write = row.write;
    row.pending = {};
    row.active = patch;
    onState(key, 'Saving…');
    row.run = (async () => {
      let failed = false;
      try {
        await Promise.resolve().then(() => write(patch));
        if (records.get(key) === row) onState(key, Object.keys(row.pending).length ? 'Unsaved changes' : 'Saved');
      } catch (error) {
        failed = true;
        row.pending = { ...patch, ...row.pending };
        if (records.get(key) === row) onState(key, error.status === 409
          ? 'Conflict — reopen or refresh to review' : 'Save failed — retry');
      } finally {
        row.active = null;
        row.run = null;
        const immediate = row.immediate;
        row.immediate = false;
        if (records.get(key) !== row) return;
        if (failed) cancelTimer(row);
        else if (Object.keys(row.pending).length && row.timer === null) {
          if (immediate) void flush(key);
          else arm(key, row);
        }
        else if (!Object.keys(row.pending).length) {
          cancelTimer(row);
          records.delete(key);
        }
      }
    })();
    return row.run;
  }
  return {
    schedule, flush,
    overlay(key) {
      const row = records.get(key);
      return row ? { ...row.active, ...row.pending } : {};
    },
    hasUnsaved() {
      return [...records.values()].some((row) => row.run || Object.keys(row.pending).length);
    },
    clear() {
      for (const row of records.values()) cancelTimer(row);
      records.clear();
    },
  };
}
