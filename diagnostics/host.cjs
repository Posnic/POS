// Only the isolated synthetic review host supplies these dependencies.
// Identity, shop and equipment providers belong to the trusted main process.
const { runtime } = require('./runtime.cjs');
const { register } = require('./bridge.cjs');
const { inventory } = require('./inventory.cjs');
const { categories, equipmentKeys, printerKeys, pick } = require('./profile.cjs');
const { check } = require('./contract.cjs');

function install(options = {}) {
  if (options.synthetic !== true) return null;
  const { profile, readShop, readEquipment } = options;
  const engine = runtime({ ...options, enabled: true, version: 2 });
  function refresh() {
    const events = engine.events(profile);
    events.snapshot('shop', readShop);
    events.snapshot('equipment', () => {
      const { printers = [], ...input } = readEquipment();
      const data = inventory({
        ...pick(input, equipmentKeys),
        printers: printers.map((row) => pick(row, printerKeys)),
      });
      return {
        ...pick(data, equipmentKeys),
        printers: data.printers.map((p) => pick(p, printerKeys)),
      };
    });
  }
  const controls = {
    categories,
    review: () => engine.review(profile),
    choose(scope, selected, source) {
      check(scope === profile);
      engine.choose(profile, selected, source);
      if (selected.length) refresh();
      return engine.review(profile);
    },
  };
  try {
    const remove = register({ ...options, runtime: controls });
    return {
      refresh,
      close() {
        engine.stop();
        remove();
      },
    };
  } catch (error) {
    engine.stop();
    throw error;
  }
}
module.exports = { install };
