// Subscribe only to the local post-commit callback. No order, transaction or user keys.
function committed(client, day, configuration) {
  return client.sample(
    'usage',
    (previous) => ({
      ...configuration(),
      sales: (previous?.sales || 0) + 1,
      assist: previous?.assist || 0,
      other: previous?.other || 0,
    }),
    day,
  );
}
module.exports = { committed };
