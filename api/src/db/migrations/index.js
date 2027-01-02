// src/db/migrations/index.js
//
// The migration registry, in the order they run. See ../migrations.js for the
// contract (forward-only, idempotent up(db), ledger in schema_migrations).
//
// Naming: NNN-kebab-summary, zero-padded so lexical order = run order.
// Add new entries at the END; never edit or remove a shipped one - a database
// that already applied it will simply skip it, and one that has not will run
// exactly what every other database ran.
//
// When you add a migration, bump API_SCHEMA_VERSION in
// constants/runtime.constants.js in the same commit.

module.exports = [
  {
    id: '001-business-cloud-daily-indexes',
    description: 'Bound Business daily sales and historical-sale refund reads by branch and date',
    up: require('../../services/business-cloud-reports').ensureCloudReportingIndexes,
  },
  {
    id: '002-repair-demo-document-lines',
    description: 'Repair untouched demo document line fields and restaurant supply purchases',
    up: require('../../services/demo-repair').repairDemoRecords,
  },
  {
    id: '003-universal-search-indexes',
    description: 'Index shop record identifiers and name prefixes for header search',
    up: require('./universal-search'),
  },
  {
    id: '004-employee-search-indexes',
    description: 'Index employee names and sign-in details for main search',
    up: (db) =>
      require('./universal-search')(
        db,
        require('../../services/search-providers').providers.filter((p) => p.route === 'users')
      ),
  },
  {
    id: '005-seller-receipts',
    description: 'Bound employee reports by license, seller and receipt date',
    async up(db) {
      const sales = db.collection('sales');
      // Include the legacy creator to filter old receipts before fetching their lines.
      await sales.createIndex(
        { license: 1, user_id: 1, date: -1, created_by: 1 },
        { name: 'seller_receipt_date' }
      );
    },
  },
];
