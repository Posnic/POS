// One host per installation, run on a dedicated worker. No network or login dependency.
const { reporter } = require('./reporter.cjs');
const { committed } = require('./producer.cjs');
const { check } = require('./contract.cjs');
const { inventory } = require('./inventory.cjs');
const DAY = 86400000;
function runtime({
  enabled = false,
  version = 1,
  persistence,
  identity,
  clock = Date.now,
  service,
  scheduler = { setTimeout, clearTimeout },
  random = Math.random,
} = {}) {
  if (enabled !== true) return null;
  check(version === 1 || version === 2);
  const vault = persistence.load();
  for (const state of vault.profiles.values())
    check(!state.receipt || state.receipt.version === version);
  const clients = new Map();
  let timer,
    stopped = false;
  function authorized(profile) {
    const user = identity();
    return (
      !stopped && user?.profile === profile && ['owner', 'admin', 'super_admin'].includes(user.role)
    );
  }
  function client(profile) {
    check(!stopped && typeof profile === 'string' && profile.length > 0);
    if (!clients.has(profile))
      clients.set(profile, reporter(vault, profile, authorized, true, version));
    return clients.get(profile);
  }
  function persist() {
    try {
      persistence.save(vault);
    } catch {
      stop();
      throw Error('Unable to save diagnostic choices');
    }
  }
  function stop() {
    stopped = true;
    if (timer !== undefined) scheduler.clearTimeout(timer);
  }
  function schedule() {
    if (timer !== undefined) scheduler.clearTimeout(timer);
    timer = undefined;
    if (stopped) return;
    const due = [];
    for (const state of vault.profiles.values()) {
      if (state.revokes.length) due.push(state.retry || clock());
      else if (state.scope) due.push(state.retry || state.next);
    }
    if (due.length) {
      timer = scheduler.setTimeout(
        () => {
          try {
            tick();
          } catch {
            stop();
          }
        },
        Math.max(0, Math.min(2147483647, Math.min(...due) - clock())),
      );
      timer?.unref?.();
    }
  }
  function tick() {
    if (stopped) return;
    const now = clock();
    for (const [profile, state] of vault.profiles) {
      if (!state.scope && !state.revokes.length) continue;
      if (now < (state.retry || 0) || (!state.revokes.length && now < state.next)) continue;
      // Persist each enrollment intent before the first possible delivery.
      for (const item of Object.values(state.pending)) {
        const category = item.category === 'performance' ? 'hardware' : item.category;
        if (state.grants[category]) state.grants[category].attempted = true;
      }
      persist();
      client(profile).flush(service, now);
      persist();
    }
    schedule();
  }
  function review(profile) {
    check(authorized(profile));
    const r = client(profile);
    const state = vault.profiles.get(profile);
    r.prune(Math.floor(clock() / DAY));
    return {
      offer: r.offer(),
      receipt: structuredClone(state.receipt),
      pending: r.preview(),
      deletionPending: state.revokes.length > 0,
    };
  }
  function choose(profile, selected, source) {
    check(authorized(profile));
    const r = client(profile);
    const state = vault.profiles.get(profile);
    r.decide(selected, source, clock());
    if (state.scope && !state.next) state.next = clock() + DAY + Math.floor(random() * 3600000);
    if (state.revokes.length) state.retry = 0;
    persist();
    schedule();
    return review(profile);
  }
  // Internal producer functions are never exposed to renderer code.
  function events(profile) {
    const r = client(profile);
    function sample(kind, read) {
      if (stopped) return;
      const result = r.sample(kind, read, Math.floor(clock() / DAY));
      if (result) persist();
    }
    if (version === 2)
      return {
        snapshot(kind, read) {
          check(authorized(profile));
          sample(kind, read);
        },
      };
    return {
      sale(config) {
        if (!stopped && committed(r, Math.floor(clock() / DAY), config)) persist();
      },
      feature(name, config) {
        check(['assist', 'other'].includes(name));
        sample('usage', (prev) => {
          const data = prev || { ...config(), sales: 0, assist: 0, other: 0 };
          data[name]++;
          return data;
        });
      },
      inventory(read) {
        sample('hardware', () => inventory(read()));
      },
      session(outcome) {
        check(['clean', 'renderer', 'process'].includes(outcome));
        sample('crash', (data = { sessions: 0, renderer: 0, process: 0 }) => {
          data.sessions++;
          if (outcome !== 'clean') data[outcome]++;
          return data;
        });
      },
      duration(kind, ms, code) {
        check(
          ['startup', 'api', 'printing', 'sale'].includes(kind) && Number.isFinite(ms) && ms >= 0,
        );
        check(
          code === undefined ||
            { startup: ['dbFailed', 'restarts'], api: ['syncFailed'] }[kind]?.includes(code),
        );
        sample(
          'performance',
          (
            data = {
              startup: [0, 0, 0],
              api: [0, 0, 0],
              printing: [0, 0, 0],
              sale: [0, 0, 0],
              starts: 0,
              dbFailed: 0,
              restarts: 0,
              syncFailed: 0,
            },
          ) => {
            data[kind][ms <= 250 ? 0 : ms <= 1000 ? 1 : 2]++;
            if (kind === 'startup') data.starts++;
            if (code) data[code]++;
            return data;
          },
        );
      },
    };
  }
  schedule();
  return { review, choose, events, stop };
}
module.exports = { runtime };
