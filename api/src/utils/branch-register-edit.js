'use strict';

const conflict = () => ({
  status: false,
  code: 409,
  message: 'Registers have changed. Reload the branch before saving.',
});
const invalid = () => ({
  status: false,
  code: 400,
  message: 'Use a different name for each register, with at least 3 characters.',
});

// Never assign a caller-supplied ID. Keep the original BSON value and any
// register metadata from this branch. Older clients only submit names.
function editRegisters(doc, data, makeId) {
  const rows = doc.register || [];
  const byId = new Map();
  const byName = new Map();
  const tracked = data.register_ids !== undefined || data.register_before !== undefined;
  const ids = data.register_ids;
  const before = data.register_before;
  if (
    tracked &&
    (!Array.isArray(ids) ||
      ids.length !== data.register.length ||
      !Array.isArray(before) ||
      before.length !== rows.length)
  )
    return conflict();

  for (const [i, row] of rows.entries()) {
    const id = String(row?.register_id || '');
    const name = String(row?.register_name || row?.name || row || '').trim();
    if (
      tracked &&
      (!Array.isArray(before[i]) ||
        before[i][0] !== id ||
        before[i][1] !== name ||
        !id ||
        byId.has(id))
    )
      return conflict();
    if (id) byId.set(id, row);
    if (name) byName.set(name, row);
  }

  const names = new Set();
  const used = new Set();
  const register = [];
  for (const [i, value] of data.register.entries()) {
    if (typeof value !== 'string') return invalid();
    const name = value.trim();
    if (!tracked && !name) continue;
    const old = tracked ? byId.get(ids[i]) : byName.get(name);
    if (tracked && ids[i] !== null && !old) return conflict();
    if (
      !name ||
      (tracked && name.length < 3 && name !== old?.register_name) ||
      names.has(name.toLowerCase())
    )
      return invalid();
    names.add(name.toLowerCase());
    if (old?.register_id) {
      const key = String(old.register_id);
      if (used.has(key)) return conflict();
      used.add(key);
      register.push({ ...old, register_name: name });
    } else {
      register.push({ register_id: makeId(), register_name: name });
    }
  }
  // Also detect a competing writer between the read and the update.
  const match = doc.register === undefined ? { $exists: false } : doc.register;
  return { status: true, register, match };
}

module.exports = { editRegisters, conflict };
