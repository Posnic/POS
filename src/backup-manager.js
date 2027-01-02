/**
 * Backup Manager for Posnic
 * 
 * Features:
 *   - Daily/Hourly/Weekly scheduled backups
 *   - JSON-based collection exports (gzipped)
 *   - SHA-256 hash-based deduplication (skip if unchanged)
 *   - Configurable retention policy (auto-cleanup old backups)
 *   - Manual backup trigger
 *   - Restore from any backup folder
 * 
 * Storage:
 *   - Config:  <userData>/backup-config.json
 *   - History: <userData>/backup-history.json
 *   - Backups: <user-chosen-path>/posnic-backup-YYYY-MM-DD-HHmmss/
 *     - manifest.json (metadata)
 *     - <collection>.json.gz (one file per collection)
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

// A stopped process can leave an unpublished copy behind. Never export it
// as shop data or accept the internal name from an archive.
const restoreStage = /^_posnic_restore_[a-f0-9]{32}$/;

// Business records can move with a backup. Temporary login and pairing
// authority belongs to the issuing installation. Verify the complete archive
// (including skipped files) before importing any records from an older copy.
const localAccess = new Set([
  'extension_desktop_grants', 'extension_transport_grants', 'extension_checkout_origins',
  'extension_device_assignments', 'extension_till_inventory', 'extension_till_status',
  'extension_till_choices', 'extension_release_pins',
  'sessions', 'user_sessions', 'shadow_login_tokens', 'branch_admin_grants',
  'owner_grants', 'business_device_grants', 'business_authorizations',
  'business_sessions', 'business_push_devices', 'captain_sessions',
  'captain_pair_codes', 'mobile_pair_codes', 'kitchen_device_codes', 'registry_sessions'
]);

class BackupManager {
  constructor(options = {}) {
    this.userDataPath = options.userDataPath || process.cwd();
    this.getMongoUri = options.getMongoUri || (() => process.env.MONGODB_URI || `mongodb://127.0.0.1:${process.env.POSNIC_MONGO_PORT || 47017}/PosnicPro`);
    this.dbName = options.dbName || 'PosnicPro';
    
    this.configPath = path.join(this.userDataPath, 'backup-config.json');
    this.restorePlan = path.join(this.userDataPath, 'restore-publication.json');
    this.historyPath = path.join(this.userDataPath, 'backup-history.json');
    
    this.scheduleTimer = null;
    this.isRunning = false;
    this.backupActive = false;
    
    // Default config
    this.defaultConfig = {
      enabled: false,
      path: this._getDefaultBackupPath(options.getDocumentsPath),
      frequency: 'daily',     // 'hourly' | 'daily' | 'weekly'
      time: '02:00',          // HH:MM (24h format)
      dayOfWeek: 0,           // 0-6, 0=Sunday (only for weekly)
      retentionDays: 30,
      lastBackup: null,
      lastBackupHash: null,
      lastBackupSize: 0,
      status: 'idle',         // 'idle' | 'running' | 'success' | 'failed'
      lastError: null
    };
  }

  // ============== CONFIG MANAGEMENT ==============

  _getDefaultBackupPath(getDocumentsPath) {
    try {
      const documents = getDocumentsPath ? getDocumentsPath() : path.join(require('os').homedir(), 'Documents');
      const root = path.join(documents, 'Posnic-Backups');
      // A secondary shop must not inherit the original till's default list.
      if (path.basename(path.dirname(this.userDataPath)) === 'shop-profiles') {
        return path.join(root, 'shops', path.basename(this.userDataPath));
      }
      return root;
    } catch (e) {
      return path.join(this.userDataPath, 'backups');
    }
  }

  loadConfig() {
    try {
      if (fs.existsSync(this.configPath)) {
        const data = JSON.parse(fs.readFileSync(this.configPath, 'utf8'));
        // Restore and comparison also use isRunning. Neither resumes an export.
        if (data.status === 'running' && !this.backupActive) {
          data.status = 'failed';
          data.lastError = 'Backup interrupted. Run a new backup and verify the copy.';
        }
        return { ...this.defaultConfig, ...data };
      }
    } catch (err) {
      console.error('[BackupManager] Failed to load config:', err.message);
    }
    return { ...this.defaultConfig };
  }

  grantBackupPath(folder) {
    if (!folder || !path.isAbsolute(folder)) throw new Error('Choose an absolute backup folder');
    if (!this._grantedBackupPaths) this._grantedBackupPaths = new Set();
    this._grantedBackupPaths.add(fs.realpathSync(folder));
  }

  saveConfig(config) {
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Invalid backup settings');
    const allowed = new Set(['enabled', 'path', 'frequency', 'time', 'dayOfWeek', 'retentionDays']);
    for (const key of Object.keys(config)) if (!allowed.has(key)) throw new Error('Unknown backup setting: ' + key);
    if ('enabled' in config && typeof config.enabled !== 'boolean') throw new Error('Invalid enabled setting');
    if ('frequency' in config && !['hourly', 'daily', 'weekly'].includes(config.frequency)) throw new Error('Invalid backup frequency');
    if ('time' in config && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(config.time)) throw new Error('Invalid backup time');
    if ('dayOfWeek' in config && (!Number.isInteger(config.dayOfWeek) || config.dayOfWeek < 0 || config.dayOfWeek > 6)) throw new Error('Invalid backup day');
    if ('retentionDays' in config && (!Number.isInteger(config.retentionDays) || config.retentionDays < 1 || config.retentionDays > 365)) throw new Error('Invalid retention');
    const next = { ...config };
    if ('path' in next) {
      if (typeof next.path !== 'string' || !path.isAbsolute(next.path)) throw new Error('Choose a backup folder using Browse');
      const current = path.resolve(this.loadConfig().path);
      if (path.resolve(next.path) !== current) {
        const selected = fs.existsSync(next.path) && fs.realpathSync(next.path);
        if (!selected || !this._grantedBackupPaths?.has(selected)) throw new Error('Choose a backup folder using Browse');
        next.path = selected;
      }
    }
    return this._saveConfig(next);
  }

  _saveConfig(config) {
    try {
      const merged = { ...this.loadConfig(), ...config };
      fs.writeFileSync(this.configPath, JSON.stringify(merged, null, 2));
      return merged;
    } catch (err) {
      console.error('[BackupManager] Failed to save config:', err.message);
      throw err;
    }
  }

  // The previous copy may have been deleted, moved or damaged. Keep the
  // fresh dump whenever the earlier copy cannot be checked against it.
  _hasIntactCopy(root, dataHash, collections) {
    try {
      const previous = this.loadHistory().find(entry => entry.status === 'success' && entry.hash === dataHash);
      return this._verifyCopy(root, previous, dataHash, collections);
    } catch {
      return false;
    }
  }

  async comparisonFile(folder, number, serviceRoot) {
    if (this.isRunning || !fs.lstatSync(folder).isDirectory() ||
        typeof number !== 'string' || !/^[A-Za-z0-9_./-]{1,128}$/.test(number)) return null;
    const { Worker } = require('node:worker_threads');
    this.isRunning = true;
    try {
      return await new Promise((resolve, reject) => {
        const worker = new Worker(path.join(serviceRoot, 'recovery-export.js'), {
          workerData: { task: 'receipt-comparison', folder: fs.realpathSync(folder),
            number, dbName: this.dbName, managerPath: __filename },
          resourceLimits: { maxOldGenerationSizeMb: 384 }
        });
        let result = null;
        const timeout = setTimeout(() => worker.terminate(), 30000);
        worker.once('message', facts => { result = facts; });
        worker.once('error', reject);
        worker.once('exit', code => {
          clearTimeout(timeout);
          resolve(code === 0 ? result : null);
        });
      });
    } finally {
      this.isRunning = false;
    }
  }

  _readBackupFile(folder, name, root = folder, maxBytes = Infinity) {
    const file = path.join(folder, name);
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
    try {
      const opened = fs.fstatSync(fd, { bigint: true });
      const entry = fs.lstatSync(file, { bigint: true });
      if (opened.size > maxBytes || !opened.isFile() || !entry.isFile() || entry.dev !== opened.dev || entry.ino !== opened.ino ||
          path.dirname(fs.realpathSync(file)) !== fs.realpathSync(folder) ||
          !this._isInside(root, file)) throw new Error('Missing backup file');
      return fs.readFileSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  }

  _verifyCopy(root, previous, dataHash, collections, expectedManifest) {
    try {
      if (!previous || !path.isAbsolute(previous.path) ||
          !path.basename(previous.path).startsWith('posnic-backup-') ||
          fs.lstatSync(previous.path).isSymbolicLink() ||
          path.dirname(fs.realpathSync(previous.path)) !== fs.realpathSync(root)) return false;
      const read = name => this._readBackupFile(previous.path, name, root);
      const raw = read(expectedManifest ? 'manifest.pending' : 'manifest.json');
      if (expectedManifest && !raw.equals(Buffer.from(expectedManifest))) return false;
      const manifest = JSON.parse(raw.toString('utf8'));
      if (manifest.dbName !== this.dbName || manifest.format !== 'ejson' || manifest.version !== '2.0' ||
          manifest.totalDocuments !== collections.reduce((sum, c) => sum + c.documents, 0) ||
          manifest.dataHash !== dataHash ||
          !Array.isArray(manifest.collections) ||
          manifest.collections.length !== collections.length) return false;
      const saved = new Map(manifest.collections.map(c => [c.name, c]));
      return collections.every(c => {
        const old = saved.get(c.name);
        if (!old || old.error || old.documents !== c.documents || old.hash !== c.hash ||
            /[\\/\0]/.test(c.name)) return false;
        const json = zlib.gunzipSync(read(c.name + '.json.gz'));
        return crypto.createHash('sha256').update(json).digest('hex') === c.hash;
      });
    } catch {
      return false;
    }
  }

  loadHistory() {
    const rows = this._storedHistory();
    // Keep recovery warnings independent of the rotating history file.
    try {
      for (const name of fs.readdirSync(this.userDataPath)) {
        if (!/^restore-[a-f0-9]{64}\.pending$/.test(name)) continue;
        const marker = path.join(this.userDataPath, name);
        if (marker === this.activeRestore) continue;
        const stat = fs.lstatSync(marker);
        if (stat.isFile()) rows.unshift({
          timestamp: stat.mtime.toISOString(),
          status: 'failed',
          error: 'Restore interrupted or incomplete. Keep the shop closed and review the original backup before retrying.'
        });
      }
    } catch (error) {
      if (error.code !== 'ENOENT') console.warn('[BackupManager] Cannot check interrupted restores');
    }
    return rows;
  }

  _storedHistory() {
    try {
      if (fs.existsSync(this.historyPath)) {
        return JSON.parse(fs.readFileSync(this.historyPath, 'utf8'));
      }
    } catch (err) {
      console.error('[BackupManager] Failed to load history:', err.message);
    }
    return [];
  }

  appendHistory(entry) {
    try {
      const history = this._storedHistory();
      history.unshift(entry);
      // Keep only last 200 history entries
      const trimmed = history.slice(0, 200);
      fs.writeFileSync(this.historyPath, JSON.stringify(trimmed, null, 2));
    } catch (err) {
      console.error('[BackupManager] Failed to write history:', err.message);
    }
  }

  // ============== BACKUP OPERATIONS ==============

  /**
   * Run a backup immediately
   * @param {Object} options
   * @param {boolean} options.force - Force backup even if data unchanged
   * @returns {Promise<{success, path, size, skipped, error}>}
   */
  async runBackup(options = {}) {
    if (fs.existsSync(this.restorePlan)) {
      return { success: false, error: 'Restore interrupted. Restart to recover before continuing.' };
    }
    if (this.isRunning) {
      return { success: false, error: 'A backup is already in progress' };
    }
    
    this.isRunning = true;
    this.backupActive = true;
    const startTime = Date.now();
    try {
      const config = this._saveConfig({ status: 'running', lastError: null });
      const timestamp = this._formatTimestamp(new Date());
      // Ensure backup root path exists
      if (!fs.existsSync(config.path)) {
        fs.mkdirSync(config.path, { recursive: true });
      }
      
      const backupFolderName = `posnic-backup-${timestamp}`;
      // Reserve a distinct directory even when two runs share a timestamp.
      const backupFolder = fs.mkdtempSync(path.join(config.path, backupFolderName + '-'));
      
      console.log(`[BackupManager] Starting backup → ${backupFolder}`);
      
      // Connect to MongoDB and dump all collections
      const { collections, totalDocs, totalSize, dataHash } = await this._dumpDatabase(backupFolder, options._ownerCopy === true);
      if (collections.some(c => c.error)) throw new Error('Backup incomplete: one or more collections could not be exported');
      
      // Deduplication: if hash matches last backup, skip
      if (!options.force && !options._ownerCopy && config.lastBackupHash && config.lastBackupHash === dataHash &&
          this._hasIntactCopy(config.path, dataHash, collections)) {
        console.log('[BackupManager] No data changes since last backup - skipping');
        // Remove the just-created folder since it's a duplicate
        try { this._deleteFolder(backupFolder); } catch (e) {}
        
        this.appendHistory({
          timestamp: new Date().toISOString(),
          status: 'skipped',
          reason: 'No data changes',
          duration: Date.now() - startTime
        });
        
        this._saveConfig({
          status: 'success', 
          lastBackup: new Date().toISOString() 
        });
        
        return { success: true, skipped: true, message: 'No data changes - backup skipped' };
      }
      
      // Write manifest
      // version 2.0 = uses EJSON serialization (preserves BSON types correctly)
      // version 1.0 = legacy plain JSON with broken ObjectId serialization
      const manifest = {
        version: '2.0',
        format: 'ejson',
        timestamp: new Date().toISOString(),
        dbName: this.dbName,
        collections: collections,
        totalDocuments: totalDocs,
        totalSize: totalSize,
        dataHash: dataHash,
        durationMs: Date.now() - startTime
      };
      
      const manifestText = JSON.stringify(manifest, null, 2);
      // The final manifest makes a copy visible for restore. Publish only
      // after readback so a failed scheduled write cannot expire a good copy.
      const pending = path.join(backupFolder, 'manifest.pending');
      fs.writeFileSync(pending, manifestText, { flag: 'wx' });
      if (!this._verifyCopy(
        config.path, { path: backupFolder }, dataHash, collections, manifestText
      )) throw new Error('Backup verification failed. The previous copies have been retained.');
      fs.renameSync(pending, path.join(backupFolder, 'manifest.json'));

      // Only this invocation's in-memory manifest may authorise an export.
      // A rejected export must not invalidate the verified local recovery copy.
      let portable;
      if (options._ownerCopy === true && options._portable) {
        try {
          portable = await require('./portable-backup').seal(manifestText,
            name => this._readBackupFile(backupFolder, name, config.path), options._portable);
        } catch { /* The owner receives no file if verification or sealing failed. */ }
      }

      // Update config
      this._saveConfig({
        status: 'success',
        lastBackup: new Date().toISOString(),
        lastBackupHash: dataHash,
        lastBackupSize: totalSize
      });
      
      // Append to history
      this.appendHistory({
        timestamp: manifest.timestamp,
        status: 'success',
        path: backupFolder,
        collections: collections.length,
        totalDocuments: totalDocs,
        size: totalSize,
        hash: dataHash,
        duration: manifest.durationMs
      });
      
      // A directory can be shared by multiple shops. Record local ownership
      // separately from the portable files and the rotating display history.
      try {
        const receipt = this._retentionReceipt(backupFolder);
        fs.mkdirSync(path.dirname(receipt), { recursive: true });
        fs.writeFileSync(receipt, crypto.createHash('sha256').update(manifestText).digest('hex'), { flag: 'wx' });
      } catch {
        console.warn('[BackupManager] Copy retained without automatic expiry');
      }

      if (!options._ownerCopy) this._cleanupOldBackups(config.path, config.retentionDays);
      
      console.log(`[BackupManager] ✅ Backup complete: ${collections.length} collections, ${totalDocs} docs, ${(totalSize / 1024 / 1024).toFixed(2)} MB`);
      
      return {
        success: true,
        path: backupFolder,
        ...(options._ownerCopy === true ? { verifiedAtCreation: true } : {}),
        ...(portable ? { portable } : {}),
        collections: collections.length,
        totalDocuments: totalDocs,
        size: totalSize,
        duration: manifest.durationMs
      };
    } catch (err) {
      console.error('[BackupManager] ❌ Backup failed:', err.message);
      
      try {
        this._saveConfig({ status: 'failed', lastError: err.message });
      } catch (writeError) {
        console.error('[BackupManager] Could not record backup failure:', writeError.message);
      }
      
      this.appendHistory({
        timestamp: new Date().toISOString(),
        status: 'failed',
        error: err.message,
        duration: Date.now() - startTime
      });
      
      return { success: false, error: err.message };
    } finally {
      this.backupActive = false;
      this.isRunning = false;
    }
  }

  // Standalone Mongo has no cross-collection snapshot. Before acknowledging
  // a managed copy, reject observable drift without blocking till writes.
  async _checkCopySource(db, collections) {
    const { EJSON } = require('bson');
    const changed = () => {
      throw new Error('Data changed during the backup. Try again when tills are quiet.');
    };
    for (const item of collections) {
      const docs = await db.collection(item.name).find({}).toArray();
      if (docs.length !== item.documents) changed();
      const bytes = EJSON.stringify(docs, { relaxed: false }, 2);
      if (crypto.createHash('sha256').update(bytes).digest('hex') !== item.hash) changed();
    }
    const names = (await db.listCollections().toArray())
      .filter(c => this._includedCollection(c)).map(c => c.name);
    if (names.length !== collections.length || collections.some(c => !names.includes(c.name))) changed();
  }

  _includedCollection(c) {
    return !restoreStage.test(c.name) && !c.name.startsWith('system.') && !localAccess.has(c.name) && c.type === 'collection';
  }

  /**
   * Dump all MongoDB collections to backup folder
   * @returns {Promise<{collections, totalDocs, totalSize, dataHash}>}
   */
  async _dumpDatabase(backupFolder, checkSource = false) {
    const { MongoClient } = require('mongodb');
    const uri = this.getMongoUri();
    
    const client = new MongoClient(uri, {
      serverSelectionTimeoutMS: 10000,
      connectTimeoutMS: 10000
    });
    
    await client.connect();
    
    try {
      // Ensure folder exists
      if (!fs.existsSync(backupFolder)) {
        fs.mkdirSync(backupFolder, { recursive: true });
      }
      
      const db = client.db(this.dbName);
      const collectionsList = await db.listCollections().toArray();
      
      // Filter out system collections
      const userCollections = collectionsList.filter(c => this._includedCollection(c));

      const collectionsInfo = [];
      let totalDocs = 0;
      let totalSize = 0;
      const allHashes = [];
      
      // Use MongoDB's Extended JSON (EJSON) to preserve BSON types:
      // ObjectId, Date, Decimal128, Binary, etc. survive the JSON roundtrip.
      // Plain JSON.stringify breaks ObjectIds (calls toJSON -> hex string)
      // which causes login/branch lookups to fail after restore.
      const { EJSON } = require('bson');
      
      for (const collInfo of userCollections) {
        const collName = collInfo.name;
        
        try {
          const docs = await db.collection(collName).find({}).toArray();
          totalDocs += docs.length;
          
          // Canonical EJSON (relaxed: false) preserves all BSON types
          const json = EJSON.stringify(docs, { relaxed: false }, 2);
          
          // Compute hash for this collection's data
          const collHash = crypto.createHash('sha256').update(json).digest('hex');
          allHashes.push(`${collName}:${collHash}`);
          
          // Compress and write
          const filePath = path.join(backupFolder, `${collName}.json.gz`);
          const compressed = zlib.gzipSync(json);
          fs.writeFileSync(filePath, compressed);
          
          const size = compressed.length;
          totalSize += size;
          
          collectionsInfo.push({
            name: collName,
            documents: docs.length,
            size: size,
            hash: collHash
          });
          
          console.log(`[BackupManager]   ✓ ${collName}: ${docs.length} docs, ${(size / 1024).toFixed(1)} KB`);
        } catch (err) {
          console.error(`[BackupManager]   ✗ Failed to dump ${collName}:`, err.message);
          collectionsInfo.push({
            name: collName,
            error: err.message
          });
        }
      }
      
      const hasExtensionData = collectionsInfo.some(c => c.name.startsWith('extension_') && c.documents);
      if ((checkSource || hasExtensionData) && !collectionsInfo.some(c => c.error)) {
        await this._checkCopySource(db, collectionsInfo);
      }

      // Combined hash for whole database (for dedup check)
      const dataHash = crypto
        .createHash('sha256')
        .update(allHashes.sort().join('|'))
        .digest('hex');
      
      return {
        collections: collectionsInfo,
        totalDocs,
        totalSize,
        dataHash
      };
    } finally {
      await client.close();
    }
  }

  /**
   * JSON replacer for ObjectId and Date
   */
  _jsonReplacer(key, value) {
    if (value && typeof value === 'object') {
      // ObjectId from BSON
      if (value._bsontype === 'ObjectID' || value._bsontype === 'ObjectId') {
        return { __type: 'ObjectId', value: value.toString() };
      }
      // Date
      if (value instanceof Date) {
        return { __type: 'Date', value: value.toISOString() };
      }
      // Buffer/Binary
      if (value._bsontype === 'Binary') {
        return { __type: 'Binary', value: value.buffer.toString('base64') };
      }
    }
    return value;
  }

  /**
   * JSON reviver for ObjectId and Date (for restore)
   */
  static _jsonReviver(key, value) {
    if (value && typeof value === 'object' && value.__type) {
      const { ObjectId, Binary } = require('mongodb');
      switch (value.__type) {
        case 'ObjectId':
          return new ObjectId(value.value);
        case 'Date':
          return new Date(value.value);
        case 'Binary':
          return new Binary(Buffer.from(value.value, 'base64'));
      }
    }
    return value;
  }

  /**
   * Repair a legacy (v1) backup document where ObjectIds were serialized as
   * plain hex strings and Dates as ISO strings. Walks the document tree and
   * converts known patterns back to proper BSON types so mongoose queries
   * (which are strict about types) work correctly after restore.
   * 
   * Heuristics:
   *   - 24-char hex string in _id, *_id, license, branch_id fields => ObjectId
   *   - ISO 8601 date string in *_date, createdAt, updatedAt fields => Date
   */
  static _repairLegacyDoc(doc) {
    if (!doc || typeof doc !== 'object') return doc;
    
    const { ObjectId } = require('mongodb');
    const HEX24 = /^[0-9a-fA-F]{24}$/;
    const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;
    
    // Field names that should always be ObjectIds when they look like 24-hex
    const ID_FIELDS = new Set([
      '_id', 'license', 'license_id', 'branch_id', 'user_id', 'customer_id',
      'supplier_id', 'item_id', 'category_id', 'tax_id', 'unit_id', 'variant_id',
      'role_id', 'plan_id', 'group_id', 'tax_group_id', 'parent_id'
    ]);
    
    // Field names that look like dates (comprehensive)
    const DATE_FIELDS = new Set([
      'createdAt', 'updatedAt', 'created_at', 'updated_at', 'expires',
      'created_date', 'updated_date', 'sale_date', 'receiving_date',
      'expense_date', 'expiry_date', 'register_date', 'login_date',
      'timestamp', 'date', 'datetime', 'time', 'start_time', 'end_time',
      'paid_at', 'opened_at', 'closed_at', 'modified_at', 'deleted_at'
    ]);
    
    const walk = (obj) => {
      if (Array.isArray(obj)) return obj.map(walk);
      if (!obj || typeof obj !== 'object') return obj;
      // Already-converted types: leave alone
      if (obj instanceof Date) return obj;
      if (obj._bsontype) return obj;
      
      const out = {};
      for (const [key, value] of Object.entries(obj)) {
        if (typeof value === 'string') {
          // Convert id-like string to ObjectId
          if ((key === '_id' || ID_FIELDS.has(key) || key.endsWith('_id')) && HEX24.test(value)) {
            try {
              out[key] = new ObjectId(value);
              continue;
            } catch (e) {
              out[key] = value;
              continue;
            }
          }
          // Convert any ISO date string to Date (aggressive for type preservation)
          // This ensures dates stay dates even in unexpected field names
          if (ISO_DATE.test(value)) {
            const d = new Date(value);
            if (!isNaN(d.getTime())) {
              out[key] = d;
              continue;
            }
          }
          out[key] = value;
        } else if (Array.isArray(value)) {
          out[key] = value.map(walk);
        } else if (value && typeof value === 'object') {
          out[key] = walk(value);
        } else {
          out[key] = value;
        }
      }
      return out;
    };
    
    return walk(doc);
  }

  // ============== RESTORE OPERATIONS ==============

  async _checkPendingWork(db) {
    // A detached replica can still contain the only copy of a sale.
    // Standalone tills also record markers, but have no sync history.
    const projection = { projection: { _id: 1 } };
    const sync = db.collection('_posnic_sync');
    if (await sync.findOne({ type: 'counter-v1', 'responses.0': { $exists: true } }, projection) ||
        (await sync.findOne({}, projection) && await db.collection('sync_outbox').findOne({}, projection))) {
      throw new Error('This device has pending sync work. Reconcile it first or restore to an empty installation.');
    }
  }

  async _checkUniqueIndexes(db, name, docs) {
    if (!docs.length) return;
    const source = db.collection(name);
    let indexes;
    try {
      indexes = (await source.listIndexes().toArray()).filter(spec => spec.unique && spec.name !== '_id_');
    } catch (error) {
      if (error.code === 26) return; // No destination collection yet.
      throw error;
    }
    if (!indexes.length) return;

    // Let MongoDB apply compound keys, array expansion, collation and partial
    // filters exactly as on the till. Never copy TTL expiry to the scratch data.
    const check = await db.createCollection('_posnic_restore_' + crypto.randomBytes(16).toString('hex'));
    try {
      for (const spec of indexes) {
        const options = { name: spec.name, unique: true };
        for (const field of ['collation', 'partialFilterExpression', 'sparse']) {
          if (spec[field] !== undefined) options[field] = spec[field];
        }
        await check.createIndex(spec.key, options);
      }
      let batch = [];
      for await (const row of source.find({}, { promoteValues: false, batchSize: 500 })) {
        batch.push(row);
        if (batch.length === 500) {
          await check.insertMany(batch);
          batch = [];
        }
      }
      if (batch.length) await check.insertMany(batch);
      for (let i = 0; i < docs.length; i += 500) await check.insertMany(docs.slice(i, i + 500));
    } catch (error) {
      if (error.code === 11000) {
        throw new Error('A unique field conflicts with another record. No records were added. Check the backup and this device before retrying.');
      }
      throw new Error('Could not check unique fields. No records were added. Check available space before retrying.');
    } finally {
      await check.drop();
    }
  }

  // A standalone database can rename only one collection at a time. Keep
  // the verified stages until the whole publication can be accounted for.
  async _identity(db, name) {
    const info = await db.listCollections({ name }).next();
    if (!info) return null;
    const id = info.info?.uuid?.toString('hex');
    if (!/^[a-f0-9]{32}$/.test(id)) throw new Error('Cannot identify restore collection');
    return id;
  }

  async _stageHash(collection, documents) {
    const hash = crypto.createHash('sha256');
    let count = 0;
    for await (const bytes of collection.find({}, { raw: true, sort: { _id: 1 } })) {
      hash.update(bytes);
      count++;
    }
    if (count !== documents) throw new Error('Incomplete restore stage');
    return hash.digest('hex');
  }

  async _recordPublication(db, staged, replace, digest) {
    const entries = [];
    for (const stage of staged) {
      const name = stage.collection.collectionName;
      const id = await this._identity(db, name);
      if (!id || !restoreStage.test(name)) throw new Error('Missing restore stage');
      entries.push({ name, id, target: stage.target, documents: stage.documents,
        hash: await this._stageHash(stage.collection, stage.documents),
        prior: await this._identity(db, stage.target) });
    }
    await this._checkPendingWork(db);
    const plan = { version: 1, database: this.dbName, digest, replace, entries };
    const temporary = this.restorePlan + '.' + crypto.randomBytes(12).toString('hex');
    // Own the temporary file before cleanup. Even a partial write can exhaust disk space.
    const fd = fs.openSync(temporary, 'wx', 0o600);
    try {
      try {
        fs.writeFileSync(fd, JSON.stringify(plan));
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      // Publish a complete plan exclusively before the first live write.
      fs.linkSync(temporary, this.restorePlan);
    } finally {
      try { fs.unlinkSync(temporary); } catch { /* Unlinked from recovery. */ }
    }
  }

  async _appendStage(db, stage, retry) {
    const target = db.collection(stage.target);
    const { BSON } = require('mongodb');
    let batch = [];
    const insert = async () => {
      if (batch.length) await target.insertMany(batch, { ordered: true, writeConcern: { j: true } });
      batch = [];
    };
    // Preserve exact BSON types and the IDs generated during staging.
    for await (const row of stage.collection.find({}, { promoteValues: false })) {
      if (retry) {
        const saved = await target.findOne({ _id: { $eq: row._id } }, { promoteValues: false });
        if (saved) {
          if (!BSON.serialize(saved).equals(BSON.serialize(row))) throw new Error('Restore record changed');
          continue;
        }
      }
      batch.push(row);
      if (batch.length === 500) await insert();
    }
    await insert();
  }

  async _publishStage(db, stage, replace, retry = false) {
    if (replace) {
      await stage.collection.rename(stage.target, { dropTarget: true, writeConcern: { j: true } });
      stage.published = true;
    } else {
      await this._appendStage(db, stage, retry);
    }
  }

  async recoverPublication(clearSession) {
    const stat = fs.lstatSync(this.restorePlan, { throwIfNoEntry: false });
    if (!stat) return;
    if (!stat.isFile() || this.isRunning || fs.existsSync(path.join(this.userDataPath, 'posnic-cloud.json')))
      throw new Error('Cannot recover a local restore on this device.');
    this.isRunning = true;
    let client;
    try {
      client = new (require('mongodb').MongoClient)(this.getMongoUri());
      const readPlan = () => this._readBackupFile(this.userDataPath, path.basename(this.restorePlan));
      const bytes = readPlan();
      const plan = JSON.parse(bytes.toString('utf8'));
      if (plan.version !== 1 || plan.database !== this.dbName || typeof plan.replace !== 'boolean' ||
          !/^[a-f0-9]{64}$/.test(plan.digest) || !Array.isArray(plan.entries) || !plan.entries.length)
        throw new Error('Invalid restore plan');
      const marker = path.join(this.userDataPath, 'restore-' + plan.digest + '.pending');
      if (!fs.lstatSync(marker).isFile()) throw new Error('Missing restore marker');
      await client.connect();
      const db = client.db(this.dbName);
      const pending = [];
      const seen = new Set();
      for (const entry of plan.entries) {
        const { name, target, id, prior, documents } = entry;
        if (typeof target !== 'string' || !target || !this._includedCollection({ name: target, type: 'collection' }) ||
            !restoreStage.test(name) || !/^[a-f0-9]{32}$/.test(id) || seen.has(name) || seen.has(target) ||
            !Number.isSafeInteger(documents) || documents < 0) throw new Error('Invalid restore stage');
        seen.add(name);
        seen.add(target);
        const current = await this._identity(db, target);
        const published = plan.replace && current === id;
        if (published) {
          if (await this._stageHash(db.collection(target), documents) !== entry.hash)
            throw new Error('Published records changed');
          continue;
        }
        if ((current !== prior && (plan.replace || prior !== null)) || await this._identity(db, name) !== id)
          throw new Error('Restore destination changed');
        const collection = db.collection(name);
        if (await this._stageHash(collection, documents) !== entry.hash) throw new Error('Restore stage changed');
        pending.push({ collection, target, documents });
      }
      if (pending.length) await this._checkPendingWork(db);
      for (const stage of pending) await this._publishStage(db, stage, plan.replace, true);
      const needsWizard = !(await db.collection('users').findOne({}, { projection: { _id: 1 } }));
      if (!readPlan().equals(bytes)) throw new Error('Restore plan changed');
      if (clearSession) await clearSession();
      fs.unlinkSync(this.restorePlan);
      if (!plan.replace) for (const stage of pending) await stage.collection.drop().catch(() => {});
      try { fs.unlinkSync(marker); } catch {
        console.warn('[BackupManager] Recovery copy remains protected from automatic expiry');
      }
      const rows = plan.entries.map(e => ({ name: e.target, documents: e.documents }));
      this.appendHistory({ status: 'restored', timestamp: new Date().toISOString(),
        collections: rows.length, totalDocuments: rows.reduce((n, row) => n + row.documents, 0),
        queuedForReview: BackupManager._queuedForReview(rows), dropExisting: plan.replace });
      return { needsWizard };
    } catch {
      throw new Error('Restore incomplete. Keep the shop closed. Preserve the device and original backup for recovery.');
    } finally {
      this.isRunning = false;
      await client?.close();
    }
  }

  async _writeRestore(db, collections, readDocuments, replace, beforePublish = () => {}) {
    const staged = [];
    let keepStages = false;
    const restored = [];
    let current;
    try {
      // A manifest may list pending replies or uploads before the records
      // they reference. Publish both queues last in Keep and Replace modes.
      // Otherwise a failed business write can also block the next restore.
      const isQueue = info => info.name === '_posnic_sync' || info.name === 'sync_outbox';
      const ordered = [...collections].sort((a, b) => Number(isQueue(a)) - Number(isQueue(b)));
      for (const info of ordered) {
        if (localAccess.has(info.name)) continue;
        current = info.name;
        const docs = readDocuments(info);
        const target = db.collection(current);
        const previous = await db.listCollections({ name: current }).next();
        if (previous && (previous.type !== 'collection' || previous.options?.capped ||
            previous.options?.timeseries || previous.options?.clusteredIndex)) {
          throw new Error('Cannot replace a special collection');
        }
        const indexes = replace && previous ? await target.listIndexes().toArray() : [];
        const name = '_posnic_restore_' + crypto.randomBytes(16).toString('hex');
        const collection = await db.createCollection(name, replace ? previous?.options || {} : {});
        staged.push({ collection, target: current, documents: docs.length });
        for (const spec of indexes) {
          if (spec.name === '_id_') continue;
          const { key, v, ns, ...settings } = spec;
          // MongoDB returns a text index using internal keys. Restore its
          // declared fields in the same position within any compound key.
          const fields = [];
          for (const [field, direction] of Object.entries(key)) {
            if (field === '_fts' && direction === 'text' && settings.weights) {
              for (const term of Object.keys(settings.weights)) fields.push([term, 'text']);
            } else if (field !== '_ftsx' || key._fts !== 'text') {
              fields.push([field, direction]);
            }
          }
          await collection.createIndex(fields, settings);
        }
        for (let i = 0; i < docs.length; i += 500) {
          await collection.insertMany(docs.slice(i, i + 500), { ordered: false, writeConcern: { j: true } });
        }
      }

      // A standalone server cannot switch several namespaces atomically.
      // Finish every insert and index build before switching any collection.
      // If a queue itself fails to switch, reconcile any published work
      // before retrying. Never bypass the pending-work check.
      // The copy can take minutes. A new offline sale or counter reply
      // during staging must prevent the switch.
      await this._checkPendingWork(db);
      if (staged.length) {
        await beforePublish(staged);
        keepStages = true;
      }
      for (const stage of staged) {
        current = stage.target;
        await this._publishStage(db, stage, replace);
        restored.push({ name: current, documents: stage.documents });
      }
      if (this.activeRestore) fs.unlinkSync(this.restorePlan);
      keepStages = false;
    } catch (error) {
      console.error('[BackupManager] Restore failed for', current, error.message);
      restored.push({ name: current, error: error.message });
    } finally {
      for (const stage of staged) {
        if (keepStages || stage.published) continue;
        try {
          await stage.collection.drop();
        } catch (error) {
          if (error.code !== 26) console.warn('[BackupManager] Could not remove temporary restore collection');
        }
      }
    }
    return restored;
  }

  // Standalone tills can produce outbox markers without ever syncing.
  // A queued record may already have reached the cloud before an interruption.
  static _queuedForReview(collections) {
    const count = name => collections.find(row => row?.name === name)?.documents;
    const queued = count('sync_outbox');
    const state = count('_posnic_sync');
    return Number.isSafeInteger(state) && state > 0 && Number.isSafeInteger(queued) && queued > 0 ? queued : 0;
  }

  static _restoreSyncState(docs) {
    // Never transfer the previous terminal's approvals, readiness or inbox.
    // Keep unsent replies bound to the original tenant, register and device.
    return docs.flatMap(doc => {
      if (doc._id === '__lan_authority') return [];
      if (doc.type === 'counter-v1') {
        if (!doc.responses?.length) return [];
        const { _id, type, tenantDb, deviceId, revision, key, responses } = doc;
        return [{ _id, type, tenantDb, deviceId, revision, key, responses }];
      }
      if (doc._id === '__status' && doc.replicaReady) {
        const copy = { ...doc, initialSyncComplete: false };
        delete copy.replicaReady;
        return [copy];
      }
      return [doc];
    });
  }

  /**
   * Restore database from a backup folder
   * @param {string} backupFolder - Absolute path to backup folder
   * @param {Object} options
   * @param {boolean} options.dropExisting - Drop collections before restore
   * @returns {Promise<{success, restored, error}>}
   */
  async restoreBackup(backupFolder, options = {}) {
    if (fs.existsSync(this.restorePlan)) {
      return { success: false, error: 'Restore interrupted. Restart to recover before continuing.' };
    }
    if (this.activeRequests) return { success: false, error: 'Wait for active requests to finish before restoring.' };
    if (this.isRunning) {
      return { success: false, error: 'A backup operation is in progress' };
    }
    
    this.isRunning = true;
    this.restoring = true;
    const startTime = Date.now();
    
    try {
      /*
       * Where this may read from - see _mayRestoreFrom.
       *
       * Checked before the folder is even looked at, because the check is about
       * whether we should be reading there at all, not about what is there.
       */
      if (!this._mayRestoreFrom(backupFolder)) {
        throw new Error(
          'Restore is limited to the backup folder or one you choose in the '
          + 'file picker. Use Browse to select this folder first.');
      }

      // Validate backup folder
      if (!fs.existsSync(backupFolder)) {
        throw new Error(`Backup folder not found: ${backupFolder}`);
      }
      
      backupFolder = fs.realpathSync(backupFolder);
      if (!this._mayRestoreFrom(backupFolder)) throw new Error('Backup folder changed');
      const manifestPath = path.join(backupFolder, 'manifest.json');
      if (!fs.existsSync(manifestPath)) {
        throw new Error('Invalid backup: manifest.json not found');
      }
      
      const manifestBytes = this._readBackupFile(backupFolder, 'manifest.json');
      const manifest = JSON.parse(manifestBytes.toString('utf8'));
      if (!Array.isArray(manifest.collections) || manifest.collections.some(c =>
        !c || typeof c.name !== 'string' || !c.name || restoreStage.test(c.name) || c.name.startsWith('system.') || /[\\/\0]/.test(c.name) || c.name === '..')) {
        throw new Error('Invalid backup collection manifest');
      }
      const checked = new Map();
      const hashes = [];
      let checkedDocuments = 0;
      let restoringExtensions = false;
      for (const c of manifest.collections) {
        if (checked.has(c.name)) throw new Error('Duplicate backup collection: ' + c.name);
        const file = path.join(backupFolder, `${c.name}.json.gz`);
        if (fs.existsSync(file) && !this._isInside(backupFolder, file)) throw new Error('Backup file escapes selected folder');
        // Validate every collection before any existing data can be replaced.
        if (c.error || !fs.existsSync(file)) throw new Error('Incomplete backup: ' + c.name);
        const json = zlib.gunzipSync(this._readBackupFile(backupFolder, c.name + '.json.gz')).toString('utf8');
        const actualHash = crypto.createHash('sha256').update(json).digest('hex');
        checked.set(c.name, actualHash);
        hashes.push(`${c.name}:${actualHash}`);
        if (c.hash && actualHash !== c.hash) {
          throw new Error('Backup checksum mismatch: ' + c.name);
        }
        const docs = require('bson').EJSON.parse(json, { relaxed: false });
        if (!Array.isArray(docs) || docs.some(d => !d || typeof d !== 'object' || Array.isArray(d)) ||
            (typeof c.documents === 'number' && docs.length !== c.documents)) {
          throw new Error('Invalid backup documents: ' + c.name);
        }
        checkedDocuments += docs.length;
        if (docs.length && c.name.startsWith('extension_') && !localAccess.has(c.name)) restoringExtensions = true;
      }
      // Recompute the export digest from actual contents before connecting.
      // Older exports without an aggregate digest retain per-file validation.
      if (manifest.version === '2.0' && manifest.format === 'ejson') {
        if (manifest.dataHash !== undefined &&
            crypto.createHash('sha256').update(hashes.sort().join('|')).digest('hex') !== manifest.dataHash) {
          throw new Error('Backup collection set checksum mismatch');
        }
        if (manifest.totalDocuments !== undefined && manifest.totalDocuments !== checkedDocuments) {
          throw new Error('Backup document total mismatch');
        }
      }
      const backupSize = this._getFolderSize(backupFolder);
      console.log(`[BackupManager] Restoring backup from ${manifest.timestamp} (${(backupSize / 1024 / 1024).toFixed(2)} MB)`);
      
      // Detect legacy v1 backups (broken ObjectId serialization).
      // Set a flag so we can post-process restored docs to convert string IDs back to ObjectIds.
      const isLegacyBackup = !manifest.version || manifest.version === '1.0' || manifest.format !== 'ejson';
      if (isLegacyBackup) {
        console.warn('[BackupManager] ⚠️  Legacy v1 backup detected - will attempt ID type repair during restore');
      }
      
      const { MongoClient } = require('mongodb');
      const client = new MongoClient(this.getMongoUri());
      await client.connect();
      
      try {
        // An immediate restart must not lose a restored sale, stock fence or
        // pending command after we tell the operator the restore succeeded.
        const db = client.db(this.dbName, restoringExtensions
          ? { writeConcern: { journal: true } }
          : undefined);
        await this._checkPendingWork(db);
        // A restored command history cannot be combined with a different set of sales.
        const replace = !!options.dropExisting && !restoringExtensions;
        const filter = restoringExtensions ? {} : { name: /^extension_/ };
        const existing = await db.listCollections(filter, { nameOnly: true }).toArray();
        for (const { name } of existing) {
          if (!name.startsWith('system.') &&
              await db.collection(name).findOne({}, { projection: { _id: 1 } })) {
            throw new Error('Restore to a separate empty installation to protect newer sales and extension activity.');
          }
        }
        const readDocuments = collInfo => {
          // A removable volume may have changed while connecting to Mongo.
          // Compare the exact input used for insertion, including legacy copies.
          const compressed = this._readBackupFile(backupFolder, collInfo.name + '.json.gz');
          const json = zlib.gunzipSync(compressed).toString('utf8');
          if (crypto.createHash('sha256').update(json).digest('hex') !== checked.get(collInfo.name)) {
            throw new Error('Backup changed after validation');
          }

          // Always use EJSON to parse - it handles both:
          //   - New EJSON backups ({"$oid": "...", "$date": "..."}): direct parse
          //   - Legacy string backups (plain hex strings, ISO dates): parse + repair
          const { EJSON } = require('bson');
          let docs = EJSON.parse(json, { relaxed: false });

          // For legacy v1 backups where ObjectIds were stored as plain strings
          // and dates as ISO strings, repair them to proper BSON types.
          // This ensures exact type preservation: ObjectId stays ObjectId, Date stays Date.
          if (isLegacyBackup && Array.isArray(docs)) {
            docs = docs.map(d => BackupManager._repairLegacyDoc(d));
          }

          if (collInfo.name === 'items') {
            // The old till may have synced after this copy was taken. A new
            // registration cannot prove that an unbound sale is still pending. Keep the movement for review without auto-upload.
            for (const row of docs) {
              const stock = row?._syncMeta?.stock;
              if (stock?.unbound === true) stock.cleanStart = false;
            }
          }
          if (collInfo.name === 'extension_installations') {
            for (const row of docs) {
              row.enabled = false;
              delete row.accessConsent;
              delete row.pendingAccessConsent;
            }
          }
          if (collInfo.name === '_posnic_sync') docs = BackupManager._restoreSyncState(docs);
          return docs;
        };

        // An unordered insert can commit the non-conflicting part of a batch
        // before reporting a duplicate. Check all collections before writing.
        // Re-read and verify each file again at insertion. This does not replace
        // MongoDB's unique constraints or lock out concurrent writers.
        if (!replace) {
          for (const info of manifest.collections) {
            if (localAccess.has(info.name)) continue;
            const docs = readDocuments(info);
            for (let i = 0; i < docs.length; i += 500) {
              const ids = docs.slice(i, i + 500).filter(d => Object.hasOwn(d, '_id')).map(d => d._id);
              if (ids.length && await db.collection(info.name).findOne(
                { _id: { $in: ids } }, { projection: { _id: 1 } }
              )) {
                throw new Error('Some backup records already exist on this device. No records were added. Restore to an empty installation to keep both copies.');
              }
            }
            await this._checkUniqueIndexes(db, info.name, docs);
          }
        }

        // An interrupted restore can leave a mixture of old and new records.
        // A later backup of that mixture must never expire the recovery source.
        const digest = crypto.createHash('sha256').update(manifestBytes).digest('hex');
        const marker = path.join(this.userDataPath, 'restore-' + digest + '.pending');
        const beforePublish = async staged => {
          if (this.activeRestore) return;
          try {
            fs.writeFileSync(marker, '', { flag: 'wx', mode: 0o600, flush: true });
          } catch (error) {
            if (error.code !== 'EEXIST' || !fs.lstatSync(marker).isFile()) throw error;
          }
          this.activeRestore = marker;
          await this._recordPublication(db, staged, replace, digest);
        };
        const restored = await this._writeRestore(
          db, manifest.collections, readDocuments, replace, beforePublish
        );
        const durationMs = Date.now() - startTime;
        const totalDocuments = restored.reduce((sum, r) => sum + (r.documents || 0), 0);
        const failures = restored.filter(r => r.error);
        const completed = restored.length - failures.length;
        if (!failures.length && this.activeRestore) {
          try {
            fs.unlinkSync(marker);
          } catch {
            console.warn('[BackupManager] Recovery copy remains protected from automatic expiry');
          }
        }
        let recovery;
        if (failures.length) {
          if (fs.existsSync(this.restorePlan)) {
            recovery = 'Restore incomplete. Keep this shop closed. Restart to recover the staged records before selling.';
          } else if (failures.some(r => r.name === '_posnic_sync' || r.name === 'sync_outbox')) {
            recovery = 'Restore incomplete. Keep this shop closed. Preserve both the backup and this device. Reconcile pending sync work before retrying or restore to an empty installation.';
          } else if (replace && completed === 0) {
            recovery = 'Restore incomplete. The replacement could not be confirmed. Check the backup, available space and pending sync work before retrying.';
          } else {
            recovery = 'Restore incomplete. Keep this shop closed. Review the data and retry from the same backup before selling.';
          }
        }
        
        this.appendHistory({
          timestamp: new Date().toISOString(),
          status: failures.length ? 'failed' : 'restored',
          ...(failures.length ? { error: 'Restore incomplete: ' + failures.map(r => r.name).join(', ') } : {}),
          source: backupFolder,
          collections: completed,
          ...(!failures.length && { queuedForReview: BackupManager._queuedForReview(restored) }),
          totalDocuments: totalDocuments,
          size: backupSize,
          durationMs: durationMs,
          dropExisting: replace
        });
        
        console.log(`[BackupManager] Restore ${failures.length ? 'incomplete' : 'complete'}: ${completed} collections, ${totalDocuments} docs, ${(backupSize / 1024 / 1024).toFixed(2)} MB, ${(durationMs / 1000).toFixed(1)}s`);
        
        return { 
          success: failures.length === 0,
          ...(recovery ? { error: recovery } : {}),
          restored, 
          manifest,
          size: backupSize,
          durationMs: durationMs,
          totalDocuments: totalDocuments
        };
      } finally {
        await client.close();
      }
    } catch (err) {
      console.error('[BackupManager] Restore failed:', err.message);
      return { success: false, error: err.message };
    } finally {
      this.restoring = fs.existsSync(this.restorePlan);
      this.activeRestore = null;
      this.isRunning = false;
    }
  }

  /**
   * List all available backups in the configured backup path
   * @returns {Promise<Array<{path, name, timestamp, size, manifest}>>}
   */
  listBackups() {
    const config = this.loadConfig();
    const backupRoot = config.path;
    
    if (!fs.existsSync(backupRoot)) {
      return [];
    }
    
    const backups = [];
    const folders = fs.readdirSync(backupRoot).filter(name => 
      name.startsWith('posnic-backup-')
    );
    
    for (const folder of folders) {
      const folderPath = path.join(backupRoot, folder);
      const manifestPath = path.join(folderPath, 'manifest.json');
      
      try {
        const stat = fs.statSync(folderPath);
        if (!stat.isDirectory()) continue;
        
        if (!fs.existsSync(manifestPath)) continue;
        const manifest = JSON.parse(this._readBackupFile(folderPath, 'manifest.json', backupRoot).toString('utf8'));
        if (!Array.isArray(manifest?.collections)) continue;

        // Calculate folder size
        const size = this._getFolderSize(folderPath);
        
        backups.push({
          path: folderPath,
          name: folder,
          timestamp: manifest ? manifest.timestamp : stat.mtime.toISOString(),
          size: size,
          collections: manifest ? manifest.collections.length : 0,
          queuedForReview: BackupManager._queuedForReview(manifest.collections),
          totalDocuments: manifest ? manifest.totalDocuments : 0,
          manifest: manifest
        });
      } catch (err) {
        console.error(`[BackupManager] Error reading backup ${folder}:`, err.message);
      }
    }
    
    // Sort by timestamp descending (newest first)
    backups.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
    return backups;
  }

  // ============== SCHEDULER ==============

  /**
   * Start the backup scheduler based on current config
   */
  startScheduler() {
    this.stopScheduler();
    
    const config = this.loadConfig();
    if (!config.enabled) {
      console.log('[BackupManager] Scheduler disabled in config');
      return;
    }
    
    console.log(`[BackupManager] Starting scheduler: ${config.frequency} at ${config.time}`);
    
    // Check every minute if it's time to run
    this.scheduleTimer = setInterval(() => {
      this._checkSchedule();
    }, 60 * 1000); // every 1 minute
    
    // Also check immediately on start (catch up if missed)
    setTimeout(() => this._checkSchedule(), 5000);
  }

  stopScheduler() {
    if (this.scheduleTimer) {
      clearInterval(this.scheduleTimer);
      this.scheduleTimer = null;
      console.log('[BackupManager] Scheduler stopped');
    }
  }

  _checkSchedule() {
    const config = this.loadConfig();
    if (!config.enabled || this.isRunning) return;
    
    const now = new Date();
    const lastBackup = config.lastBackup ? new Date(config.lastBackup) : null;
    
    let shouldRun = false;
    
    switch (config.frequency) {
      case 'hourly': {
        // Run if no backup or last backup was 1+ hour ago
        if (!lastBackup || (now - lastBackup) >= 60 * 60 * 1000) {
          shouldRun = true;
        }
        break;
      }
      case 'daily': {
        const [hh, mm] = (config.time || '02:00').split(':').map(Number);
        const todayScheduled = new Date(now);
        todayScheduled.setHours(hh, mm, 0, 0);
        
        // Run if current time >= scheduled time AND no backup today yet
        if (now >= todayScheduled) {
          if (!lastBackup || lastBackup < todayScheduled) {
            shouldRun = true;
          }
        }
        break;
      }
      case 'weekly': {
        const [hh, mm] = (config.time || '02:00').split(':').map(Number);
        const targetDow = config.dayOfWeek || 0;
        
        if (now.getDay() === targetDow) {
          const todayScheduled = new Date(now);
          todayScheduled.setHours(hh, mm, 0, 0);
          
          if (now >= todayScheduled) {
            // Run only if last backup was before this week's scheduled time
            if (!lastBackup || lastBackup < todayScheduled) {
              shouldRun = true;
            }
          }
        }
        break;
      }
    }
    
    if (shouldRun) {
      console.log('[BackupManager] Scheduled backup time reached - running backup');
      this.runBackup().catch(err => {
        console.error('[BackupManager] Scheduled backup failed:', err.message);
      });
    }
  }

  // ============== UTILITIES ==============

  _formatTimestamp(date) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
  }

  _retentionReceipt(folder) {
    const key = crypto.createHash('sha256').update(fs.realpathSync(folder)).digest('hex');
    const directory = path.join(this.userDataPath, 'backup-retention');
    if (fs.existsSync(directory) && !fs.lstatSync(directory).isDirectory()) {
      throw new Error('Invalid local retention directory');
    }
    return path.join(directory, key);
  }

  _ownsRetentionCopy(root, folder) {
    const receipt = this._retentionReceipt(folder);
    // The local ownership receipt is a single SHA-256 hex digest. Read
    // through the same verified descriptor, never reopen a checked path.
    let recorded;
    try {
      recorded = this._readBackupFile(path.dirname(receipt), path.basename(receipt), this.userDataPath, 64);
    } catch {
      return false;
    }
    const bytes = this._readBackupFile(folder, 'manifest.json', root);
    const digest = crypto.createHash('sha256').update(bytes).digest('hex');
    if (recorded.toString('utf8') !== digest) return false;
    if (fs.lstatSync(path.join(this.userDataPath, 'restore-' + digest + '.pending'), { throwIfNoEntry: false })) return false;
    const files = new Set(['manifest.json']);
    for (const row of JSON.parse(bytes.toString('utf8')).collections) files.add(row.name + '.json.gz');
    const entries = fs.readdirSync(folder, { withFileTypes: true });
    return entries.length === files.size && entries.every(entry => entry.isFile() && files.has(entry.name));
  }

  _cleanupOldBackups(rootPath, retentionDays) {
    if (!retentionDays || retentionDays <= 0) return;
    
    try {
      const cutoff = Date.now() - (retentionDays * 24 * 60 * 60 * 1000);
      const folders = fs.readdirSync(rootPath).filter(n => n.startsWith('posnic-backup-'));
      
      let removedCount = 0;
      for (const folder of folders) {
        const folderPath = path.join(rootPath, folder);
        try {
          const stat = fs.lstatSync(folderPath);
          if (stat.isDirectory() && stat.mtime.getTime() < cutoff && this._ownsRetentionCopy(rootPath, folderPath)) {
            if (this.deleteBackup(folderPath).success) removedCount++;
          }
        } catch (e) {
          // Skip on error
        }
      }
      
      if (removedCount > 0) {
        console.log(`[BackupManager] Cleaned up ${removedCount} old backup(s) older than ${retentionDays} days`);
      }
    } catch (err) {
      console.error('[BackupManager] Cleanup error:', err.message);
    }
  }

  _deleteFolder(folderPath) {
    if (fs.rmSync) {
      fs.rmSync(folderPath, { recursive: true, force: true });
    } else {
      fs.rmdirSync(folderPath, { recursive: true });
    }
  }

  _getFolderSize(folderPath) {
    let size = 0;
    try {
      const files = fs.readdirSync(folderPath);
      for (const file of files) {
        const filePath = path.join(folderPath, file);
        const stat = fs.lstatSync(filePath);
        if (stat.isSymbolicLink()) continue;
        if (stat.isFile()) {
          size += stat.size;
        } else if (stat.isDirectory()) {
          size += this._getFolderSize(filePath);
        }
      }
    } catch (e) {
      // Ignore errors
    }
    return size;
  }

  /**
   * Record that the user picked this folder in the main process's own dialog.
   *
   * Restore will accept it afterwards. Nothing a renderer sends can get a path
   * onto this list - only main.js calls this, and only with what the OS folder
   * picker returned.
   *
   * @param {string} folder
   */
  grantRestorePath(folder) {
    if (!folder) return;
    if (!this._grantedRestorePaths) this._grantedRestorePaths = new Set();
    this._grantedRestorePaths.add(fs.existsSync(folder) ? fs.realpathSync(folder) : path.resolve(folder));
  }

  /**
   * May a restore read from here?
   *
   * Either it is inside the configured backup root - the folder this
   * application writes its own backups to - or the user chose it themselves in
   * the dialog. A path the renderer simply made up is neither.
   *
   * @param {string} folder
   * @returns {boolean}
   */
  _mayRestoreFrom(folder) {
    if (!folder) return false;

    const resolved = fs.existsSync(folder) ? fs.realpathSync(folder) : path.resolve(folder);
    if (this._grantedRestorePaths && this._grantedRestorePaths.has(resolved)) return true;

    // A folder inside one the user picked counts: the dialog selects the parent
    // and the backups sit in dated folders beneath it.
    for (const granted of this._grantedRestorePaths || []) {
      if (this._isInside(granted, resolved)) return true;
    }

    try {
      return this._isInside(this.loadConfig().path, resolved);
    } catch (err) {
      return false;
    }
  }

  /**
   * Is `target` the root itself, or somewhere beneath it?
   *
   * Resolved to absolute paths first, so a relative path or one containing ".."
   * is answered on where it actually lands rather than on how it is spelled.
   *
   * @param {string} root    the directory that is allowed
   * @param {string} target  the directory being asked about
   * @returns {boolean}
   */
  _isInside(root, target) {
    if (!root || !target) return false;

    const from = fs.existsSync(root) ? fs.realpathSync(root) : path.resolve(root);
    const to = fs.existsSync(target) ? fs.realpathSync(target) : path.resolve(target);
    if (from === to) return true;

    const rel = path.relative(from, to);

    // ".." means it climbed out; an absolute result means a different drive.
    return Boolean(rel)
      && !rel.startsWith('..' + path.sep)
      && rel !== '..'
      && !path.isAbsolute(rel);
  }

  /**
   * Delete a specific backup folder
   */
  deleteBackup(backupPath) {
    try {
      const config = this.loadConfig();

      /*
       * Must be inside the configured backup root - checked by walking the
       * path, not by comparing the strings.
       *
       * This was normalize().startsWith(), which passes for any sibling whose
       * name merely begins with the root's: with a root of PosnicBackups, the
       * separate folder PosnicBackups-OLD reads as "inside" and gets deleted.
       * path.relative answers the question actually being asked - it returns a
       * path starting with ".." when the target is somewhere else, and an
       * absolute path when the two are on different drives.
       *
       * This is reached from renderer IPC and it deletes folders recursively,
       * so getting the boundary right is the whole of the safety here.
       */
      if (!this._isInside(config.path, backupPath)) {
        return { success: false, error: 'Invalid backup path (outside backup root)' };
      }

      if (!fs.existsSync(backupPath)) {
        return { success: false, error: 'Backup folder does not exist' };
      }
      
      const root = fs.realpathSync(config.path);
      const target = fs.realpathSync(backupPath);
      if (target === root || !this._isInside(root, target) || path.dirname(target) !== root || fs.lstatSync(backupPath).isSymbolicLink()) {
        return { success: false, error: 'Invalid backup path (outside backup root or root itself)' };
      }
      const manifest = JSON.parse(fs.readFileSync(path.join(target, 'manifest.json'), 'utf8'));
      if (!path.basename(target).startsWith('posnic-backup-') || !Array.isArray(manifest.collections) || !manifest.timestamp) {
        return { success: false, error: 'Invalid backup manifest' };
      }
      const receipt = this._retentionReceipt(target);
      this._deleteFolder(target);
      try { fs.unlinkSync(receipt); } catch (error) {
        if (error.code !== 'ENOENT') console.warn('[BackupManager] Could not remove retention receipt');
      }

      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  }
}

module.exports = BackupManager;
