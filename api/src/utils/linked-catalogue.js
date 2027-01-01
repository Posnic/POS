'use strict';

const key = (v) =>
  String(v ?? '')
    .trim()
    .normalize('NFC')
    .toLowerCase();
const parentOf = (item) => item.variant_catalog_parent || item.recoveredParent;

// A tombstone remains the authority for its parent identity. Attach a read-only
// view to a deterministic live anchor, never copy stock, prices or history.
// These transient properties are absent from the repository write projection.
function catalogue(documents, branchId) {
  const items = [],
    retired = [];
  const families = new Map(),
    identities = new Map(),
    counts = new Map();
  for (const item of documents) {
    const gid = String(item.variant_group_id || '');
    const deleted = [1, '1', true].includes(item.del_status) || item.is_deleted === true;
    if (deleted) retired.push(item);
    else {
      items.push(item);
      if (gid) {
        if (!families.has(gid)) families.set(gid, []);
        families.get(gid).push(item);
      }
    }
    if (!item.variant_catalog_parent) continue;
    const sku = key(item.variant_catalog_parent.sku);
    counts.set(sku, (counts.get(sku) || 0) + 1);
    identities.set(gid, identities.has(gid) ? null : item);
  }
  for (const [gid, members] of families) {
    const source = identities.get(gid);
    if (source === undefined && !members.some((i) => i.variant_generated_sku)) continue;
    const sku = key(source?.variant_catalog_parent?.sku);
    const local = (i) => String(i.branch_id) === String(branchId) && !(i.branch_access?.length > 1);
    if (!sku || counts.get(sku) !== 1 || !local(source) || !members.every(local)) {
      for (const member of members) member.unresolvedParent = true;
      continue;
    }
    if (!members.includes(source)) {
      members[0].recoveredParent = source.variant_catalog_parent;
      source.recovered = true;
    }
  }
  return { items, retired };
}

module.exports = { catalogue, parentOf };
