const apiBrowser = require('../../../src/utils/chrome-executable').chromeExecutable;
const connectorBrowser =
  require('../../../../connectors/whatsapp/src/chrome-executable').chromeExecutable;

for (const chromeExecutable of [apiBrowser, connectorBrowser]) {
  test('uses the installed Puppeteer browser when its cache exists', async () => {
    const result = await chromeExecutable({
      platform: 'win32',
      env: { PATH: '', ProgramFiles: 'C:\\Program Files' },
      puppeteer: { executablePath: () => 'C:\\cache\\chrome.exe' },
      existsSync: (candidate) => candidate === 'C:\\cache\\chrome.exe',
    });
    expect(result).toBe('C:\\cache\\chrome.exe');
  });

  test('uses installed Chrome or Edge when the Puppeteer cache was not shipped', async () => {
    const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
    const edge = 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe';
    const options = {
      platform: 'win32',
      env: { PATH: '', ProgramFiles: 'C:\\Program Files' },
      puppeteer: { executablePath: () => 'C:\\missing\\chrome.exe' },
    };
    expect(
      await chromeExecutable({ ...options, existsSync: (candidate) => candidate === chrome })
    ).toBe(chrome);
    expect(
      await chromeExecutable({ ...options, existsSync: (candidate) => candidate === edge })
    ).toBe(edge);
  });

  test('honors an explicit browser path and reports an invalid one', async () => {
    const options = {
      platform: 'win32',
      env: { CHROME_PATH: 'D:\\Browser\\chrome.exe', PATH: '' },
    };
    expect(await chromeExecutable({ ...options, existsSync: () => true })).toBe(
      options.env.CHROME_PATH
    );
    await expect(chromeExecutable({ ...options, existsSync: () => false })).rejects.toThrow(
      /CHROME_PATH/
    );
  });

  test('finds Chrome on Linux PATH and reports a useful error if none exists', async () => {
    const options = { platform: 'linux', env: { PATH: '/opt/bin:/usr/local/bin' } };
    expect(
      await chromeExecutable({
        ...options,
        existsSync: (candidate) => candidate === '/opt/bin/chromium',
      })
    ).toBe('/opt/bin/chromium');
    await expect(chromeExecutable({ ...options, existsSync: () => false })).rejects.toThrow(
      chromeExecutable === apiBrowser ? /on the server/ : /CHROME_PATH/
    );
  });

  test('finds an installed macOS browser without a Puppeteer download', async () => {
    const edge = '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge';
    expect(
      await chromeExecutable({
        platform: 'darwin',
        home: '/Users/shop',
        env: { PATH: '' },
        existsSync: (candidate) => candidate === edge,
      })
    ).toBe(edge);
  });
}

test.each([apiBrowser, connectorBrowser])(
  'awaits the browser cache path and handles an unavailable cache',
  async (resolveBrowser) => {
    const cached = '/cache/chrome';
    const options = {
      platform: 'linux',
      env: {},
      existsSync: (path) =>
        typeof path === 'string' && [cached, '/usr/bin/chromium'].includes(path),
    };
    expect(
      await resolveBrowser({ ...options, puppeteer: { executablePath: async () => cached } })
    ).toBe(cached);
    expect(
      await resolveBrowser({
        ...options,
        puppeteer: {
          executablePath: async () => {
            throw new Error('missing cache');
          },
        },
      })
    ).toBe('/usr/bin/chromium');
  }
);
