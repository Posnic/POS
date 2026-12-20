const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const count = (x) => Number.isSafeInteger(x) && x >= 0 && x <= 100000;
const one = (s) => (x) => s.split(' ').includes(x);
const choice = (s) => one('unknown ' + s);
function check(x) {
  if (!x) throw Error('Invalid sample');
}
function exact(x, fields) {
  check(
    x &&
      Object.getPrototypeOf(x) === Object.prototype &&
      Object.keys(x).length === Object.keys(fields).length,
  );
  for (const [key, test] of Object.entries(fields)) check(Object.hasOwn(x, key) && test(x[key]));
  return true;
}
const printer = {
  family: choice('TM-T20 TSP100 ZD420 generic'),
  driver: choice('EPSON-5 Star-3 Zebra-8 generic'),
  paper: choice('58 80 A4 label'),
  path: choice('driver ESC/POS PDF'),
  link: choice('USB network serial Bluetooth'),
  state: choice('configured observed active'),
  attempts: count,
  failed: count,
  confirmed: count,
};
const bins = (x) => Array.isArray(x) && x.length === 3 && x.every(count);
const peripheral = choice('configured observed active absent');
const fields = {
  usage: {
    country: choice('IN US CA GB DE FR AU BR ZA JP MX ID ES IT NG CN AR SE EG TR NZ'),
    edition: choice('Community Trial Paid'),
    build: choice('4.1 4.2'),
    sales: count,
    assist: count,
    other: count,
  },
  hardware: {
    os: choice('Windows macOS Linux'),
    version: choice('10 11 14 15 22 24'),
    arch: choice('x64 arm64'),
    cpu: choice('entry standard high'),
    cores: choice('1-2 3-4 5+'),
    ram: choice('4GB 8GB 16GB 32GB+'),
    disk: choice('critical low normal'),
    media: choice('SSD HDD'),
    screen: choice('small medium large'),
    scale: choice('100 125 150+'),
    displays: choice('1 2+'),
    touch: choice('yes no'),
    install: choice('portable installed'),
    runtime: choice('38 39'),
    drawer: peripheral,
    scanner: peripheral,
    weighing: peripheral,
    kitchen: peripheral,
    customer: peripheral,
    backup: choice('recent stale never'),
    printers: (x) =>
      Array.isArray(x) &&
      x.length <= 8 &&
      x.every((p) => exact(p, printer) && p.failed + p.confirmed <= p.attempts),
  },
  performance: {
    startup: bins,
    api: bins,
    printing: bins,
    sale: bins,
    starts: count,
    dbFailed: count,
    restarts: count,
    syncFailed: count,
  },
  crash: { sessions: count, renderer: count, process: count },
};
const sources = { usage: 'commit', hardware: 'inventory', performance: 'timer', crash: 'session' };
function validate(x) {
  exact(x, {
    v: (v) => v === 1,
    batch: (v) => typeof v === 'string' && uuid.test(v),
    day: Number.isSafeInteger,
    revision: (v) => count(v) && v > 0,
    category: (v) => typeof v === 'string' && Object.hasOwn(fields, v),
    event_source: (v) => v === sources[x.category],
    data: (v) => exact(v, fields[x.category]),
  });
  if (x.category === 'crash') check(x.data.renderer + x.data.process <= x.data.sessions);
  if (x.category === 'performance') check(x.data.dbFailed <= x.data.starts);
  return x;
}
module.exports = { validate, fields, sources, check, uuid, printer };
