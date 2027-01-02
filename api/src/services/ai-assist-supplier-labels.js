'use strict';

module.exports = function supplierLabels(groups) {
  const labels = new Map();
  // Distinguish supplier accounts sharing a display name without exposing contact data.
  const names = new Map();
  for (const name of groups.values()) names.set(name, (names.get(name) || 0) + 1);
  const used = new Set(),
    suffixes = new Set(),
    collisions = new Set();
  for (const id of groups.keys()) {
    const suffix = id.slice(-6);
    if (suffixes.has(suffix)) collisions.add(suffix);
    suffixes.add(suffix);
  }
  for (const [id, name] of groups) {
    const suffix = id.slice(-6);
    const code = collisions.has(suffix)
      ? require('crypto').createHash('sha256').update(id).digest('hex').slice(0, 8)
      : suffix;
    const label = names.get(name) > 1 ? name + ' · ' + code : name;
    let unique = label;
    let n = 2;
    while (used.has(unique)) unique = label + ' (' + n++ + ')';
    used.add(unique);
    labels.set(id, unique);
  }
  return labels;
};
