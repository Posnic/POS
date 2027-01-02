'use strict';
jest.mock('../../../src/services/ask-posnic-platform.service', () => ({
  scope: () => ({ license: 'test-shop' }),
  importBundle: jest.fn(async (_req, bundle) => ({ imported: bundle.documents.length })),
}));
const platform = require('../../../src/services/ask-posnic-platform.service');
const { sync } = require('../../../src/services/ask-posnic-knowledge-sync.service');
const bundle = {
  schema: 'posnic.ask-knowledge.v1',
  source: 'posnic-intranet',
  snapshot: true,
  documents: [],
};
beforeEach(() => {
  process.env.ASK_POSNIC_KNOWLEDGE_URL =
    'https://intranet.example.test/api/ask-posnic/published-bundle';
  process.env.ASK_POSNIC_KNOWLEDGE_TOKEN = 'test-token';
  jest.clearAllMocks();
});
afterAll(() => {
  delete process.env.ASK_POSNIC_KNOWLEDGE_URL;
  delete process.env.ASK_POSNIC_KNOWLEDGE_TOKEN;
});

test('skips unchanged imports and recovers from a partially applied revision', async () => {
  const tag = 'W/"' + 'a'.repeat(64) + '"';
  const snapshot = () => new Response(JSON.stringify(bundle), { headers: { etag: tag } });
  const fetcher = jest
    .fn()
    .mockImplementationOnce(snapshot)
    .mockImplementationOnce(async () => new Response(null, { status: 304, headers: { etag: tag } }))
    .mockImplementation(snapshot);
  const clock = jest.spyOn(Date, 'now');
  try {
    clock.mockReturnValue(0);
    await sync({}, { force: true, fetcher });
    clock.mockReturnValue(86400001);
    expect(await sync({}, { fetcher })).toEqual({ unchanged: true });
    expect(fetcher.mock.calls[1][1].headers['If-None-Match']).toBe(tag);
    expect(platform.importBundle).toHaveBeenCalledTimes(1);
    clock.mockReturnValue(2 * 86400001);
    platform.importBundle.mockRejectedValueOnce(new Error('interrupted'));
    await expect(sync({}, { fetcher })).rejects.toThrow('interrupted');
    clock.mockReturnValue(2 * 86400001 + 30000);
    await sync({}, { fetcher });
    expect(fetcher.mock.calls[3][1].headers['If-None-Match']).toBeUndefined();
  } finally {
    clock.mockRestore();
  }
});

test('downloads only the configured snapshot and coalesces concurrent requests', async () => {
  const fetcher = jest.fn(async () => new Response(JSON.stringify(bundle)));
  await Promise.all([sync({}, { force: true, fetcher }), sync({}, { force: true, fetcher })]);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls[0][1]).toMatchObject({
    headers: { authorization: 'Bearer test-token' },
    redirect: 'error',
  });
  expect(platform.importBundle).toHaveBeenCalledTimes(1);
});

test('failed or unauthoritative responses cannot change existing knowledge', async () => {
  await expect(
    sync({}, { force: true, fetcher: async () => new Response('{}', { status: 403 }) })
  ).rejects.toThrow('could not be fetched');
  await expect(
    sync({}, { force: true, fetcher: async () => new Response('{"documents":[]}') })
  ).rejects.toThrow('authoritative');
  expect(platform.importBundle).not.toHaveBeenCalled();
});

test('a failed refresh retries in thirty seconds and a success uses the configured interval', async () => {
  const clock = jest.spyOn(Date, 'now').mockReturnValue(1000);
  const fetcher = jest
    .fn()
    .mockResolvedValueOnce(new Response('{}', { status: 503 }))
    .mockImplementation(async () => new Response(JSON.stringify(bundle)));
  const previous = process.env.ASK_POSNIC_KNOWLEDGE_REFRESH_SECONDS;
  process.env.ASK_POSNIC_KNOWLEDGE_REFRESH_SECONDS = '120';
  try {
    await expect(sync({}, { force: true, fetcher })).rejects.toThrow('could not be fetched');
    clock.mockReturnValue(30999);
    expect(await sync({}, { fetcher })).toEqual({ cached: true });
    clock.mockReturnValue(31000);
    await sync({}, { fetcher });
    clock.mockReturnValue(150999);
    expect(await sync({}, { fetcher })).toEqual({ cached: true });
    clock.mockReturnValue(151000);
    await sync({}, { fetcher });
    expect(fetcher).toHaveBeenCalledTimes(3);
  } finally {
    clock.mockRestore();
    if (previous === undefined) delete process.env.ASK_POSNIC_KNOWLEDGE_REFRESH_SECONDS;
    else process.env.ASK_POSNIC_KNOWLEDGE_REFRESH_SECONDS = previous;
  }
});

test('refuses insecure distribution and oversized responses', async () => {
  process.env.ASK_POSNIC_KNOWLEDGE_URL = 'http://intranet.example.test';
  await expect(sync({}, { force: true })).rejects.toThrow('HTTPS');
  process.env.ASK_POSNIC_KNOWLEDGE_URL = 'https://intranet.example.test';
  await expect(
    sync(
      {},
      {
        force: true,
        fetcher: async () =>
          new Response('{}', { headers: { 'content-length': String(13 * 1024 * 1024) } }),
      }
    )
  ).rejects.toThrow('too large');
});
