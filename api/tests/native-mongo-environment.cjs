'use strict';

// MongoDB serializes handshake metadata with native Maps. Keep the real
// driver in Node's realm while the application and Mongoose run in Jest.
const { TestEnvironment } = require('jest-environment-node');
class NativeMongoEnvironment extends TestEnvironment {
  async setup() {
    await super.setup();
    this.global.nativeMongoDriver = require('mongodb');
  }
}

module.exports = NativeMongoEnvironment;
