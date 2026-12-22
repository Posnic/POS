const { parseRoutes } = require('../../scripts/generate-api-docs');

test.each(["['/lookup/:id', '/old/:id']", "[\n  '/lookup/:id',\n  '/old/:id',\n]"])(
  'paired routes retain their primary and compatibility paths for %s',
  (paths) => {
    const source = [
      "// router.get('/hidden', ignored);",
      'router.get(' + paths + ', permitted, controller.lookup);',
      "router.post('/next', controller.create);",
    ].join('\n');
    expect(parseRoutes('example.routes.js', source)).toEqual([
      {
        method: 'GET',
        path: '/lookup/:id',
        legacy: '/old/:id',
        middleware: ['permitted'],
        handler: 'controller.lookup',
      },
      { method: 'POST', path: '/next', middleware: [], handler: 'controller.create' },
    ]);
  }
);

test('sales lookup remains discoverable without publishing legacy GET cancellation', () => {
  const routes = parseRoutes('sales.routes.js');
  expect(routes).toContainEqual(
    expect.objectContaining({
      method: 'GET',
      path: '/business-decisions/lookup/operation/:operationId',
      legacy: '/business-decisions/operation/:operationId',
    })
  );
  expect(routes.some((route) => route.method === 'GET' && route.path === '/cancel/:id')).toBe(
    false
  );
});
