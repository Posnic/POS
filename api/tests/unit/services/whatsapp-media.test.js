'use strict';

const vm = require('node:vm');
const { LoadUtils } = require('whatsapp-web.js/src/util/Injected/Utils');

test('the installed WhatsApp SDK keeps the outbound message ID when attaching a PDF', async () => {
  class Key {
    static async newId() {
      return 'outbound';
    }
    constructor({ id }) {
      this.$1 = id;
    }
    toString() {
      return this.$1;
    }
  }
  const stored = { id: 'outbound' };
  const enqueue = jest.fn((chat, message) => {
    expect(message).not.toHaveProperty('__x_id');
    expect(message.id.$1).toBe('outbound');
    expect(message.caption).toBe('Demo bill');
    return [Promise.resolve(), Promise.resolve()];
  });
  const modules = {
    WAWebChatGetters: { getIsNewsletter: () => false, getIsBroadcast: () => false },
    WALinkify: {},
    WAWebMsgKey: Key,
    WAWebUserPrefsMeUser: { getMaybeMeLidUser: () => ({}), getMaybeMePnUser: () => ({}) },
    WAWebGetEphemeralFieldsMsgActionsUtils: { getEphemeralFields: () => ({}) },
    WAWebSendMsgChatAction: { addAndSendMsgToChat: enqueue },
    WAWebCollections: { Msg: { get: (id) => (id === stored.id ? stored : null) } },
  };
  const page = { require: (name) => modules[name] };
  vm.runInNewContext('(' + LoadUtils.toString() + ')()', { window: page });
  page.WWebJS.processMediaData = async () => ({ __x_id: 'media-id', type: 'document' });
  const result = await page.WWebJS.sendMessage({ id: { isLid: () => false } }, '', {
    media: { mimetype: 'application/pdf' },
    sendMediaAsDocument: true,
    caption: 'Demo bill',
  });
  expect(result).toBe(stored);
  expect(enqueue).toHaveBeenCalledTimes(1);
});
