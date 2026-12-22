const dotenv = require('dotenv');

// Load environment variables FIRST
// PM2 may launch from the provisioner's directory. Storage configuration is
// beside this API, independent of the working directory; explicit process
// variables (including each shop's database and secrets) still take priority.
dotenv.config({ path: require('path').join(__dirname, '.env'), quiet: true });
dotenv.config({ path: './.env', quiet: true });

const mongoose = require('mongoose');

// Before anything is served: the secrets this installation signs with are
// generated per machine and passed in. Starting without them would mean
// falling back to something shared, which is exactly what this replaced.
require('./src/config/verify-secrets').verifySecrets();

const app = require('./app');
const config = require('./src/config/config');

// Handle uncaught exceptions
process.on('uncaughtException', (err) => {
  console.log('❌ UNCAUGHT EXCEPTION! Shutting down...');
  console.log(err.name, err.message);
  console.error(err);
  process.exit(1);
});

// Get MongoDB URI from environment
const DB_URI =
  config.database.uri || process.env.MONGODB_URI || 'mongodb://localhost:27017/PosnicPro';

/*
 * Pool size, applied here because here is where the connection is actually made.
 *
 * src/config/database.js has carried a considered set of options - maxPoolSize
 * from MAX_POOL_SIZE, timeouts, retry settings - since before this file existed,
 * and nothing has ever required it. So MAX_POOL_SIZE=5 was set in twenty tenant
 * env files and changed nothing: both connections below used the driver default
 * of 100, giving each shop a ceiling of 200 sockets. Twenty shops idling held
 * 1,052 open connections against the server.
 *
 * A till serves one shop and a handful of devices. Five is generous for that,
 * and the number matters more than it looks: when many shops share one machine,
 * the pool is per-process, so the ceiling is multiplied by however many are
 * running.
 */
const POOL_SIZE = parseInt(process.env.MAX_POOL_SIZE, 10) || 5;

// Connect to database
const connectDB = async () => {
  try {
    await mongoose.connect(DB_URI, { maxPoolSize: POOL_SIZE });
    console.log('✅ MongoDB Connected Successfully!');
    console.log(`📊 Database: ${mongoose.connection.name}`);
    console.log(`🔗 Host: ${mongoose.connection.host}`);
  } catch (error) {
    console.error('❌ MongoDB Connection Error:', error.message);
    process.exit(1);
  }
};

