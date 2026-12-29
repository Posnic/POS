// Disabled by default. The caller supplies an installation-local vault and trusted role resolver.
const { randomUUID: id } = require('node:crypto');
const { validate, sources, check } = require('./contract.cjs');
const legacy = ['usage', 'hardware', 'crash'];
const group = (k) => (k === 'performance' ? 'hardware' : k);
function reporter(vault, profile, authorized, enabled = false, version = 1) {
  const profileContract = require('./profile.cjs');
  const categories = version === 2 ? profileContract.categories : legacy;
  const s = vault.profiles.get(profile) ?? {
    grants: {},
    pending: {},
    revokes: [],
    next: 0,
    failures: 0,
  };
  check(!s.receipt || s.receipt.version === version);
  vault.profiles.set(profile, s);
  function decide(selected, source, now) {
    check(
      enabled &&
        Number.isSafeInteger(now) &&
        now >= 0 &&
        authorized(profile) &&
        ['assist', 'future', 'settings'].includes(source) &&
        selected.every((k) => categories.includes(k)),
    );
    if (s.receipt && source !== 'settings') return;
    s.receipt = { version, at: now, source, selected: [...selected] };
    for (const k of categories) {
      if (selected.includes(k)) {
        vault.root ??= id();
        s.scope ??= id();
        s.grants[k] ??= { request: id(), source, since: now, version };
      } else if (s.grants[k]) {
        if (s.grants[k].attempted) s.revokes.push(s.grants[k].request);
        delete s.grants[k];
        for (const key of Object.keys(s.pending))
          if (group(s.pending[key].category) === k) {
            delete s.pending[key];
            delete s.sent?.[key];
          }
        if (k === 'hardware') delete s.snapshot;
      }
    }
    if (!selected.length) {
      s.next = 0;
      delete s.scope;
      if (![...vault.profiles.values()].some((a) => a.scope)) delete vault.root;
    }
  }
  function sample(category, read, day) {
    if (!enabled || !categories.includes(group(category)) || !s.grants[group(category)]) return;
    if (day < Math.floor(s.grants[group(category)].since / 86400000)) return;
    const key = category + day,
      prev = s.pending[key];
    const x = (version === 2 ? profileContract.validateProfile : validate)({
      v: version,
      day,
      category,
      event_source: version === 2 ? 'profile' : sources[category],
      batch: id(),
      revision: (prev?.revision || 0) + 1,
      data: structuredClone(read(prev ? structuredClone(prev.data) : undefined)),
    });
    if (version === 2 && prev && JSON.stringify(prev.data) === JSON.stringify(x.data)) return;
    if (category === 'hardware') {
      const fingerprint = JSON.stringify(x.data, (_, v) => {
        if (Array.isArray(v))
          return v.slice().sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
        if (v && typeof v === 'object')
          return Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)));
        return v;
      });
      if (
        s.snapshot?.fingerprint === fingerprint &&
        day >= s.snapshot.day &&
        day - s.snapshot.day < 7
      )
        return;
      s.snapshot = { fingerprint, day };
    }
    s.pending[key] = x;
    prune(day);
    return structuredClone(x);
  }
  function prune(day) {
    for (const [key, x] of Object.entries(s.pending))
      if (x.day <= day - 7 || x.day > day + 1) {
        delete s.pending[key];
        delete s.sent?.[key];
      }
  }
  function flush(service, now) {
    if (
      !enabled ||
      now < (s.retry || 0) ||
      (!s.revokes.length && now < s.next) ||
      (!s.scope && !s.revokes.length)
    )
      return;
    prune(Math.floor(now / 86400000));
    try {
      while (s.revokes.length) {
        service.revoke(s.revokes[0]);
        s.revokes.shift();
      }
      if (now < s.next) {
        s.retry = 0;
        return;
      }
      for (const x of Object.values(s.pending)) {
        if (s.sent?.[x.category + x.day] === x.batch) continue;
        const grant = s.grants[group(x.category)];
        grant.attempted = true;
        grant.token ??= service.enroll(
          s.scope,
          grant.request,
          group(x.category),
          grant.source,
          grant.since,
          grant.version,
        );
        // Expired capabilities must not wedge unrelated categories forever.
        try {
          service.accept(grant.token, JSON.stringify(x));
        } catch (error) {
          if (error?.code === 'GRANT_EXPIRED') {
            delete grant.token;
            // Keep the original request so server-side revocations remain binding.
          }
          throw error;
        }
        s.sent ??= {};
        s.sent[x.category + x.day] = x.batch;
      }
      s.failures = 0;
      s.retry = 0;
      s.next = now + 86400000 + Math.floor(Math.random() * 3600000);
    } catch {
      s.retry = now + Math.min(3600000, 1000 * 2 ** Math.min(12, s.failures++));
    }
  }
  return {
    prune,
    decide,
    sample,
    flush,
    offer: () => enabled && authorized(profile) && !s.receipt,
    preview: () => {
      check(authorized(profile));
      return structuredClone(
        Object.values(s.pending).filter((x) => s.sent?.[x.category + x.day] !== x.batch),
      );
    },
  };
}
module.exports = { reporter };