// Start server function
const startServer = async () => {
  try {
    // Connect to database first
    await connectDB();

    // Normalize optional email values and reconcile legacy non-sparse unique
    // indexes before accepting writes.
    const {
      migrateOptionalEmailIndexes,
    } = require('./src/database/migrations/optional-email-indexes');
    await migrateOptionalEmailIndexes(mongoose.connection.db);
    await require('./src/database/migrations/receiving-number-indexes')
      .migrateReceivingNumberIndexes(mongoose.connection.db);

    // Versioned, ledgered schema migrations (SEAMLESS_UPDATE_ROADMAP U1.3):
    // every not-yet-applied entry in src/db/migrations/index.js runs before
    // the server accepts traffic, recorded per database in schema_migrations.
    // In cloud multi-tenant serving, the deploy pipeline runs these per tenant
    // database instead of at boot.
    const { runMigrations } = require('./src/db/migrations');
    const migrationRegistry = require('./src/db/migrations/index');
    const { applied } = await runMigrations(mongoose.connection.db, migrationRegistry);
    if (applied.length) {
      console.log(`✅ Schema migrations applied: ${applied.join(', ')}`);
    }

    // Add MongoDB client to app.locals for session management
    const { MongoClient } = require('mongodb');
    /* Sessions only. A second pool of 100 alongside mongoose's own was most of
       the socket count above, for a workload of one lookup per request. */
    const mongoClient = new MongoClient(DB_URI, { maxPoolSize: POOL_SIZE });
    await mongoClient.connect();
    app.locals.mongoClient = mongoClient;
    console.log('✅ MongoDB Client added to app.locals for session management');

    // Start Express server
    // Default to port 5000 to match Frontend login API_URL (http://localhost:5000/)
    // while still allowing override via the PORT environment variable.
    const PORT = process.env.PORT || 5000;
    const HOST = process.env.HOST || config.server?.host || config.host || '0.0.0.0';
    // An incompatible or damaged extension must not prevent the till starting.
    try {
      const result = await require('./src/services/extension-package-loader').initializeInstalledExtensions({ db: mongoose.connection.db });
      app.locals.releaseExtensionRuntime = result.release;
      for (const failure of result.failures)
        console.error('[EXTENSIONS] Package not activated:', failure.id || 'configuration', failure.code);
    } catch (error) {
      console.error('[EXTENSIONS] Could not read installed packages:', error.code || error.message);
    }
    // Recover schedules owned by this installation before accepting sales.
    await require('./src/db/tenant-context').runWithTenant({ db: mongoose.connection.db },
      () => require('./src/services/price-schedule-worker').drain(mongoose.connection.db, { startup: true }));
    const managed = process.platform === 'linux' && process.env.INVOCATION_ID &&
      process.env.POSNIC_DESKTOP !== '1' && !require('./src/db/tenant-context').isMultiTenant();
    const server = app.listen(PORT, HOST, () => {
      server.once('close', require('./src/services/catalogue-sharing').start({ tenants: () => [{ db: mongoose.connection.db }] }));
      server.once('close', require('./src/services/document-summaries').start({ tenants: () => [{ db: mongoose.connection.db }] }));
      server.once('close', require('./src/services/price-schedule-worker').start({
        tenants: () => [{ db: mongoose.connection.db }],
      }));
      const stopNotifications =
        require('./src/services/business-notification-worker').startNotifications({
          tenants: () => [{ db: mongoose.connection.db }],
        });
      server.once('close', stopNotifications);
      const stopRunner = require('./src/services/ask-posnic-runner.service').start();
      if (managed) server.once('close', stopRunner);
      console.log('🚀 =====================================');
      console.log(`🚀 Server running on http://localhost:${PORT}`);
      console.log(`🚀 Environment: ${process.env.NODE_ENV || 'development'}`);
      console.log(`🚀 API Endpoint: http://localhost:${PORT}/api`);
      console.log('🚀 =====================================');

      /*
       * THE SHOP'S DECLARED DEFAULT, LOOKING FOR ORDERS NOBODY ANSWERED.
       *
       * Started here rather than on the till, because a shop served from the
       * cloud has no till and its held orders would otherwise sit for ever.
       * Does nothing at all until a shop has actually asked for a rule; see
       * src/services/unanswered-orders.js.
       */
      try {
        require('./src/services/unanswered-orders').start();
        if (managed) server.once('close', require('./src/services/unanswered-orders').stop);
        console.log('✅ Unanswered-order rule running');
      } catch (e) {
        /* A shop still takes orders without it. Never fatal at boot. */
        console.warn('[unanswered-orders] not started:', e && e.message);
      }
    });

    // Handle unhandled promise rejections
    process.on('unhandledRejection', (err) => {
      console.log('❌ UNHANDLED REJECTION! Shutting down...');
      console.log(err.name, err.message);
      console.error(err);
      server.close(() => {
        process.exit(1);
      });
    });

    // Graceful shutdown
    if (managed) {
      const { shutdownHandler } = require('./src/utils/service-shutdown');
      const base = require('./src/models/base.model');
      const stop = shutdownHandler(server, [
        () => app.closeStandaloneSessionStore(),
        () => app.locals.releaseExtensionRuntime?.(),
        () => mongoClient.close(),
        () => base.closeConnection(),
        () => mongoose.disconnect(),
      ], ok => {
        if (ok) console.log('Posnic service connections closed.');
        else {
          process.exitCode = 1;
          console.error('Posnic service shutdown incomplete.');
        }
      }, require('./src/realtime/event-bus').beginDrain);
      process.on('SIGTERM', stop);
    } else process.on('SIGTERM', () => {
      console.log('👋 SIGTERM RECEIVED. Shutting down gracefully...');
      server.close(() => {
        console.log('💥 Process terminated!');
      });
    });

    return server;
  } catch (error) {
    console.error('❌ Server Startup Error:', error);
    process.exit(1);
  }
};

// Start the server
startServer();
