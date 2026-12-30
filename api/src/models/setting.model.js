const { searchPattern, emailMatch } = require('../utils/safe-search');
const BaseModel = require('./base.model');
const { ObjectId } = require('mongodb');
const fs = require('fs');
const path = require('path');
const { secretUpdate } = require('../services/settings-groups');
const { recordAudit } = require('../utils/audit-trail');
const { publicPageUrl } = require('../utils/public-url');
const onlineOrdering = require('../utils/online-ordering');

const assistSwitch = require('../utils/ai-assist-switch');

class SettingModel extends BaseModel {
  constructor() {
    super('branches');
    this.taxCollection = 'grouptax';
    this.denomCollection = 'denomination';
    this.tableOrderCollection = 'tableorder';
    this.paymentCollection = 'payment_method';
    this.backupCollection = 'recycle_bin';
    // Collection that stores unit definitions (mirrors PHP self::$unitCollection)
    this.unitCollection = 'unit';
    this.branchId = null;
    this.licenseId = null;
    this.user = null;
    this.fallbackTaxPath = path.join(
      __dirname,
      '..',
      '..',
      'posnicprodb',
      'PosnicPro',
      'PosnicPro.grouptax.json'
    );
    this.cachedFallbackTax = null;
  }

  setContext({ branchId = null, licenseId = null, user = null, ip = null, userAgent = null } = {}) {
    this.branchId = branchId;
    this.licenseId = licenseId;
    this.user = user;
    /* Where the request came from. Only the audit trail uses these, and only
       for the handful of events where "from where" is the whole question. */
    this.ip = ip;
    this.userAgent = userAgent;
    this.branchName = null; // Will be loaded lazily when needed
  }

  async getBranchName() {
    if (this.branchName) return this.branchName;
    if (!this.branchId) return '';

    try {
      const branchCollection = await this.getCollection('branches');
      const branch = await branchCollection.findOne(
        { _id: this.normalizeId(this.branchId) },
        { projection: { branch_name: 1 } }
      );
      this.branchName = branch?.branch_name || '';
      return this.branchName;
    } catch (error) {
      console.error('Error fetching branch name:', error);
      return '';
    }
  }

  normalizeId(value) {
    if (!value) return value;
    try {
      return new ObjectId(value);
    } catch (err) {
      return value;
    }
  }

  buildFilter(extra = {}) {
    const filter = { ...extra };
    if (this.branchId) {
      filter.branch_id = this.normalizeId(this.branchId);
    }
    if (this.licenseId) {
      filter.license = this.normalizeId(this.licenseId);
    }
    return filter;
  }

  loadFallbackTaxData() {
    if (this.cachedFallbackTax) {
      return this.cachedFallbackTax;
    }
    try {
      if (fs.existsSync(this.fallbackTaxPath)) {
        const raw = fs.readFileSync(this.fallbackTaxPath, 'utf-8');
        this.cachedFallbackTax = JSON.parse(raw);
      } else {
        this.cachedFallbackTax = [];
      }
    } catch (error) {
      console.error('Failed to load fallback tax data:', error);
      this.cachedFallbackTax = [];
    }
    return this.cachedFallbackTax;
  }

  formatTaxDocument(doc) {
    if (!doc) return null;
    const fieldsArray = Array.isArray(doc.tax_fields)
      ? doc.tax_fields
      : doc.tax_fields
        ? [doc.tax_fields]
        : [];

    return {
      tax_id: doc._id?.toString?.() || doc._id?.$oid || doc.tax_fields?.tax_id?.$oid || '',
      tax_name: doc.name || doc.tax_fields?.tax_name || 'Tax',
      tax_value: doc.tax_value || doc.rate || doc.tax_fields?.tax_value || 0,
      tax_fields: fieldsArray,
      branch_id: doc.branch_id?.toString?.() || doc.branch_id?.$oid || null,
      tax_group: doc.tax_group || 'all',
    };
  }

  getFallbackTaxList(taxGroup = 'all') {
    const branchId = this.branchId ? this.branchId.toString() : null;
    const raw = this.loadFallbackTaxData();

    return raw
      .map((doc) => this.formatTaxDocument(doc))
      .filter(Boolean)
      .filter((doc) => !branchId || doc.branch_id === branchId)
      .filter((doc) => taxGroup === 'all' || doc.tax_group === taxGroup);
  }

  /**
   * PHP: getDefaultCustomerModel()
   * Get default customer details by ID
   */
  async getDefaultCustomer(customerId, { checkout = false } = {}) {
    try {
      const licenseFilter = this.licenseId ? { license: this.normalizeId(this.licenseId) } : {};
      const branches = this.branchId ? await this.getCollection('branches') : null;
      const fieldSettings = branches
        ? await branches.findOne(
            { _id: this.normalizeId(this.branchId), ...licenseFilter },
            { projection: { sales_customer_fields: 1, default_customer: 1 } }
          )
        : null;
      let configured;
      if (checkout) {
        if (!this.licenseId || !fieldSettings) {
          return { status: false, data: null, message: 'Branch not found' };
        }
        if (fieldSettings.default_customer) {
          const customers = await this.getCollection('customers');
          configured = await customers.findOne({
            _id: this.normalizeId(fieldSettings.default_customer),
            ...licenseFilter,
          });
        }
        customerId = configured?._id;
      }
      /*
       * Self-heal (owner ask): a branch without a configured default
       * customer sells to Walk-In. Asked with no id, find - or create -
       * this branch's Walk-in and repoint the branch doc, instead of
       * failing every till on that branch with "Customer ID is required".
       */
      if (!customerId && this.branchId) {
        const customersHeal = await this.getCollection('customers');
        const healLicense = this.licenseId ? { license: this.normalizeId(this.licenseId) } : {};
        const branchIdNorm = this.normalizeId(this.branchId);
        let walkin = await customersHeal.findOne({
          branch_id: branchIdNorm,
          name: { $regex: /^walk[- ]?in(?: customer)?$/i },
          ...healLicense,
        });
        if (!walkin) {
          const now = new Date();
          const seed = {
            branch_id: branchIdNorm,
            name: 'Walk-in Customer',
            date: now,
            phone: '',
            // No email key: customers carries a unique sparse index on it.
            address: '',
            sortname: '',
            country: '',
            state: '',
            city: '',
            gst: 'disable',
            gst_number: '',
            gst_type: 'consumer',
            created_date: now,
            updated_date: now,
          };
          if (this.licenseId) seed.license = this.normalizeId(this.licenseId);
          const ins = await customersHeal.insertOne(seed);
          walkin = { ...seed, _id: ins.insertedId };
        }
        try {
          // Never overwrite a concurrent default change in Settings.
          if (fieldSettings && this.licenseId)
            await branches.updateOne(
              {
                _id: branchIdNorm,
                ...healLicense,
                default_customer: fieldSettings.default_customer ?? null,
              },
              { $set: { default_customer: walkin._id, updated_date: new Date() } }
            );
        } catch (e) {
          /* pointer update is best-effort - the lookup below still answers */
        }
        customerId = walkin._id;
      }

      if (!customerId) {
        return {
          status: false,
          data: null,
          message: 'Customer ID is required',
        };
      }

      let customer = configured;
      if (!customer) {
        // Only a scalar identifier may reach the database, including explicit settings lookups.
        if (typeof customerId !== 'string' && !(customerId instanceof ObjectId)) {
          return { status: false, data: null, message: 'Customer not found' };
        }
        const id = String(customerId);
        const customersCollection = await this.getCollection('customers');
        customer = await customersCollection.findOne({
          _id: this.normalizeId(id),
          ...licenseFilter,
        });
      }

      if (!customer) {
        return {
          status: false,
          data: null,
          message: 'Customer not found',
        };
      }

      const defaultCustomer = {
        customer_id: customer._id?.toString?.() || customer._id,
        customer_name: customer.name || '',
        customer_address: customer.address || '',
        customer_phone: customer.phone || '',
        customer_email: customer.email || '',
        customer_state: customer.state || '',
        customer_country: customer.country || '',
        customer_gst_type: customer.gst_type || '',
        customer_partial: customer.partial_balance ?? false,
        customer_gst_number: customer.gst_number || '',
        customer_balance: customer.balance ?? 0.0,
      };

      return {
        status: true,
        data: {
          customer_id: customer._id?.toString?.() || customer._id,
          customer_name: customer.name || '',
          customer: defaultCustomer,
          sales_customer_fields: fieldSettings?.sales_customer_fields ?? null,
        },
        message: 'success',
      };
    } catch (error) {
      console.error('Error in getDefaultCustomer:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  /**
   * PHP: getDefaultSupplierModel()
   * Get default supplier details by ID
   */
  async getDefaultSupplier(supplierId) {
    /*
     * Heal like the customer: with a branch context a missing id resolves
     * to the branch's General Supplier - found or created, branch doc
     * repointed. Contextless still refuses below.
     */
    if (!supplierId && this.branchId) {
      try {
        const suppliers = await this.getCollection('suppliers');
        const healLicense = this.licenseId ? { license: this.normalizeId(this.licenseId) } : {};
        const branchIdNorm = this.normalizeId(this.branchId);
        let general = await suppliers.findOne({
          branch_id: branchIdNorm,
          name: { $regex: /general supplier/i },
          ...healLicense,
        });
        if (!general) {
          const now = new Date();
          const seed = {
            branch_id: branchIdNorm,
            name: 'General Supplier',
            email: `anonymous-supplier-${branchIdNorm}@posnic.local`,
            phone: '',
            address: '',
            sortname: '',
            country: '',
            state: '',
            city: '',
            gst: 'disable',
            gst_number: '',
            gst_type: 'consumer',
            created_date: now,
            updated_date: now,
          };
          if (this.licenseId) seed.license = this.normalizeId(this.licenseId);
          const ins = await suppliers.insertOne(seed);
          general = { ...seed, _id: ins.insertedId };
        }
        try {
          const branches = await this.getCollection('branches');
          await branches.updateOne(
            { _id: branchIdNorm, ...healLicense },
            { $set: { default_supplier: general._id, updated_date: new Date() } }
          );
        } catch (e) {
          /* best-effort pointer */
        }
        supplierId = general._id;
      } catch (e) {
        /* fall through to the plain refusal below */
      }
    }

    if (!supplierId) {
      return {
        status: false,
        data: null,
        message: 'Supplier ID is required',
      };
    }

    try {
      const suppliersCollection = await this.getCollection('suppliers');
      const licenseFilter = this.licenseId ? { license: this.normalizeId(this.licenseId) } : {};

      const supplier = await suppliersCollection.findOne({
        _id: this.normalizeId(supplierId),
        ...licenseFilter,
      });

      if (!supplier) {
        // Repair only this branch's saved default, never an arbitrary requested
        // supplier or a foreign tenant's record. Reuse the normal default path.
        if (this.branchId && this.licenseId) {
          const branches = await this.getCollection('branches');
          const branch = await branches.findOne({
            _id: this.normalizeId(this.branchId),
            ...licenseFilter,
          });
          if (branch?.default_supplier && String(branch.default_supplier) === String(supplierId)) {
            return this.getDefaultSupplier(null);
          }
        }
        return {
          status: false,
          data: null,
          message: 'Supplier not found',
        };
      }

      const defaultSupplier = {
        supplier_id: supplier._id?.toString?.() || supplier._id,
        supplier_name: supplier.name || '',
        supplier_address: supplier.address || '',
        supplier_phone: supplier.phone || '',
        supplier_email: supplier.email || '',
        supplier_state: supplier.state || '',
        supplier_gst_type: supplier.gst_type || '',
        supplier_gst_number: supplier.gst_number || '',
      };

      return {
        status: true,
        data: {
          supplier_id: supplier._id?.toString?.() || supplier._id,
          supplier_name: supplier.name || '',
          supplier: defaultSupplier,
        },
        message: 'success',
      };
    } catch (error) {
      console.error('Error in getDefaultSupplier:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async getDefaultCustomerSupplier(customerId, supplierId) {
    /*
     * Branch switch lands here with whatever the previous branch left in
     * localStorage - possibly nothing. With a branch context BOTH defaults
     * self-heal: the customer through the Walk-in heal, the supplier below.
     */
    if (!customerId && this.branchId) {
      const healed = await this.getDefaultCustomer('');
      if (healed.status && healed.data && healed.data.customer_id) {
        customerId = healed.data.customer_id;
      }
    }
    if ((!customerId || !supplierId) && !this.branchId) {
      return {
        status: false,
        data: null,
        message: 'Customer and supplier ids are required',
      };
    }
    // (supplier may be empty - with a branch context it self-heals below)

    try {
      const [customersCollection, suppliersCollection] = await Promise.all([
        this.getCollection('customers'),
        this.getCollection('suppliers'),
      ]);

      /*
       * Self-heal on branch switch (owner report): a branch without a
       * default supplier gets its General Supplier found or created and
       * the branch doc repointed - same medicine as the Walk-in customer.
       */
      if (!supplierId && this.branchId) {
        const healLicense = this.licenseId ? { license: this.normalizeId(this.licenseId) } : {};
        const branchIdNorm = this.normalizeId(this.branchId);
        let general = await suppliersCollection.findOne({
          branch_id: branchIdNorm,
          name: { $regex: /general supplier/i },
          ...healLicense,
        });
        if (!general) {
          const now = new Date();
          const seed = {
            branch_id: branchIdNorm,
            name: 'General Supplier',
            // suppliers carries a unique index on email - unique per branch.
            email: `anonymous-supplier-${branchIdNorm}@posnic.local`,
            phone: '',
            address: '',
            sortname: '',
            country: '',
            state: '',
            city: '',
            gst: 'disable',
            gst_number: '',
            gst_type: 'consumer',
            created_date: now,
            updated_date: now,
          };
          if (this.licenseId) seed.license = this.normalizeId(this.licenseId);
          const ins = await suppliersCollection.insertOne(seed);
          general = { ...seed, _id: ins.insertedId };
        }
        try {
          const branches = await this.getCollection('branch');
          await branches.updateOne(
            { _id: branchIdNorm },
            { $set: { default_supplier: general._id } }
          );
        } catch (e) {
          /* pointer update is best-effort */
        }
        supplierId = general._id;
      }

      const licenseFilter = this.licenseId ? { license: this.normalizeId(this.licenseId) } : {};

      const [customer, supplier] = await Promise.all([
        customersCollection.findOne({
          _id: this.normalizeId(customerId),
          ...licenseFilter,
        }),
        suppliersCollection.findOne({
          _id: this.normalizeId(supplierId),
          ...licenseFilter,
        }),
      ]);

      if (!customer || !supplier) {
        return {
          status: false,
          data: null,
          message: 'Not found',
        };
      }

      const defaultCustomer = {
        customer_id: customer._id?.toString?.() || customer._id,
        customer_name: customer.name || '',
        customer_address: customer.address || '',
        customer_phone: customer.phone || '',
        customer_email: customer.email || '',
        customer_state: customer.state || '',
        customer_gst_type: customer.gst_type || '',
        customer_gst_number: customer.gst_number || '',
      };

      const defaultSupplier = {
        supplier_id: supplier._id?.toString?.() || supplier._id,
        supplier_name: supplier.name || '',
        supplier_address: supplier.address || '',
        supplier_phone: supplier.phone || '',
        supplier_email: supplier.email || '',
        supplier_state: supplier.state || '',
        supplier_gst_type: supplier.gst_type || '',
        supplier_gst_number: supplier.gst_number || '',
      };

      return {
        status: true,
        data: {
          customer_id: defaultCustomer.customer_id,
          customer_name: defaultCustomer.customer_name,
          supplier_id: defaultSupplier.supplier_id,
          supplier_name: defaultSupplier.supplier_name,
          customer: defaultCustomer,
          supplier: defaultSupplier,
        },
        message: 'success',
      };
    } catch (error) {
      console.error('Error in getDefaultCustomerSupplier:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  /**
   * PHP: getThemeSettings()
   * Fetch theme/appearance settings for the current branch & license.
   * Returns: { status: boolean, data: { theme_settings }, message }
   */
  async getThemeSettings() {
    try {
      const collection = await this.getCollection();

      const branchId = this.normalizeId(this.branchId);
      const licenseId = this.normalizeId(this.licenseId);

      if (!branchId || !licenseId) {
        return {
          status: false,
          data: null,
          message: 'Branch and license context required',
        };
      }

      const setting = await collection.findOne(
        { _id: branchId, license: licenseId },
        { projection: { theme_settings: 1 } }
      );

      // A branch can exist before anyone chooses a theme. Null tells the UI
      // to use shipped defaults without persisting them as a preference.
      if (setting) {
        return {
          status: true,
          data: { theme_settings: setting.theme_settings ?? null },
          message: 'Theme settings retrieved',
        };
      }

      return {
        status: false,
        data: null,
        message: 'No theme settings found',
      };
    } catch (error) {
      console.error('Error in getThemeSettings:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async getBackupTable(params = {}, options = {}) {
    try {
      const collection = await this.getCollection(this.backupCollection);
      const limit =
        Number.isFinite(parseInt(options.limit, 10)) && parseInt(options.limit, 10) > 0
          ? parseInt(options.limit, 10)
          : 5;
      const page =
        Number.isFinite(parseInt(options.page, 10)) && parseInt(options.page, 10) > 0
          ? parseInt(options.page, 10)
          : 1;

      const branchIds = Array.isArray(params.branchIds) ? params.branchIds : [];
      const branchObjectIds = branchIds
        .map((id) => {
          try {
            return new ObjectId(id);
          } catch (error) {
            return null;
          }
        })
        .filter(Boolean);

      const timeZone = this.user?.settings?.time_zone || this.timeZone || 'Asia/Kolkata';
      const fromTimestamp = BaseModel.startingDate(
        params.startingDate ||
          params.starting_date ||
          new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
        timeZone
      );
      const toTimestamp = BaseModel.endingDate(
        params.endingDate || params.ending_date || new Date(),
        timeZone
      );

      const dateFilter = {
        document_backup_date: {
          $gte: new Date(fromTimestamp || 0),
          $lte: new Date(toTimestamp || Date.now()),
        },
      };

      // Sync-only deletion markers have no recoverable document body.
      const andConditions = [
        dateFilter,
        { document_name: params.table },
        { body_discarded: { $ne: true } },
      ];

      if (params.table === 'items' && branchObjectIds.length) {
        // Items may have branch_access array
        andConditions.push({
          'branch_access.branch_id': { $in: branchObjectIds },
        });
      } else if (params.table === 'branches') {
        // no branch filter for branches table
      } else if (branchObjectIds.length) {
        // All other tables including users use branch_id field
        // Users backup stores branch_id from current session, not branch_access array
        andConditions.push({
          branch_id: { $in: branchObjectIds },
        });
      }

      if (this.licenseId) {
        // Ensure license is ObjectId
        andConditions.push({
          license: this.normalizeId(this.licenseId),
        });
      }

      // Only add field filter if both selectField and inputField have values
      if (params.selectField && params.inputField && params.inputField.trim()) {
        andConditions.push({
          [params.selectField]: params.inputField.trim(),
        });
      }

      const filter = andConditions.length > 1 ? { $and: andConditions } : andConditions[0] || {};

      console.log('🗄️ getBackupTable - Input params:', {
        table: params.table,
        branchIds: params.branchIds,
        selectField: params.selectField,
        inputField: params.inputField,
        startingDate: params.startingDate,
        endingDate: params.endingDate,
      });
      console.log(
        '🗄️ getBackupTable - branchObjectIds type check:',
        branchObjectIds.map((id) => ({ value: id.toString(), isObjectId: id instanceof ObjectId }))
      );
      console.log('🗄️ getBackupTable - license type:', {
        value: this.licenseId?.toString(),
        isObjectId: this.normalizeId(this.licenseId) instanceof ObjectId,
      });
      console.log('🗄️ getBackupTable - andConditions:', JSON.stringify(andConditions, null, 2));
      console.log('🗄️ getBackupTable - Final Filter:', JSON.stringify(filter, null, 2));
      console.log('🗄️ getBackupTable - Collection:', this.backupCollection);

      // Debug: Check what users backups exist in recycle_bin
      if (params.table === 'users') {
        const testDocs = await collection.find({ document_name: 'users' }).limit(3).toArray();
      }

      const cursor = await collection.find(filter, {
        sort: { document_backup_date: -1, _id: -1 },
        skip: (page - 1) * limit,
        limit,
      });
      const list = await cursor.toArray();
      const total = await collection.countDocuments(filter);

      console.log('🗄️ getBackupTable - Query result:', {
        total,
        listCount: list.length,
        page,
        limit,
        skip: (page - 1) * limit,
        sampleDoc: list[0]
          ? {
              _id: list[0]._id,
              document_name: list[0].document_name,
              branch_id: list[0].branch_id?.toString(),
              has_branch_access: !!list[0].branch_access,
            }
          : null,
      });

      return {
        status: true,
        data: {
          total,
          current_page: page,
          total_pages: Math.ceil(total / limit),
          per_page: limit,
          list: list.map((item) => BaseModel.simplifyFields(item)),
        },
        message: 'success',
      };
    } catch (error) {
      console.error('Error in SettingModel.getBackupTable:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  /**
   * Update general settings for the branch
   * @param {Object} data - Settings data
   * @returns {Promise<Object>} - Result of the operation
   */
  async editGeneralSetting(data) {
    try {
      const collection = await this.getCollection();
      const region = require('../utils/branch-country')({ country: data.setting_country });
      const unit = require('../json/currency.json').currency.find((entry) =>
        data.currency_setting
          ? entry.value === data.currency_setting
          : entry.text === require('../json/country_currency.json')[region]
      );
      const symbol = data.currencyText?.trim() || unit?.symbol || data.currency_type?.trim() || '';
      const currency_type = [
        {
          currency_text: data.currencyTextname?.trim() || unit?.text || '',
          currency_sign: symbol,
        },
      ];

      let sortname = '';
      try {
        const countriesJsonPath = path.join(
          __dirname,
          '..',
          '..',
          '..',
          'api',
          'src',
          'json',
          'countries.json'
        );
        const countriesData = JSON.parse(fs.readFileSync(countriesJsonPath, 'utf8'));
        const country = data.setting_country;
        const countryMatch = countriesData.countries?.find((c) => c.value === country);
        if (countryMatch?.sortname) {
          sortname = countryMatch.sortname;
        }
      } catch (err) {
        console.warn('Could not load countries.json for sortname lookup:', err.message);
      }

      const hardware_weight_machine_enable =
        data.hardware_weight_machine_enable === 'true' ||
        data.hardware_weight_machine_enable === true;

      /*
       * The PIN lock is a shop-wide decision, so it is stored on the branch
       * rather than per machine: a shop that wants its tills locked wants all
       * of them locked, and one till opting out would be the one left open.
       *
       * Off unless a shop turns it on. An update should never start demanding
       * a PIN nobody has been given.
       */
      const till_lock_enable = data.till_lock_enable === 'true' || data.till_lock_enable === true;

      // 0 means "only when asked" - no idle locking. Capped so a typo cannot
      // set a lock four hours away and quietly disable the thing.
      let till_lock_idle_minutes = parseInt(data.till_lock_idle_minutes, 10);
      if (isNaN(till_lock_idle_minutes) || till_lock_idle_minutes < 0) {
        till_lock_idle_minutes = 0;
      }
      till_lock_idle_minutes = Math.min(till_lock_idle_minutes, 120);

      /*
       * HOW MANY OPEN ORDERS ONE TABLE MAY HAVE.
       *
       * Owner: "by default one order per tabel... multiple order or only one
       * order or maximum number of order. keep the settings."
       *
       *   1   one open order per table. The default, and what a restaurant
       *       floor means by "table five" - one bill, added to as the meal
       *       goes on.
       *   0   no limit. Some shops genuinely run a ticket per round, or per
       *       person, and the till must not argue with them.
       *   N   at most N.
       *
       * Defaulted to 1 rather than 0 on purpose. Two orders on one table was
       * reported as a BUG from a live floor - a double tap made two, and
       * cancelling one cancelled both - so the shape a shop expects without
       * being asked is one.
       */
      let table_order_limit = parseInt(data.table_order_limit, 10);
      if (isNaN(table_order_limit) || table_order_limit < 0) {
        table_order_limit = 1;
      }
      /* Capped so a typo cannot make the limit meaningless while still
         reading as a limit. */
      table_order_limit = Math.min(table_order_limit, 99);

      /*
       * Staff clock-in / attendance. On unless the shop turns it off - the
       * shift system shipped live, so an update (or an old client that does
       * not send the field) must not take the clock button away from shops
       * already using it. Only an explicit 'false' disables it.
       */
      const staff_shifts_enable = !(
        data.staff_shifts_enable === 'false' || data.staff_shifts_enable === false
      );

      // Tips at clock-out: hospitality-only, so OFF unless the shop turns it
      // on. The roster is generally useful, so it follows the shifts pattern:
      // on unless explicitly disabled.
      const sales_team_enable =
        data.sales_team_enable === true || data.sales_team_enable === 'true';
      const staff_tips_enable =
        data.staff_tips_enable === 'true' || data.staff_tips_enable === true;
      const staff_roster_enable = !(
        data.staff_roster_enable === 'false' || data.staff_roster_enable === false
      );

      /*
       * Cash register sessions. On unless the shop turns it off - registers
       * shipped live, so shops using them must feel nothing. Off means the
       * whole register apparatus steps aside: no selection at login, no gate
       * before a sale, no register menu. Selling must never be blocked by a
       * module the shop does not use.
       */
      const cash_register_enable = !(
        data.cash_register_enable === 'false' || data.cash_register_enable === false
      );

      /*
       * Module On/Off switches. All default ON (only an explicit 'false'
       * disables) because every one of these surfaces shipped live and
       * visible - an update must never hide a section a shop already uses.
       * Off hides menus and sections; it never touches data.
       */
      const offOnly = (v) => !(v === 'false' || v === false);
      const module_tax_enable = offOnly(data.module_tax_enable);
      const module_credit_enable = offOnly(data.module_credit_enable);
      const module_marketing_enable = offOnly(data.module_marketing_enable);
      const module_messaging_enable = offOnly(data.module_messaging_enable);
      const module_channels_enable = offOnly(data.module_channels_enable);
      const module_online_ordering_enable = offOnly(data.module_online_ordering_enable);
      const module_kiosk_enable = offOnly(data.module_kiosk_enable);
      const module_ai_assist_enable = assistSwitch(data.module_ai_assist_enable);
      const module_captain_enable = offOnly(data.module_captain_enable);
      const module_delivery_partners_enable = offOnly(data.module_delivery_partners_enable);
      const module_webshop_enable = offOnly(data.module_webshop_enable);
      const module_recyclebin_enable = offOnly(data.module_recyclebin_enable);
      const module_themes_enable = offOnly(data.module_themes_enable);
      const module_cashbook_enable = offOnly(data.module_cashbook_enable);
      const module_demo_data_enable = offOnly(data.module_demo_data_enable);
      const quick_sale_enable = offOnly(data.quick_sale_enable);
      const quotes_enable = offOnly(data.quotes_enable);
      const invoices_enable = offOnly(data.invoices_enable);

      /*
       * Two different forms save through here now: the Module On/Off tab
       * (sends every toggle) and the merged Branch edit page (sends none of
       * them). A toggle key ABSENT from the payload must be left untouched -
       * writing its parse default instead silently reset Tips/PIN-lock every
       * time the shop saved its address (a live bug the presence gate fixes).
       */
      const ifSent = (key, value) => (data[key] !== undefined ? { [key]: value } : {});

      /*
       * The branch being edited. The merged Branch edit page names a target
       * (any branch of THIS license - the license filter stays in the query);
       * absent, the session branch, exactly as before.
       */
      const targetBranchId =
        data.target_branch_id && /^[0-9a-fA-F]{24}$/.test(String(data.target_branch_id))
          ? data.target_branch_id
          : this.branchId;

      const registerUpdate = {};
      const registerFilter = {};
      if (Array.isArray(data.register)) {
        const existingDoc = await collection.findOne(
          { _id: this.normalizeId(targetBranchId), license: this.normalizeId(this.licenseId) },
          { projection: { register: 1 } }
        );
        if (!existingDoc) return { status: false, message: 'Branch not found' };
        const edit = require('../utils/branch-register-edit').editRegisters(
          existingDoc,
          data,
          () => new ObjectId()
        );
        if (!edit.status) return edit;
        registerUpdate.register = edit.register;
        registerFilter.register = edit.match;
      }

      // Strip GMT offset from timezone (e.g., "Pacific/Niue (GMT-11:00)" -> "Pacific/Niue")
      let cleanTimezone = data.time_zone?.trim() || (region === 'IN' ? 'Asia/Kolkata' : 'UTC');
      const gmtOffsetMatch = cleanTimezone.match(/^([^(]+)\s*\(GMT[^)]+\)$/);
      if (gmtOffsetMatch) {
        cleanTimezone = gmtOffsetMatch[1].trim();
      }

      const numberFormat = {};
      if (data.number_format !== undefined) {
        if (!['auto', 'international', 'indian'].includes(data.number_format)) {
          return { status: false, message: 'Choose a valid number format.' };
        }
        numberFormat.number_format = data.number_format;
      }
      const updateData = {
        ...numberFormat,
        ...require('../utils/branch-upi').update(data),
        branch_name: data.store_name?.trim() || '',
        store_address: data.store_address?.trim() || '',
        store_email: data.store_email?.trim() || '',
        store_telephone: data.store_telephone?.trim() || '',
        store_alternativephone: data.store_alternativephone?.trim() || '',
        client_dateformat: data.storedate || 'yyyy/mm/dd',
        server_dateformat: data.serverdate || 'Y/m/d',
        dateformat_text: data.dateText || '2018/01/01 -- yyyy/mm/dd',
        time_format: 'enable',
        city: data.city?.trim() || '',
        pincode: data.pincode?.trim() || '',
        website: data.website?.trim() || '',
        sortname: sortname,
        country: data.setting_country?.trim() || '',
        country_id: data.country_id?.trim() || '',
        state: data.setting_state?.trim() || '',
        currency: symbol,
        currency_text: data.currency_setting?.trim() || unit?.value || symbol,
        currency_type: data.currency_type?.trim() || symbol,
        currency_value: currency_type,
        time_zone: cleanTimezone,
        printing_address: data.printing_address?.trim() || '',
        branch_gstin_number: data.branch_gstin_number || '',
        ...ifSent('hardware_weight_machine_enable', hardware_weight_machine_enable),
        ...ifSent('till_lock_enable', till_lock_enable),
        ...ifSent('till_lock_idle_minutes', till_lock_idle_minutes),
        ...ifSent('table_order_limit', table_order_limit),
        ...ifSent('staff_shifts_enable', staff_shifts_enable),
        ...ifSent('sales_team_enable', sales_team_enable),
        ...ifSent('staff_tips_enable', staff_tips_enable),
        ...ifSent('staff_roster_enable', staff_roster_enable),
        ...ifSent('cash_register_enable', cash_register_enable),
        ...ifSent('module_tax_enable', module_tax_enable),
        ...ifSent('module_credit_enable', module_credit_enable),
        ...ifSent('module_marketing_enable', module_marketing_enable),
        ...ifSent('module_messaging_enable', module_messaging_enable),
        ...ifSent('module_channels_enable', module_channels_enable),
        ...ifSent('module_online_ordering_enable', module_online_ordering_enable),
        ...ifSent('module_kiosk_enable', module_kiosk_enable),
        ...ifSent('module_ai_assist_enable', module_ai_assist_enable),
        ...ifSent('module_captain_enable', module_captain_enable),
        ...ifSent('module_delivery_partners_enable', module_delivery_partners_enable),
        ...ifSent('module_webshop_enable', module_webshop_enable),
        ...ifSent('module_recyclebin_enable', module_recyclebin_enable),
        ...ifSent('module_themes_enable', module_themes_enable),
        ...ifSent('allow_sale_date_edit', data.allow_sale_date_edit === 'false' ? 'false' : 'true'),
        ...registerUpdate,
      };

      // License filter stays: a target outside this license matches nothing.
      const filter = {
        ...registerFilter,
        _id: this.normalizeId(targetBranchId),
        license: this.normalizeId(this.licenseId),
      };

      /*
       * STAMP IT, OR THE TILL NEVER LEARNS.
       *
       * These settings live on the branch document, and `branches` is a synced
       * collection at global scope - "tenant-wide data every device needs". But
       * the sync gateway only offers a device rows whose updated_date has
       * moved:
       *
       *     { updated_date: { $gt: since.ts } }
       *     { $expr: { $gt: ['$updated_date', '$_syncMeta.at'] } }
       *
       * and this write goes through the NATIVE driver, so the schema's
       * `timestamps: { updatedAt: 'updated_date' }` never fires. Nothing else
       * here set it either.
       *
       * The result was a shop whose branch document still carried its creation
       * date ten months later. Every settings change it had ever made was
       * correct in the cloud, correct on the web, and invisible to its till -
       * the address on its printed bills, the bill-print switches, all of it.
       * Nothing reported a failure because nothing had failed; the row was
       * simply never eligible to travel.
       */
      updateData.updated_date = new Date();
      const updateResult = await collection.updateOne(filter, { $set: updateData });

      // Check if no document was matched
      if (updateResult.matchedCount === 0) {
        if (registerUpdate.register) return require('../utils/branch-register-edit').conflict();
        return {
          status: false,
          data: null,
          message: 'Branch not found or license mismatch',
        };
      }

      const country_state = {
        checkout_currency_digits: require('../utils/currency').policy(updateData).currencyDigits,
        ...numberFormat,
        country: data.setting_country || '',
        state: data.setting_state || '',
        serverdate: data.serverdate || 'Y/m/d',
        clientdate: data.storedate || 'yyyy/mm/dd',
        time_zone: cleanTimezone,
        time_format: 'enable',
        branch_name: data.store_name?.trim() || '',
        store_address: data.store_address?.trim() || '',
        store_email: data.store_email?.trim() || '',
        store_telephone: data.store_telephone?.trim() || '',
        branch_image: this.user?.branch_image || 'store.png',
        printing_address: data.printing_address?.trim() || '',
        store_alternativephone: data.store_alternativephone?.trim() || '',
        branch_gstin_number: data.branch_gstin_number || '',
        country_id: data.country_id?.trim() || '',
        hardware_weight_machine_enable: hardware_weight_machine_enable,
        till_lock_enable: till_lock_enable,
        till_lock_idle_minutes: till_lock_idle_minutes,
        table_order_limit: table_order_limit,
        staff_shifts_enable: staff_shifts_enable,
        sales_team_enable: sales_team_enable,
        staff_tips_enable: staff_tips_enable,
        staff_roster_enable: staff_roster_enable,
        cash_register_enable: cash_register_enable,
        module_tax_enable: module_tax_enable,
        module_credit_enable: module_credit_enable,
        module_marketing_enable: module_marketing_enable,
        module_messaging_enable: module_messaging_enable,
        module_channels_enable: module_channels_enable,
        module_online_ordering_enable: module_online_ordering_enable,
        module_kiosk_enable: module_kiosk_enable,
        module_ai_assist_enable: module_ai_assist_enable,
        module_captain_enable: module_captain_enable,
        module_delivery_partners_enable: module_delivery_partners_enable,
        module_webshop_enable: module_webshop_enable,
        module_recyclebin_enable: module_recyclebin_enable,
        module_themes_enable: module_themes_enable,
        module_cashbook_enable: module_cashbook_enable,
        module_demo_data_enable: module_demo_data_enable,
        quick_sale_enable: quick_sale_enable,
        quotes_enable: quotes_enable,
        invoices_enable: invoices_enable,
        ...(data.custom_charges_enable !== undefined
          ? {
              custom_charges_enable:
                data.custom_charges_enable === true || data.custom_charges_enable === 'true',
            }
          : {}),
      };

      // Update branch_name across all collections - for the branch actually
      // edited, which is no longer always the session branch.
      const branchDetails = {
        id: String(targetBranchId),
        branch_name: data.store_name?.trim() || '',
      };

      try {
        await this.updateBranchNameInCollections(branchDetails);
      } catch (updateError) {
        console.error('Error updating branch name in collections:', updateError);
        // Non-fatal: continue even if cross-collection updates fail
      }

      return {
        status: true,
        data: country_state,
        message: 'success',
      };
    } catch (error) {
      console.error('Error in editGeneralSetting:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async updateStarterLocale(data = {}) {
    try {
      if (!this.branchId || !this.licenseId) {
        throw new Error('Branch context is required');
      }

      const collection = await this.getCollection();
      const text = (value) => (value === undefined || value === null ? '' : String(value).trim());
      const currencySymbol = text(data.currencyText || data.currency_type || data.currency_setting);
      const currencyName = text(data.currencyTextname || data.currency_setting) || currencySymbol;
      // The starter dialog can submit a symbol while its options are loading.
      // Leave the stored currency untouched unless an explicit code was supplied.
      const { policy } = require('../utils/currency');
      const selected = text(data.currency_setting);
      const selectedCode = policy({ currency_text: selected }).currencyCode;
      const code = selectedCode || policy({ currency_text: currencyName }).currencyCode;

      let sortname = '';
      try {
        const countriesJsonPath = path.join(
          __dirname,
          '..',
          '..',
          '..',
          'api',
          'src',
          'json',
          'countries.json'
        );
        const countriesData = JSON.parse(fs.readFileSync(countriesJsonPath, 'utf8'));
        const countryMatch = countriesData.countries?.find(
          (c) => c.value === text(data.setting_country)
        );
        if (countryMatch?.sortname) {
          sortname = countryMatch.sortname;
        }
      } catch (err) {
        console.warn(
          'Could not load countries.json for starter locale sortname lookup:',
          err.message
        );
      }

      let cleanTimezone = text(data.time_zone) || (sortname === 'IN' ? 'Asia/Kolkata' : 'UTC');
      const gmtOffsetMatch = cleanTimezone.match(/^([^(]+)\s*\(GMT[^)]+\)$/);
      if (gmtOffsetMatch) {
        cleanTimezone = gmtOffsetMatch[1].trim();
      }

      const updateData = {
        country: text(data.setting_country),
        country_id: text(data.country_id),
        state: text(data.setting_state),
        sortname,
        ...(code && {
          currency: currencySymbol || code,
          currency_text: selectedCode ? selected : code,
          currency_type: currencySymbol || code,
          currency_value: [{ currency_text: code, currency_sign: currencySymbol || code }],
        }),
        time_zone: cleanTimezone,
        client_dateformat: text(data.storedate) || 'dd/mm/yyyy',
        server_dateformat: text(data.serverdate) || 'd/m/Y',
        dateformat_text: text(data.dateText) || '01/01/2018 - dd/mm/yyyy',
      };

      const filter = {
        _id: this.normalizeId(this.branchId),
        license: this.normalizeId(this.licenseId),
      };
      // A saved outlet can receive a partial update from an older desktop.
      // First-time setup still requires both a country and a currency.
      if (!text(data.setting_country) || !code) {
        const existing = await collection.findOne(filter, {
          projection: {
            country: 1,
            currency_text: 1,
            currency: 1,
            currencyCode: 1,
            currency_code: 1,
          },
        });
        if (
          !existing ||
          !(text(data.setting_country) || text(existing.country)) ||
          !(
            code ||
            text(
              existing.currencyCode ||
                existing.currency_code ||
                existing.currency_text ||
                existing.currency
            )
          )
        ) {
          return { status: false, data: null, message: 'Choose your country and currency' };
        }
        if (!text(data.setting_country)) {
          for (const field of ['country', 'country_id', 'state', 'sortname'])
            delete updateData[field];
        }
        if (!text(data.time_zone)) delete updateData.time_zone;
        if (!text(data.storedate)) delete updateData.client_dateformat;
        if (!text(data.serverdate)) delete updateData.server_dateformat;
        if (!text(data.dateText)) delete updateData.dateformat_text;
      }
      if (code) {
        // Legacy outlets may have aliases that take precedence when a drawer opens.
        // Keep only the fields this outlet already uses and guard the read against
        // concurrent currency changes. A same-currency save keeps custom precision.
        const codes = ['currencyCode', 'currency_code'];
        const digits = ['currencyDigits', 'currency_digits'];
        const fields = [...codes, ...digits, 'currency_text', 'currency_type', 'currency'];
        const projection = Object.fromEntries(fields.map((key) => [key, 1]));
        const current = await collection.findOne(filter, { projection });
        if (!current) {
          return { status: false, data: null, message: 'Branch not found or license mismatch' };
        }
        for (const key of fields) {
          filter[key] = Object.hasOwn(current, key)
            ? { $exists: true, $eq: current[key] }
            : { $exists: false };
        }
        for (const key of codes) {
          if (Object.hasOwn(current, key)) updateData[key] = code;
        }
        if (policy(current).currencyCode !== code) {
          const precision = policy({ currencyCode: code }).currencyDigits;
          for (const key of digits) {
            if (Object.hasOwn(current, key)) updateData[key] = precision;
          }
        }
      }
      /*
       * STAMP IT, OR THE TILL NEVER LEARNS.
       *
       * These settings live on the branch document, and `branches` is a synced
       * collection at global scope - "tenant-wide data every device needs". But
       * the sync gateway only offers a device rows whose updated_date has
       * moved:
       *
       *     { updated_date: { $gt: since.ts } }
       *     { $expr: { $gt: ['$updated_date', '$_syncMeta.at'] } }
       *
       * and this write goes through the NATIVE driver, so the schema's
       * `timestamps: { updatedAt: 'updated_date' }` never fires. Nothing else
       * here set it either.
       *
       * The result was a shop whose branch document still carried its creation
       * date ten months later. Every settings change it had ever made was
       * correct in the cloud, correct on the web, and invisible to its till -
       * the address on its printed bills, the bill-print switches, all of it.
       * Nothing reported a failure because nothing had failed; the row was
       * simply never eligible to travel.
       */
      updateData.updated_date = new Date();
      const saved = await collection.findOneAndUpdate(
        filter,
        { $set: updateData },
        {
          returnDocument: 'after',
          includeResultMetadata: false,
          projection: { currency_text: 1, currency_type: 1 },
        }
      );
      if (!saved) {
        return {
          status: false,
          data: null,
          message: 'Branch not found or license mismatch',
        };
      }

      return {
        status: true,
        data: {
          country: updateData.country,
          state: updateData.state,
          country_id: updateData.country_id,
          currency_text: saved.currency_text,
          currency_type: saved.currency_type,
          time_zone: updateData.time_zone,
          clientdate: updateData.client_dateformat,
          serverdate: updateData.server_dateformat,
          dateformat_text: updateData.dateformat_text,
        },
        message: 'success',
      };
    } catch (error) {
      console.error('Error in updateStarterLocale:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  toBoolean(value) {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'string') {
      const normalized = value.trim().toLowerCase();
      return ['true', '1', 'yes', 'on'].includes(normalized);
    }
    return Boolean(value);
  }

  toNumber(value, fallback = 0) {
    if (value === undefined || value === null || value === '') {
      return fallback;
    }
    const num = Number(value);
    return Number.isFinite(num) ? num : fallback;
  }

  async updateCommonSettings(data = {}) {
    try {
      const correctionPolicy = require('../utils/correction-window');
      const correctionValues = {};
      for (const key of correctionPolicy.keys) {
        if (data[key] !== undefined) correctionValues[key] = correctionPolicy.normalize(data[key]);
      }
      if (
        data.sales_exact_numeric_codes !== undefined &&
        typeof data.sales_exact_numeric_codes !== 'boolean'
      ) {
        return { status: false, data: null, message: 'Exact numeric search must be on or off' };
      }
      if (data.sales_ask_quantity !== undefined && typeof data.sales_ask_quantity !== 'boolean') {
        return { status: false, data: null, message: 'Quantity prompt must be on or off' };
      }
      if (
        data.sales_save_quick_items !== undefined &&
        typeof data.sales_save_quick_items !== 'boolean'
      ) {
        return { status: false, data: null, message: 'Saving quick items must be on or off' };
      }
      if (
        data.allow_sale_hard_delete !== undefined &&
        !require('../utils/account-authority').installationOwner(this.user)
      ) {
        return {
          status: false,
          data: null,
          message: 'Only super admins can change the sale hard-delete setting',
        };
      }
      if (
        data.quote_default_signature !== undefined &&
        data.quote_default_signature !== '' &&
        !require('../helpers/receipt-design').image(data.quote_default_signature)
      ) {
        return {
          status: false,
          data: null,
          message: 'Choose a PNG, JPEG or WebP signature under 400 KB.',
        };
      }
      /*
       * THE QR, MADE ONCE.
       *
       * Before anything else, because the result goes into `data` and the
       * write below reads it like any other field. It needs the branch as
       * it stands to know whether the address changed - a settings page is
       * saved for fifty unrelated reasons and re-encoding every time would
       * be work nobody asked for.
       */
      const { resolveFooterImage } = require('../helpers/footer-qr');
      let currentFooter;
      if (
        data.footer_qr_url !== undefined ||
        data.footer_image !== undefined ||
        data.footer_image_caption !== undefined
      ) {
        const branches = await this.getCollection('branches');
        const now = await branches.findOne(
          { _id: this.normalizeId(this.branchId) },
          { projection: { footer_qr_url: 1, footer_image: 1, footer_image_caption: 1 } }
        );
        currentFooter = now || {};
        const made = await resolveFooterImage(data, now || {});
        if (made) Object.assign(data, made);
        else {
          // Keep the picture and its source together on a no-op or failed generation.
          delete data.footer_image;
          delete data.footer_qr_url;
        }
      }

      // Ensure context is set (branchId, licenseId, user required for updates)
      if (!this.branchId || !this.licenseId || !this.user?._id) {
        throw new Error('Branch context is required (branchId, licenseId, user._id)');
      }

      /*
       * Module On/Off for ANOTHER branch (M4): a multi-branch admin picks a
       * branch on the Modules tab and flips ITS switches without switching
       * sessions. Deliberately modules-only: the rest of this function's
       * surface (printing, receipts, defaults) reads controls that still
       * show the SESSION branch's values, and writing those to the target
       * would clobber its real settings. So a remote target writes the
       * toggle map and nothing else - same license filter as every branch
       * write, so a foreign id is a silent no-op.
       */
      const remoteTarget =
        data.target_branch_id &&
        /^[0-9a-fA-F]{24}$/.test(String(data.target_branch_id)) &&
        String(data.target_branch_id) !== String(this.branchId)
          ? data.target_branch_id
          : null;
      if (remoteTarget) {
        return this.updateBranchModules(remoteTarget, data);
      }
      /*
       * modules_only: the same toggle-map-only write for the SESSION branch.
       * The first-run Feature picker saves through here - it carries only
       * switches (plus the controller's validation satisfiers, which this
       * path ignores), so routing it into the full surface below would write
       * empty printing/receipt fields read from controls it never showed.
       */
      if (data.modules_only === true || data.modules_only === 'true') {
        return this.updateBranchModules(this.branchId, data);
      }

      // PHP model does NOT validate field data - controller handles that
      const usersCollection = await this.getCollection('users');
      const branchCollection = await this.getCollection();

      // Update user printing_design using positional operator (matches PHP logic line 330-339)
      // Wrapped in try-catch: if user doesn't have printing_design for this branch, continue anyway
      // Skipped entirely for partial payloads that carry no printing fields.
      if (data.print_type !== undefined) {
        try {
          await usersCollection.updateOne(
            {
              _id: this.normalizeId(this.user._id),
              'printing_design.branch_id': this.normalizeId(this.branchId),
            },
            {
              $set: {
                updated_date: new Date(),
                'printing_design.$.printing_design': data.print_type,
                ...(data.print_character !== undefined
                  ? { 'printing_design.$.printing_max_char': data.print_character }
                  : {}),
                ...(data.print_size !== undefined
                  ? { 'printing_design.$.printing_size': data.print_size }
                  : {}),
                // Paper width in millimetres. Added alongside the others rather
                // than replacing any: printing_size is the font size, this is
                // the roll the receipt has to fit on.
                ...(data.print_width !== undefined
                  ? { 'printing_design.$.print_width': data.print_width }
                  : {}),
              },
            }
          );
        } catch (userPrintError) {
          // Non-blocking: continue even if user printing update fails
          console.warn(
            'User printing_design update failed (non-critical):',
            userPrintError.message
          );
        }
      }

      // Default values - matches PHP lines 342-351
      // Note: enableNotificationReminders and enableEmailReminders are NOT defaulted in PHP
      // They are only set if planAccess is granted
      let printUrl = false;
      let whatsappReceipt = false;
      let smsReceipt = false;
      let smsAutoReceipt = false;
      let enableSmsReminders = false;
      let enableSmsAutoSend = false;
      let smsAutoSendTime = '10:00 am';
      let smsRetryPeriod = '24';
      let smsMaxRetries = '2';

      // These are only set if plan access is granted (not defaulted like PHP)
      let enableNotificationReminders;
      let enableEmailReminders;

      // Check access permission for 'plan' (mirrors PHP logic)
      const planAccess = this.user?.access?.plan?.read ?? false;

      if (planAccess !== false) {
        // If access is granted, check values from the data
        printUrl = this.toBoolean(data.print_url);
        whatsappReceipt = this.toBoolean(data.whatsapp_receipt);
        smsReceipt = this.toBoolean(data.sales_sms);
        smsAutoReceipt = this.toBoolean(data.auto_sms);
        enableNotificationReminders = this.toBoolean(data.enable_notification_reminders);
        enableEmailReminders = this.toBoolean(data.enable_email_reminders);
        enableSmsReminders = this.toBoolean(data.enable_sms_reminders);
        enableSmsAutoSend = this.toBoolean(data.enable_sms_auto_send);
        if (enableSmsAutoSend) {
          smsAutoSendTime = data.sms_auto_send_time || '10:00 am';
          smsRetryPeriod = data.sms_retry_period || '24';
          smsMaxRetries = data.sms_max_retries || '2';
        }
      }

      // Convert all boolean fields
      const salesMail = this.toBoolean(data.sales_mail);
      const customerPrint = this.toBoolean(data.customer_print);
      const barcode = this.toBoolean(data.receipt_barcode);
      const stockManagement = this.toBoolean(data.stock_management);
      const stockManagementLog = this.toBoolean(data.stock_log_management);
      const printall = this.toBoolean(data.printall);
      const printLogoImg = this.toBoolean(data.print_logoimg);
      const printSaleNotes = this.toBoolean(data.print_sale_notes);
      /*
       * What the bill carries. The form posts 'true' / 'false' as STRINGS, so
       * these go through toBoolean like every other switch on the card - a
       * stored 'false' read as a boolean is truthy, which is how a switched-off
       * setting silently stays on.
       */
      const billPrint = {};
      billPrint.bill_print_table = this.toBoolean(data.bill_print_table);
      billPrint.bill_print_dine_type = this.toBoolean(data.bill_print_dine_type);
      billPrint.bill_print_covers = this.toBoolean(data.bill_print_covers);
      billPrint.bill_print_steward = this.toBoolean(data.bill_print_steward);
      billPrint.bill_print_total_qty = this.toBoolean(data.bill_print_total_qty);
      billPrint.bill_print_source = this.toBoolean(data.bill_print_source);
      billPrint.bill_print_session = this.toBoolean(data.bill_print_session);
      billPrint.bill_print_hsn = this.toBoolean(data.bill_print_hsn);
      billPrint.bill_print_fssai = this.toBoolean(data.bill_print_fssai);
      const keyboardView = this.toBoolean(data.keyboard_view);
      const customerCheckbox = this.toBoolean(data.customer_checkbox);
      const supplierCheckbox = this.toBoolean(data.supplier_checkbox);
      const taxCheckbox = this.toBoolean(data.tax_checkbox);
      const saleInlineEditor = this.toBoolean(data.sale_inline_editor);
      // the double-click editor's own switch (replaces the old inline pencils)
      const saleQuickEdit = data.sale_quick_edit_enable;
      const enableMultiPayment = this.toBoolean(data.enable_multi_payment);
      const tableOptions = this.toBoolean(data.table_options);
      const roundOff = this.toBoolean(data.roundOff);
      const hardwareWeightMachineEnable = this.toBoolean(data.hardware_weight_machine_enable);

      // Build $set object - conditionally include fields only when defined (matches PHP behavior)
      const updateFields = {
        default_customer: this.normalizeId(data.default_customer),
        default_supplier: this.normalizeId(data.default_supplier),
        default_tax: this.normalizeId(data.default_tax),
        notification_range: data.notification_value,
        discount_percentage: parseFloat(data.discount_percentage),
        discount_amount: parseFloat(data.discount_amount),
        sales_prefix: data.sales_prefix,
        ...(data.allow_payment_correction !== undefined
          ? {
              allow_payment_correction:
                data.allow_payment_correction === true || data.allow_payment_correction === 'true',
            }
          : {}),
        ...(data.allow_sale_hard_delete !== undefined
          ? {
              allow_sale_hard_delete:
                data.allow_sale_hard_delete === true || data.allow_sale_hard_delete === 'true',
            }
          : {}),
        ...Object.fromEntries(
          ['sales_search_fields', 'sales_search_display_fields', 'sales_customer_fields']
            .filter((key) => data[key] !== undefined)
            .map((key) => [key, require('../helpers/sales-search-fields').validate(key, data[key])])
        ),
        /*
         * WHEN THE BILL NUMBER STARTS AGAIN AT ONE.
         *
         * Only written when the form actually sent it, so a save from an
         * older screen - or from any of the other forms that post into this
         * same method - cannot silently switch a shop's numbering off. An
         * unrecognised value is stored as empty, which is off: a typo must
         * not restart a shop's invoice series.
         */
        ...(data.bill_number_reset !== undefined
          ? {
              bill_number_reset: ['financial', 'calendar'].includes(
                String(data.bill_number_reset || '').trim()
              )
                ? String(data.bill_number_reset).trim()
                : '',
            }
          : {}),
        ...(data.bill_number_fy_start_month !== undefined
          ? {
              bill_number_fy_start_month: (() => {
                const month = Number(data.bill_number_fy_start_month);
                return Number.isInteger(month) && month >= 1 && month <= 12 ? month : 4;
              })(),
            }
          : {}),
        // Shop's own outgoing mail (owner rule: theirs first, ours as the
        // cloud fallback). Password stored as given - it must be usable.
        ...(data.email_smtp_host !== undefined
          ? { email_smtp_host: String(data.email_smtp_host || '').trim() }
          : {}),
        ...(data.email_smtp_port !== undefined
          ? { email_smtp_port: String(data.email_smtp_port || '').trim() }
          : {}),
        ...(data.email_smtp_secure !== undefined
          ? { email_smtp_secure: String(data.email_smtp_secure) === 'true' }
          : {}),
        ...(data.email_smtp_username !== undefined
          ? { email_smtp_username: String(data.email_smtp_username || '').trim() }
          : {}),
        /* S4: the password is never sent to the browser any more, so the form
           loads with this field empty. Empty therefore means "keep the saved
           one" - writing it through would blank the shop's mail the first
           time anyone saved an unrelated setting. */
        ...secretUpdate('email_smtp_password', data.email_smtp_password),
        ...(data.email_smtp_from !== undefined
          ? { email_smtp_from: String(data.email_smtp_from || '').trim() }
          : {}),
        // Quotation defaults: prefilled into every NEW quote server-side,
        // still editable per quote on its preview. Presence-gated so older
        // tills that do not send them cannot wipe them.
        ...(data.quote_pricing_mode !== undefined
          ? { quote_pricing_mode: data.quote_pricing_mode === 'markup' ? 'markup' : 'discount' }
          : {}),
        ...(data.quote_show_markup !== undefined
          ? {
              quote_show_markup:
                data.quote_show_markup === true || data.quote_show_markup === 'true',
            }
          : {}),
        ...(data.quote_default_payment_method !== undefined
          ? {
              quote_default_payment_method: String(data.quote_default_payment_method || '')
                .trim()
                .slice(0, 60),
            }
          : {}),
        ...(data.quote_default_bank_details !== undefined
          ? {
              quote_default_bank_details: String(data.quote_default_bank_details || '')
                .trim()
                .slice(0, 500),
            }
          : {}),
        ...(data.quote_default_terms !== undefined
          ? {
              quote_default_terms: String(data.quote_default_terms || '')
                .trim()
                .slice(0, 1500),
            }
          : {}),
        ...(data.footer_image !== undefined
          ? {
              /*
               * The QR, or whatever the shop put under its total. Capped at
               * the same 400KB as the signature: it is a data URL living in
               * the branch document, and a phone photograph dropped in here
               * would be megabytes on every settings read.
               *
               * An empty string removes it, which is how the clear button
               * works - there is no separate switch, because an image that
               * is there is one the shop wants printed.
               */
              footer_image: String(data.footer_image || '').slice(0, 400000),
            }
          : {}),
        ...(data.footer_qr_url !== undefined
          ? {
              footer_qr_url: String(data.footer_qr_url || '')
                .trim()
                .slice(0, 2000),
            }
          : {}),
        ...(data.footer_image_caption !== undefined
          ? {
              /* Two lines at 48 characters is what fits above a QR before
                 the receipt starts looking like a leaflet. */
              footer_image_caption: String(data.footer_image_caption || '')
                .trim()
                .split(String.fromCharCode(10))
                .slice(0, 2)
                .map((line) => line.trim().slice(0, 64))
                .filter(Boolean)
                .join(String.fromCharCode(10)),
            }
          : {}),
        ...(data.quote_default_signature !== undefined
          ? {
              // a small data-URL image; empty string removes it
              quote_default_signature: String(data.quote_default_signature || '').slice(0, 400000),
            }
          : {}),
        indian_gst: data.indian_gst,
        receiving_prefix: data.receiving_prefix,
        branch_gstin_number: data.branch_gstin_number || '',
        roundOff: roundOff,
        receipt_barcode: barcode,
        stock_management: stockManagement,
        stock_management_log: stockManagementLog,
        printall: printall,
        sales_mail: salesMail,
        customer_print: customerPrint,
        ...(data.print_savings != null
          ? { print_savings: this.toBoolean(data.print_savings) }
          : {}),
        print_url: printUrl,
        print_logoimg: printLogoImg,
        print_sale_notes: printSaleNotes,
        bill_print_table: billPrint.bill_print_table,
        bill_print_dine_type: billPrint.bill_print_dine_type,
        bill_print_covers: billPrint.bill_print_covers,
        bill_print_steward: billPrint.bill_print_steward,
        bill_print_total_qty: billPrint.bill_print_total_qty,
        bill_print_source: billPrint.bill_print_source,
        bill_print_session: billPrint.bill_print_session,
        bill_print_hsn: billPrint.bill_print_hsn,
        bill_print_fssai: billPrint.bill_print_fssai,
        branch_fssai_number: String(data.branch_fssai_number || '').trim(),
        sales_sms: smsReceipt,
        auto_sms: smsAutoReceipt,
        enable_sms_reminders: enableSmsReminders,
        enable_sms_auto_send: enableSmsAutoSend,
        sms_auto_send_time: smsAutoSendTime,
        sms_retry_period: smsRetryPeriod,
        sms_max_retries: smsMaxRetries,
        keyboard_view: keyboardView,
        whatsapp_receipt: whatsappReceipt,
        balance_view: true,
        ...(data.sale_redirect_seconds !== undefined
          ? {
              sale_redirect_seconds: require('../utils/sale-redirect').validateSeconds(
                data.sale_redirect_seconds
              ),
            }
          : {}),
        customer_checkbox: customerCheckbox,
        supplier_checkbox: supplierCheckbox,
        tax_checkbox: taxCheckbox,
        print_type: data.print_type,
        /* A count, not a switch. Read back as a number wherever it is used, so
           a form that posts "2" does not become the string "2" on the bill. */
        bill_print_copies: data.bill_print_copies,
        printing_size: data.print_size,
        print_width: data.print_width,
        print_character: data.print_character,
        header_print: data.header_print,
        footer_print: data.footer_print,
        sale_inline_editor: saleInlineEditor,
        ...(saleQuickEdit !== undefined
          ? { sale_quick_edit_enable: String(saleQuickEdit) === 'true' }
          : {}),
        enable_multi_payment: enableMultiPayment,
        table_options: tableOptions,
        hardware_weight_machine_enable: hardwareWeightMachineEnable,
      };

      // Only include these fields if they were set (planAccess was granted)
      if (enableNotificationReminders !== undefined) {
        updateFields.enable_notification_reminders = enableNotificationReminders;
      }
      if (enableEmailReminders !== undefined) {
        updateFields.enable_email_reminders = enableEmailReminders;
      }

      /*
       * Workforce, till and Module On/Off switches. THIS function is what the
       * Modules tab actually saves through - and it silently dropped every
       * one of these keys, so "switch everything off, refresh, everything is
       * back on" was exactly what happened: nothing was ever written, and the
       * default-ON read filled the gaps. Presence-gated so callers that do
       * not send a key can never reset it.
       */
      const offOnly = (v) => !(v === 'false' || v === false);
      const onOnly = (v) => v === 'true' || v === true;
      const TOGGLES = {
        staff_shifts_enable: offOnly,
        sales_team_enable: onOnly,
        staff_tips_enable: onOnly,
        staff_roster_enable: offOnly,
        cash_register_enable: offOnly,
        till_lock_enable: onOnly,
        module_tax_enable: offOnly,
        module_credit_enable: offOnly,
        module_marketing_enable: offOnly,
        module_messaging_enable: offOnly,
        module_channels_enable: offOnly,
        module_online_ordering_enable: offOnly,
        module_kiosk_enable: offOnly,
        module_ai_assist_enable: assistSwitch,
        module_captain_enable: offOnly,
        module_mobile_pos_enable: onOnly,
        module_billing_outlets_enable: onOnly,
        module_delivery_partners_enable: offOnly,
        module_webshop_enable: offOnly,
        module_recyclebin_enable: offOnly,
        module_themes_enable: offOnly,
        module_cashbook_enable: offOnly,
        module_demo_data_enable: offOnly,
        quick_sale_enable: offOnly,
        /* Not a module: a record that the welcome has been shown. onOnly,
           because absent must mean "not yet welcomed" - the opposite
           default would mean nobody is ever welcomed and nothing looks
           wrong. Presence-gated by the loop below, so a settings save
           that does not mention it cannot set it either way. */
        first_run_done: onOnly,
        first_run_decided: onOnly,
        quotes_enable: offOnly,
        invoices_enable: offOnly,
        pl_include_cashbook: offOnly,
        /* AI assistance. offOnly, so a shop that has never touched the switch
           is not switched off by our silence - the same default every other
           module here uses. The provider and key live on the AI page; this
           is only the switch, which is all a Features card may carry. */
        ai_enabled: offOnly,
        ask_posnic_enabled: onOnly,
      };
      for (const [key, parse] of Object.entries(TOGGLES)) {
        if (data[key] !== undefined) {
          updateFields[key] = parse(data[key]);
        }
      }
      if (data.till_lock_idle_minutes !== undefined) {
        let idle = parseInt(data.till_lock_idle_minutes, 10);
        if (isNaN(idle) || idle < 0) idle = 0;
        updateFields.till_lock_idle_minutes = Math.min(idle, 120);
      }
      if (data.table_order_limit !== undefined) {
        let cap = parseInt(data.table_order_limit, 10);
        if (isNaN(cap) || cap < 0) cap = 1;
        updateFields.table_order_limit = Math.min(cap, 99);
      }

      /*
       * Partial-save safety: this endpoint also takes small PATCH-style
       * payloads (the quotation defaults card, the signature upload from the
       * quote page). Any $set field whose SOURCE key was not sent is dropped
       * here, so a partial payload can never wipe the rest of the shop's
       * settings with undefined/false derived from absent controls. Full
       * settings-form saves send every key, so they are unaffected.
       */
      const SOURCE_OF = {
        default_customer: 'default_customer',
        default_supplier: 'default_supplier',
        default_tax: 'default_tax',
        notification_range: 'notification_value',
        discount_percentage: 'discount_percentage',
        discount_amount: 'discount_amount',
        sales_prefix: 'sales_prefix',
        sales_customer_fields: 'sales_customer_fields',
        sales_search_fields: 'sales_search_fields',
        sales_search_display_fields: 'sales_search_display_fields',
        bill_number_reset: 'bill_number_reset',
        bill_number_fy_start_month: 'bill_number_fy_start_month',
        indian_gst: 'indian_gst',
        receiving_prefix: 'receiving_prefix',
        branch_gstin_number: 'branch_gstin_number',
        roundOff: 'roundOff',
        receipt_barcode: 'receipt_barcode',
        stock_management: 'stock_management',
        stock_management_log: 'stock_log_management',
        printall: 'printall',
        sales_mail: 'sales_mail',
        customer_print: 'customer_print',
        print_savings: 'print_savings',
        print_url: 'print_url',
        print_logoimg: 'print_logoimg',
        print_sale_notes: 'print_sale_notes',
        bill_print_table: 'bill_print_table',
        bill_print_dine_type: 'bill_print_dine_type',
        bill_print_covers: 'bill_print_covers',
        bill_print_steward: 'bill_print_steward',
        bill_print_total_qty: 'bill_print_total_qty',
        bill_print_source: 'bill_print_source',
        bill_print_session: 'bill_print_session',
        bill_print_hsn: 'bill_print_hsn',
        bill_print_fssai: 'bill_print_fssai',
        branch_fssai_number: 'branch_fssai_number',
        sales_sms: 'sales_sms',
        auto_sms: 'auto_sms',
        enable_sms_reminders: 'enable_sms_reminders',
        enable_sms_auto_send: 'enable_sms_auto_send',
        sms_auto_send_time: 'enable_sms_auto_send',
        sms_retry_period: 'enable_sms_auto_send',
        sms_max_retries: 'enable_sms_auto_send',
        keyboard_view: 'keyboard_view',
        whatsapp_receipt: 'whatsapp_receipt',
        balance_view: 'balance_view',
        sale_redirect_seconds: 'sale_redirect_seconds',
        customer_checkbox: 'customer_checkbox',
        supplier_checkbox: 'supplier_checkbox',
        tax_checkbox: 'tax_checkbox',
        print_type: 'print_type',
        bill_print_copies: 'bill_print_copies',
        printing_size: 'print_size',
        print_width: 'print_width',
        print_character: 'print_character',
        header_print: 'header_print',
        footer_print: 'footer_print',
        sale_inline_editor: 'sale_inline_editor',
        enable_multi_payment: 'enable_multi_payment',
        table_options: 'table_options',
        hardware_weight_machine_enable: 'hardware_weight_machine_enable',
        enable_notification_reminders: 'enable_notification_reminders',
        enable_email_reminders: 'enable_email_reminders',
      };
      for (const [field, src] of Object.entries(SOURCE_OF)) {
        if (data[src] === undefined && field in updateFields) {
          delete updateFields[field];
        }
      }

      /*
       * THE WATERMARK, OR THE TILL NEVER HEARS ABOUT IT.
       *
       * The sync gateway sends a device only rows whose `updated_date` has
       * moved past what that device last saw. This is a native-driver
       * updateOne, so the Mongoose `timestamps: { updatedAt: 'updated_date' }`
       * hook does not run and nothing stamps it. The branch record changes,
       * the screen says Saved, and the row is invisible to sync for ever.
       *
       * Fixed once already for the two writes above (#838). These two were
       * missed in the same file, which is why the owner could turn the
       * restaurant module on, save it, and find the server had never heard:
       * "restuaruent module is enabled and saved. its not sync with server
       * why ?"
       */
      if (data.receipt_designs !== undefined) {
        updateFields.receipt_designs = require('../helpers/receipt-design').normalize(
          data.receipt_designs
        );
      }
      updateFields.updated_date = new Date();

      // Branch is authoritative: its existing sync lane distributes these policies.
      Object.assign(updateFields, correctionValues);

      // Core Settings uses this legacy endpoint. Keep the grouped preference
      // used by Sales and its synchronized branch mirror in agreement.
      const salesPreferences = {};
      for (const key of [
        'sales_exact_numeric_codes',
        'sales_ask_quantity',
        'sales_save_quick_items',
        'quick_sale_name',
        'quick_sale_method',
      ]) {
        if (data[key] !== undefined) salesPreferences[key] = data[key];
      }
      if (Object.keys(salesPreferences).length) {
        const SettingsRepository = require('../repositories/settings.repository');
        const saved = await new SettingsRepository().saveGroup('preferences', salesPreferences, {
          branchId: this.branchId,
          licenseId: this.licenseId,
        });
        if (!saved.status) return saved;
      }

      // Update branch collection (matches PHP $set logic line 389-434)
      await branchCollection.updateOne(
        { _id: this.normalizeId(this.branchId), license: this.normalizeId(this.licenseId) },
        { $set: updateFields }
      );

      // Prepare result data (matches PHP return structure line 474-481)
      const result = {
        customer: data.default_customer,
        supplier: data.default_supplier,
        url: printUrl,
        header_print: data.header_print,
        footer_print: data.footer_print,
        ...(data.receipt_designs !== undefined ? { receipt_designs: data.receipt_designs } : {}),
      };
      // Return the resolved picture, including cache hits and explicit clears,
      // so the form and the next print see the saved state without a reload.
      if (currentFooter) {
        for (const key of ['footer_image', 'footer_qr_url', 'footer_image_caption']) {
          result[key] = String(updateFields[key] ?? currentFooter[key] ?? '');
        }
      }

      return {
        status: true,
        data: result,
        message: 'success',
      };
    } catch (error) {
      console.error('Error in updateCommonSettings:', error);
      console.error('Stack trace:', error.stack);
      return {
        status: false,
        data: null,
        message: `Update failed: ${error.message}`,
      };
    }
  }

  /*
   * The one shared truth about module switches: which keys exist and how a
   * missing value parses. offOnly keys default ON (absent = enabled),
   * onOnly keys default OFF. Both writers below and the branch read use
   * THIS map - a key added here is a key added everywhere.
   */
  static moduleToggleMap() {
    const offOnly = (v) => !(v === 'false' || v === false);
    const onOnly = (v) => v === 'true' || v === true;
    return {
      staff_shifts_enable: { parse: offOnly, dflt: true },
      table_options: { parse: onOnly, dflt: false },
      hardware_weight_machine_enable: { parse: onOnly, dflt: false },
      ai_enabled: { parse: offOnly, dflt: true },
      ask_posnic_enabled: { parse: onOnly, dflt: false },
      sales_team_enable: { parse: onOnly, dflt: false },
      staff_tips_enable: { parse: onOnly, dflt: false },
      staff_roster_enable: { parse: offOnly, dflt: true },
      cash_register_enable: { parse: offOnly, dflt: true },
      till_lock_enable: { parse: onOnly, dflt: false },
      module_tax_enable: { parse: offOnly, dflt: true },
      module_credit_enable: { parse: offOnly, dflt: true },
      module_marketing_enable: { parse: offOnly, dflt: true },
      module_messaging_enable: { parse: offOnly, dflt: true },
      module_channels_enable: { parse: offOnly, dflt: true },
      module_online_ordering_enable: { parse: offOnly, dflt: true },
      module_kiosk_enable: { parse: offOnly, dflt: true },
      module_ai_assist_enable: { parse: assistSwitch, dflt: true },
      module_captain_enable: { parse: offOnly, dflt: true },
      module_mobile_pos_enable: { parse: onOnly, dflt: false },
      module_billing_outlets_enable: { parse: onOnly, dflt: false },
      module_delivery_partners_enable: { parse: offOnly, dflt: true },
      module_webshop_enable: { parse: offOnly, dflt: true },
      module_recyclebin_enable: { parse: offOnly, dflt: true },
      module_themes_enable: { parse: offOnly, dflt: true },
      module_cashbook_enable: { parse: offOnly, dflt: true },
      module_demo_data_enable: { parse: offOnly, dflt: true },
      quick_sale_enable: { parse: offOnly, dflt: true },
      quotes_enable: { parse: offOnly, dflt: true },
      invoices_enable: { parse: offOnly, dflt: true },
      custom_charges_enable: { parse: (v) => v === true || v === 'true', dflt: false },
      pl_include_cashbook: { parse: offOnly, dflt: true },
    };
  }

  /**
   * Modules-only write to another branch of this license (M4 branch
   * selector). Presence-gated like every toggle write: a payload that
   * omits a key leaves it untouched.
   */
  async updateBranchModules(targetBranchId, data = {}) {
    try {
      const branchCollection = await this.getCollection();
      const updateFields = {};
      for (const [key, def] of Object.entries(SettingModel.moduleToggleMap())) {
        if (data[key] !== undefined) {
          updateFields[key] = def.parse(data[key]);
        }
      }
      if (data.till_lock_idle_minutes !== undefined) {
        let idle = parseInt(data.till_lock_idle_minutes, 10);
        if (isNaN(idle) || idle < 0) idle = 0;
        updateFields.till_lock_idle_minutes = Math.min(idle, 120);
      }
      if (data.table_order_limit !== undefined) {
        let cap = parseInt(data.table_order_limit, 10);
        if (isNaN(cap) || cap < 0) cap = 1;
        updateFields.table_order_limit = Math.min(cap, 99);
      }
      if (!Object.keys(updateFields).length) {
        return { status: true, data: null, message: 'success' };
      }
      /*
       * THE WATERMARK, OR THE TILL NEVER HEARS ABOUT IT.
       *
       * The sync gateway sends a device only rows whose `updated_date` has
       * moved past what that device last saw. This is a native-driver
       * updateOne, so the Mongoose `timestamps: { updatedAt: 'updated_date' }`
       * hook does not run and nothing stamps it. The branch record changes,
       * the screen says Saved, and the row is invisible to sync for ever.
       *
       * Fixed once already for the two writes above (#838). These two were
       * missed in the same file, which is why the owner could turn the
       * restaurant module on, save it, and find the server had never heard:
       * "restuaruent module is enabled and saved. its not sync with server
       * why ?"
       */
      updateFields.updated_date = new Date();

      const r = await branchCollection.updateOne(
        { _id: this.normalizeId(targetBranchId), license: this.normalizeId(this.licenseId) },
        { $set: updateFields }
      );
      if (!r.matchedCount) {
        return { status: false, data: null, message: 'No such branch in this shop' };
      }
      return {
        status: true,
        data: { target_branch_id: String(targetBranchId) },
        message: 'success',
      };
    } catch (error) {
      console.error('Error in updateBranchModules:', error);
      return { status: false, data: null, message: `Update failed: ${error.message}` };
    }
  }

  /**
   * The module switches of one branch of this license, parsed to booleans
   * with the same defaults the whole app gates on - what the Modules tab's
   * branch selector loads before editing.
   */
  async getBranchModules(targetBranchId) {
    try {
      const branchCollection = await this.getCollection();
      const branch = await branchCollection.findOne({
        _id: this.normalizeId(targetBranchId),
        license: this.normalizeId(this.licenseId),
      });
      if (!branch) {
        return { status: false, data: null, message: 'No such branch in this shop' };
      }
      const modules = {};
      for (const [key, def] of Object.entries(SettingModel.moduleToggleMap())) {
        modules[key] = branch[key] === undefined ? def.dflt : def.parse(branch[key]);
      }
      if (branch.module_mobile_pos_enable === undefined)
        modules.module_mobile_pos_enable = branch.mobile_pos?.enabled === true;
      let idle = parseInt(branch.till_lock_idle_minutes, 10);
      if (isNaN(idle) || idle < 0) idle = 0;
      modules.till_lock_idle_minutes = Math.min(idle, 120);
      return {
        status: true,
        data: {
          branch_id: String(branch._id),
          branch_name: branch.branch_name || '',
          modules,
        },
        message: 'success',
      };
    } catch (error) {
      console.error('Error in getBranchModules:', error);
      return { status: false, data: null, message: `Read failed: ${error.message}` };
    }
  }

  /**
   * PHP: getSelectUnitAjaxList($query)
   * Autocomplete list of units for the current branch/license.
   * Returns: { status: boolean, data: [{ unit_id, unit_name, unit_value }], message }
   */
  async getSelectUnitAjaxList(query = '') {
    try {
      const collection = await this.getCollection(this.unitCollection);

      const filter = this.buildFilter({});

      if (query && typeof query === 'string' && query.trim()) {
        filter.name = { $regex: query.trim(), $options: 'i' };
      }

      const cursor = await collection.find(filter, {
        sort: { name: 1 },
        limit: 50,
      });
      const docs = await cursor.toArray();

      const units = docs.map((doc) => ({
        unit_id: doc._id?.toString?.() || doc._id,
        unit_name: doc.name || '',
        unit_value:
          typeof doc.value === 'number'
            ? doc.value
            : typeof doc.unit_value === 'number'
              ? doc.unit_value
              : doc.value || doc.unit_value || 0,
      }));

      return {
        status: true,
        data: units,
        message: 'success',
      };
    } catch (error) {
      console.error('Error in getSelectUnitAjaxList:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  /**
   * Add a new tax entry
   * @param {Object} data - Tax data
   * @returns {Promise<Object>} - Result of the operation
   */
  async addTaxModel(data) {
    try {
      const taxCollection = await this.getCollection(this.taxCollection);

      // PHP lines 1212-1225: Check for duplicate tax name in same branch
      const existingTax = await taxCollection.findOne({
        branch_id: this.normalizeId(this.branchId),
        name: data.tax_name,
        license: this.normalizeId(this.licenseId),
      });

      if (existingTax) {
        return {
          status: false,
          data: null,
          message: 'This tax details already exist in our system',
        };
      }

      // PHP lines 1227-1243: Build insert data structure
      const tax_data = []; // Empty array initially
      const currentDate = new Date();

      // PHP line 1231: Get branch_name from session (trim($_SESSION['PosnicPro']['settings']['branch_name']))
      const branchName = await this.getBranchName();

      const insertData = {
        branch_id: this.normalizeId(this.branchId),
        branch_name: branchName,
        name: data.tax_name,
        rate: parseFloat(data.tax_value),
        tax_fields: tax_data,
        tax_group: 'no',
        created_date: currentDate,
        created_by: this.user?.username || 'system',
        created_by_id: this.normalizeId(this.user?._id) || null,
        updated_date: currentDate,
        updated_by: this.user?.username || 'system',
        updated_by_id: this.normalizeId(this.user?._id) || null,
        license: this.normalizeId(this.licenseId),
      };

      // PHP lines 1244-1245: Insert the tax record
      const insertResult = await taxCollection.insertOne(insertData);
      const lastInsertedId = insertResult.insertedId;

      // PHP lines 1247-1258: Build tax_array_data and push to tax_fields
      const tax_array_data = {
        tax_id: lastInsertedId,
        tax_name: data.tax_name,
        tax_value: parseFloat(data.tax_value) || 0,
      };

      await taxCollection.updateOne(
        { _id: lastInsertedId, license: this.normalizeId(this.licenseId) },
        { $push: { tax_fields: tax_array_data } }
      );

      // PHP lines 1260-1264: Return success response
      return {
        status: true,
        data: lastInsertedId.toString(),
        message: 'Tax Added Successfully',
      };
    } catch (error) {
      console.error('Error in addTaxModel:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async editTaxModel(data) {
    try {
      const taxCollection = await this.getCollection(this.taxCollection);
      const id = data.tax_id || data.id;
      if (!id) throw new Error('Tax ID is required');

      console.log('💰 editTaxModel - Input data:', {
        tax_id: id,
        tax_name: data.tax_name,
        tax_value: data.tax_value,
        branch_id: this.branchId,
        license: this.licenseId,
      });

      // Check the current tax record
      const currentTax = await taxCollection.findOne({
        _id: this.normalizeId(id),
        license: this.normalizeId(this.licenseId),
      });

      console.log('💰 Current tax record:', {
        _id: currentTax?._id,
        name: currentTax?.name,
        tax_group: currentTax?.tax_group,
        rate: currentTax?.rate,
      });

      // PHP lines 1334-1349: Check for duplicate tax name (excluding current record)
      const existingTax = await taxCollection.findOne({
        branch_id: this.normalizeId(this.branchId),
        name: data.tax_name,
        license: this.normalizeId(this.licenseId),
      });

      if (existingTax && existingTax._id.toString() !== id.toString()) {
        return {
          status: false,
          data: null,
          message: 'This tax details already exist in our system',
        };
      }

      // PHP lines 1351-1371: Find all tax groups that contain this individual tax
      const affectedGroups = await taxCollection
        .find({
          branch_id: this.normalizeId(this.branchId),
          tax_group: 'yes',
          'tax_fields.tax_id': this.normalizeId(id),
          license: this.normalizeId(this.licenseId),
        })
        .toArray();

      console.log('💰 Tax group usage found:', affectedGroups.length, 'groups');

      // Update each affected group: patch the changed field and recalculate rate
      if (affectedGroups.length > 0) {
        console.log('💰 Updating tax in all groups that use it...');
        const newTaxValue = parseFloat(data.tax_value) || 0;
        const normalizedId = this.normalizeId(id);

        for (const group of affectedGroups) {
          const updatedFields = (group.tax_fields || []).map((field) => {
            if (field.tax_id && field.tax_id.toString() === normalizedId.toString()) {
              return { ...field, tax_name: data.tax_name, tax_value: newTaxValue };
            }
            return { ...field, tax_value: parseFloat(field.tax_value) || 0 };
          });
          const newRate = updatedFields.reduce((sum, f) => sum + (parseFloat(f.tax_value) || 0), 0);

          await taxCollection.updateOne(
            { _id: group._id, license: this.normalizeId(this.licenseId) },
            {
              $set: {
                tax_fields: updatedFields,
                rate: newRate,
                updated_date: new Date(),
                updated_by: this.user?.username || 'system',
                updated_by_id: this.normalizeId(this.user?._id) || null,
              },
            }
          );
        }

        console.log('💰 Updated', affectedGroups.length, 'tax groups');
      }

      // PHP lines 1373-1385: Build tax_data array and update data
      const tax_data = [
        {
          tax_id: this.normalizeId(id),
          tax_name: data.tax_name,
          tax_value: parseFloat(data.tax_value) || 0,
        },
      ];

      const currentDate = new Date();
      const updateData = {
        name: data.tax_name,
        rate: parseFloat(data.tax_value),
        tax_fields: tax_data,
        tax_group: 'no',
        updated_date: currentDate,
        updated_by: this.user?.username || 'system',
        updated_by_id: this.normalizeId(this.user?._id) || null,
      };

      // PHP lines 1387-1391: Update the tax record
      const result = await taxCollection.updateOne(
        { _id: this.normalizeId(id), license: this.normalizeId(this.licenseId) },
        { $set: updateData }
      );

      // PHP lines 1393-1397: Return success response
      return {
        status: true,
        data: result.modifiedCount.toString(),
        message: 'Tax Updated Successfully',
      };
    } catch (error) {
      console.error('Error in editTaxModel:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async deleteTaxModel(id) {
    try {
      const taxCollection = await this.getCollection(this.taxCollection);
      if (!id) throw new Error('Tax ID is required');

      // PHP lines 1453-1460: Check if this is the default tax
      const settingCollection = await this.getCollection(this.collectionName);
      const settingDocument = await settingCollection.findOne({
        _id: this.normalizeId(this.branchId),
        license: this.normalizeId(this.licenseId),
      });

      if (
        settingDocument &&
        settingDocument.default_tax &&
        settingDocument.default_tax.toString() === id.toString()
      ) {
        return {
          status: false,
          data: null,
          message: 'This is default tax, please choose another tax value and remove this',
        };
      }

      // PHP lines 1462-1482: Check if tax is used in any tax groups
      const filters = {
        branch_id: this.normalizeId(this.branchId),
        tax_group: 'yes',
        'tax_fields.tax_id': this.normalizeId(id),
        license: this.normalizeId(this.licenseId),
      };

      // Get detailed information about which tax groups use this tax
      const taxGroupsUsingThisTax = await taxCollection
        .aggregate([
          {
            $match: {
              branch_id: this.normalizeId(this.branchId),
              tax_group: 'yes',
              license: this.normalizeId(this.licenseId),
            },
          },
          { $unwind: '$tax_fields' },
          { $match: { 'tax_fields.tax_id': this.normalizeId(id) } },
          {
            $project: {
              _id: 1,
              name: 1,
              'tax_fields.tax_id': 1,
              'tax_fields.tax_name': 1,
            },
          },
        ])
        .toArray();

      if (taxGroupsUsingThisTax.length > 0) {
        const groupNames = taxGroupsUsingThisTax.map((g) => g.name || 'Unnamed').join(', ');
        return {
          status: false,
          data: null,
          message: `This tax is used in tax group(s): ${groupNames}. Please remove it from the group(s) first.`,
        };
      }

      // PHP lines 1485-1489: Delete with _id, branch_id, and license filters
      const deleteFilter = {
        _id: this.normalizeId(id),
        branch_id: this.normalizeId(this.branchId),
        license: this.normalizeId(this.licenseId),
      };

      const result = await taxCollection.deleteOne(deleteFilter);

      if (result.deletedCount === 0) {
        return {
          status: false,
          data: null,
          message: 'Tax not found or you do not have permission to delete it',
        };
      }

      return {
        status: true,
        data: result.deletedCount,
        message: 'Tax deleted successfully',
      };
    } catch (error) {
      console.error('Error in deleteTaxModel:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async addTaxGroupModel(data) {
    try {
      const taxCollection = await this.getCollection(this.taxCollection);

      // PHP lines 1905-1918: Check for duplicate tax group name in same branch
      const existingTaxGroup = await taxCollection.findOne({
        branch_id: this.normalizeId(this.branchId),
        name: data.tax_name,
        license: this.normalizeId(this.licenseId),
      });

      if (existingTaxGroup) {
        return {
          status: false,
          data: null,
          message: 'This tax details already exist in our system',
        };
      }

      // PHP lines 1920-1930: Process tax_fields array and calculate sum
      const taxValue = data.tax_fields || [];
      const tax_data = [];
      let sum_tax_value = 0;

      for (const taxdocument of taxValue) {
        tax_data.push({
          tax_id: this.normalizeId(taxdocument.tax_id),
          tax_name: taxdocument.tax_name,
          tax_value: parseFloat(taxdocument.tax_value),
        });
        sum_tax_value += parseFloat(taxdocument.tax_value);
      }

      // PHP lines 1932-1947: Build insert data structure
      const currentDate = new Date();
      const branchName = await this.getBranchName();

      const insertData = {
        branch_id: this.normalizeId(this.branchId),
        branch_name: branchName,
        name: data.tax_name,
        rate: sum_tax_value,
        tax_fields: tax_data,
        tax_group: 'yes',
        created_date: currentDate,
        created_by: this.user?.username || 'system',
        created_by_id: this.normalizeId(this.user?._id) || null,
        updated_date: currentDate,
        updated_by: this.user?.username || 'system',
        updated_by_id: this.normalizeId(this.user?._id) || null,
        license: this.normalizeId(this.licenseId),
      };

      // PHP lines 1948-1954: Insert and return success
      const insertResult = await taxCollection.insertOne(insertData);
      const lastInsertedId = insertResult.insertedId;

      return {
        status: true,
        data: lastInsertedId.toString(),
        message: 'Tax Group Added Successfully',
      };
    } catch (error) {
      console.error('Error in addTaxGroupModel:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async editTaxGroupModel(data) {
    try {
      const taxCollection = await this.getCollection(this.taxCollection);
      const id = data.tax_id || data.id;
      if (!id) throw new Error('Tax Group ID is required');

      // PHP lines 1969-1982: Check for duplicate tax group name (excluding current record)
      const existingTaxGroup = await taxCollection.findOne({
        branch_id: this.normalizeId(this.branchId),
        name: data.tax_name,
        license: this.normalizeId(this.licenseId),
      });

      if (existingTaxGroup && existingTaxGroup._id.toString() !== id.toString()) {
        return {
          status: false,
          data: null,
          message: 'This tax group details already exist in our system',
        };
      }

      // PHP lines 1984-1994: Process tax_fields array and calculate sum
      const taxValue = data.tax_fields || [];
      const tax_data = [];
      let sum_tax_value = 0;

      for (const taxdocument of taxValue) {
        tax_data.push({
          tax_id: this.normalizeId(taxdocument.tax_id),
          tax_name: taxdocument.tax_name,
          tax_value: parseFloat(taxdocument.tax_value),
        });
        sum_tax_value += parseFloat(taxdocument.tax_value);
      }

      // PHP lines 1996-2004: Build update data structure
      const currentDate = new Date();
      const updateData = {
        name: data.tax_name,
        rate: sum_tax_value,
        tax_fields: tax_data,
        updated_date: currentDate,
        updated_by: this.user?.username || 'system',
        updated_by_id: this.normalizeId(this.user?._id) || null,
      };

      // PHP lines 2006-2016: Update the tax group record
      const result = await taxCollection.updateOne(
        { _id: this.normalizeId(id), license: this.normalizeId(this.licenseId) },
        { $set: updateData }
      );

      return {
        status: true,
        data: result.modifiedCount.toString(),
        message: 'Tax Group Updated Successfully',
      };
    } catch (error) {
      console.error('Error in editTaxGroupModel:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async deleteTaxGroupModel(id) {
    return this.deleteTaxModel(id);
  }

  // Tax Aliases for Controller Compatibility
  async getTaxAllModel(data) {
    return this.getTaxAll(data?.tax_group || 'all');
  }

  async getTaxGroupModel(data) {
    return this.getTaxGroup(data?.tax_id);
  }

  // Payment Keys
  async paymentKeyModel(data) {
    try {
      const collection = await this.getCollection();

      // Match PHP structure: payment_gateway object with key, secret, name, status
      // Frontend sends status as STRING 'true' or 'false', not boolean
      /*
       * The key and secret are encrypted before they are stored. They are a
       * merchant's Razorpay credentials - whoever holds them can take and
       * refund payments as the shop - and they used to sit in the raw database
       * files where `strings` finds them.
       *
       * The provider name and the on/off flag stay readable so a settings page
       * can render without needing the key. field-policy.js records why, and
       * marks this cloud-only for the edition where Cloud makes the payment
       * call and the till never holds the secret at all.
       */
      const { encryptCredentialObject } = require('../utils/secret-field');

      const paymentGateway = encryptCredentialObject({
        key: data.key || '',
        secret: data.secret || '',
        name: 'razorpay',
        status: data.status || 'false', // Store as string to match PHP/frontend
      });

      // Convert branchId to ObjectId if it's a string
      const branchObjectId =
        typeof this.branchId === 'string' ? new ObjectId(this.branchId) : this.branchId;

      const result = await collection.updateOne(
        { _id: branchObjectId, license: this.licenseId },
        { $set: { payment_gateway: paymentGateway } }
      );

      if (result.matchedCount === 0) {
        return {
          status: false,
          data: 'error',
          message: 'Branch not found or unauthorized',
        };
      }

      return {
        status: true,
        data: data.status, // Return the status value that was set
        message: 'Payment Gateway Updated',
      };
    } catch (error) {
      console.error('Error in paymentKeyModel:', error);
      return {
        status: false,
        data: 'error',
        message: error.message,
      };
    }
  }

  async phonepePaymentKeyModel(data) {
    try {
      const collection = await this.getCollection();

      // Handle string boolean values from frontend
      let statusValue = data.status ?? false;
      if (typeof statusValue === 'string') {
        statusValue = statusValue === 'true' || statusValue === '1';
      }

      const updateData = {
        phonepe_payment_gateway: {
          merchantId: data.merchantId ?? null,
          saltKey: data.saltKey ?? null,
          name: 'phonepe',
          status: statusValue,
        },
        updated_at: new Date(),
        updated_by: this.user?.username || 'system',
        updated_by_id: this.user?._id || null,
      };

      const result = await collection.updateOne(
        { _id: this.branchId, license: this.licenseId },
        { $set: updateData }
      );

      return {
        status: true,
        data: statusValue, // Return boolean status like PHP
        message: 'Phonepe Payment Gateway Updated',
      };
    } catch (error) {
      console.error('Error in phonepePaymentKeyModel:', error);
      return {
        status: false,
        data: 'error',
        message: error.message,
      };
    }
  }

  // General Settings Updates
  async updateTextLocalSmsSetting(data) {
    return this.updateSmsSetting('textlocal', data);
  }

  async editWay2SmsSetting(data) {
    return this.updateSmsSetting('way2sms', data);
  }

  async changePasswordModel(data) {
    try {
      const bcrypt = require('bcryptjs');

      // Validate passwords match
      if (data.new_password !== data.confirm_password) {
        return { status: false, message: 'Passwords do not match' };
      }

      const usersCollection = await this.getCollection('users');
      const user = await usersCollection.findOne({ _id: this.normalizeId(this.user._id) });

      if (!user) {
        return { status: false, message: 'User not found' };
      }

      // Verify old password - compare with hashed password in database
      if (!user.password) {
        return { status: false, message: 'User password not set' };
      }

      // Try comparing password - first with base64 encoding (PHP behavior), then without
      const base64OldPassword = Buffer.from(data.old_password).toString('base64');
      let oldPasswordValid = await bcrypt.compare(base64OldPassword, user.password);

      // If base64 comparison fails, try without base64 (for passwords created without base64)
      if (!oldPasswordValid) {
        oldPasswordValid = await bcrypt.compare(data.old_password, user.password);
      }

      if (!oldPasswordValid) {
        /* Recorded too. Somebody repeatedly failing to change a password is
           either a person who has forgotten it or somebody working through a
           list, and the address is what tells those apart. */
        await recordAudit(await this.getDB().catch(() => null), {
          event: 'password_change_failed',
          actor: { id: String(user._id), name: user.email || user.username || '' },
          target: { id: String(user._id), name: user.email || user.username || '', type: 'user' },
          ip: this.ip,
          userAgent: this.userAgent,
          branchId: this.branchId,
          license: this.licenseId,
          extra: { reason: 'current password did not match' },
        });
        return { status: false, message: 'Current password is incorrect' };
      }

      // Hash new password - base64 encode first, then hash (matching PHP behavior)
      const base64NewPassword = Buffer.from(data.new_password).toString('base64');
      const hashedPassword = await bcrypt.hash(base64NewPassword, 12);

      // Generate new userkey
      const random =
        new Date().toLocaleDateString('en-GB').replace(/\//g, '') + Math.random().toString();
      const newUserKey = await bcrypt.hash(random, 10);

      const updateData = {
        password: hashedPassword,
        userkey: newUserKey,
        updated_at: new Date(),
      };

      const result = await usersCollection.updateOne(
        { _id: this.normalizeId(this.user._id) },
        { $set: updateData }
      );

      if (result.modifiedCount === 0) {
        return { status: false, message: 'Failed to update password' };
      }

      /*
       * The event that could not be answered.
       *
       * When a shop was locked out, the only evidence a password had changed
       * was a timestamp on the user document - no actor, no address, nothing
       * to tell the owner whether it was them last Tuesday or somebody else.
       * The password itself is never written here; recordAudit redacts any
       * field whose name looks like a secret regardless of what is passed.
       */
      await recordAudit(await this.getDB().catch(() => null), {
        event: 'password_changed',
        actor: { id: String(user._id), name: user.email || user.username || '' },
        target: { id: String(user._id), name: user.email || user.username || '', type: 'user' },
        ip: this.ip,
        userAgent: this.userAgent,
        branchId: this.branchId,
        license: this.licenseId,
        extra: { method: 'self_service_change_password' },
      });

      return {
        status: true,
        data: result.modifiedCount,
        message: 'Password updated successfully',
      };
    } catch (error) {
      console.error('Error in changePasswordModel:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async salesSmsReceiptModel(data) {
    try {
      // Import SMS service dynamically to avoid circular dependencies
      const smsService = require('../services/sms.service');

      // Prepare SMS data matching PHP implementation
      const smsData = {
        customer_sms_id: data.customer_sms_id,
        customer_sms_name: data.customer_sms_name,
        customer_sms_fullphone: data.customer_sms_fullphone,
        orderId: this.user?._id || data.orderId,
        license: this.licenseId,
        timezone: this.constructor.currentTimeZone || 'Asia/Kolkata',
        receiptPublicBase: this.receiptPublicBase,
      };

      // A shop's configured sender owns its receipt delivery too. Never silently
      // fall back to the platform account after that sender rejects a request.
      const MessagingService = require('../services/messaging.service');
      const messaging = new MessagingService();
      const settings = await messaging._raw(this.branchId);
      if (settings.sms_provider) {
        let { url } = await require('../services/receipt-document.service').prepare(
          data.customer_sms_id,
          this.branchId
        );
        if (!url && this.receiptPublicBase) {
          const encryptedId = require('../utils/encryption').generateEncryptedId(
            data.customer_sms_id
          );
          url = `${this.receiptPublicBase}/customersMailPrint.html?id=${encodeURIComponent(encryptedId)}`;
        }
        if (!url) {
          return {
            status: false,
            data: null,
            message:
              'Receipt sharing is unavailable. Configure receipt file storage before sending an SMS bill.',
          };
        }
        const sent = await messaging.sendSms(
          this.branchId,
          data.customer_sms_fullphone,
          `Hi ${data.customer_sms_name}, view your receipt: ${url}`,
          { purpose: 'receipt', name: data.customer_sms_name, url }
        );
        return {
          status: sent.ok,
          data: sent.ok ? 'accepted' : null,
          message: sent.ok ? 'Receipt accepted by SMS provider' : sent.error,
        };
      }
      const result = await smsService.sendSalesReceipt(smsData);

      return result;
    } catch (error) {
      console.error('Error in salesSmsReceiptModel:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async saveWhatsAppReceiptModel(data) {
    try {
      const changes = {};
      for (const key of ['whatsapp_receipt', 'whatsapp_auto_receipt']) {
        if (Object.prototype.hasOwnProperty.call(data, key))
          changes[key] = this.toBoolean(data[key]);
      }
      if (!Object.keys(changes).length)
        return { status: false, message: 'Missing receipt setting' };

      console.log('[WHATSAPP RECEIPT] Saving with context:', {
        branchId: this.branchId,
        licenseId: this.licenseId,
        changes,
      });

      // Update branch settings
      const Branch = require('./branch.model');
      const result = await Branch.findByIdAndUpdate(
        this.branchId,
        {
          $set: changes,
        },
        {
          new: true,
          lean: true,
        }
      );

      console.log('[WHATSAPP RECEIPT] Update result:', result ? 'Success' : 'Branch not found');

      if (!result) {
        return {
          status: false,
          data: null,
          message: 'Branch not found',
        };
      }

      return {
        status: true,
        data: changes,
        message: 'WhatsApp receipt setting saved successfully',
      };
    } catch (error) {
      console.error('Error in saveWhatsAppReceiptModel:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async getWhatsAppReceiptModel() {
    try {
      const Branch = require('./branch.model');
      const branch = await Branch.findById(
        this.branchId,
        { whatsapp_receipt: 1, whatsapp_auto_receipt: 1 },
        { lean: true }
      );

      if (!branch) {
        return {
          status: false,
          data: null,
          message: 'Branch not found',
        };
      }

      return {
        status: true,
        data: {
          whatsapp_receipt: branch.whatsapp_receipt || false,
          whatsapp_auto_receipt: branch.whatsapp_auto_receipt === true,
        },
        message: 'WhatsApp receipt setting retrieved successfully',
      };
    } catch (error) {
      console.error('Error in getWhatsAppReceiptModel:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async deleteStoreCollection(collectionName) {
    try {
      if (!collectionName) throw new Error('Collection name required');
      const collection = await this.getCollection(collectionName);

      // Safety check: only allow specific collections
      const allowed = ['customers', 'suppliers', 'items', 'sales', 'receivings', 'expenses'];
      if (!allowed.includes(collectionName)) {
        return { status: false, message: 'Deletion of this collection is not allowed' };
      }

      const result = await collection.deleteMany({
        branch_id: this.branchId,
        license: this.licenseId,
      });

      return {
        status: true,
        data: result.deletedCount,
        message: `${collectionName} data deleted successfully`,
      };
    } catch (error) {
      console.error('Error in deleteStoreCollection:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async deleteAllSelectedCollection(data) {
    try {
      const collections = data.collections || [];
      const results = {};

      for (const col of collections) {
        const res = await this.deleteStoreCollection(col);
        results[col] = res.status ? 'Deleted' : 'Failed';
      }

      return {
        status: true,
        data: results,
        message: 'Selected collections processed',
      };
    } catch (error) {
      console.error('Error in deleteAllSelectedCollection:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async updateCommonCustomerSettings(customerId) {
    return this.updateCommonSettings({ default_customer: customerId });
  }

  async updateCommonSupplierSettings(supplierId) {
    return this.updateCommonSettings({ default_supplier: supplierId });
  }

  async addPaymentFiledModel(data) {
    try {
      const collection = await this.getCollection(this.paymentCollection);

      // Normalise context ids so they match the filters used in
      // getPaymentAllModel() / buildFilter(), which expect ObjectId values.
      const branchId = this.normalizeId(this.branchId);
      const licenseId = this.normalizeId(this.licenseId);

      console.log('DEBUG - addPaymentFiledModel context:', {
        raw_branchId: this.branchId,
        normalized_branchId: branchId,
        raw_licenseId: this.licenseId,
        normalized_licenseId: licenseId,
        payment_value: data.payment_value,
      });

      // Check if payment with same name already exists (PHP line 1775-1788)
      const existingPayment = await collection.findOne({
        branch_id: branchId,
        payment_field: data.payment_value,
        license: licenseId,
      });

      if (existingPayment) {
        console.log('DEBUG - Duplicate payment found:', existingPayment._id);
        return {
          status: false,
          data: null,
          message: 'This field details already exist in our system',
        };
      }

      const now = new Date();

      // Store both payment_field and payment_value to mirror the legacy PHP
      // structure while keeping the newer field name for clarity. This
      // ensures that getPaymentAllModel(), which reads either
      // doc.payment_field or doc.payment_value, and the Settings UI both see
      // the same value.
      const baseDoc = {
        payment_field: data.payment_value,
        payment_value: data.payment_value,
        created_date: now,
        updated_date: now,
        created_by: this.user?.username || 'system',
        created_by_id: this.normalizeId(this.user?._id),
        updated_by: this.user?.username || 'system',
        updated_by_id: this.normalizeId(this.user?._id),
        license: licenseId,
        branch_id: branchId,
      };

      console.log('DEBUG - Document to insert:', baseDoc);

      const insertResult = await collection.insertOne(baseDoc);
      const insertedId = insertResult.insertedId;

      // For closer PHP parity, also maintain a payment_fields array with a
      // single entry referencing this field.
      const paymentFieldEntry = {
        field_id: insertedId,
        field_value: data.payment_value,
      };

      await collection.updateOne(
        { _id: insertedId, license: licenseId },
        { $set: { payment_fields: [paymentFieldEntry] } }
      );

      return {
        status: true,
        data: insertedId,
        message: 'Payment method added successfully',
      };
    } catch (error) {
      console.error('Error in addPaymentFiledModel:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async editPaymentFiledModel(data) {
    try {
      const collection = await this.getCollection(this.paymentCollection);
      // PHP uses payment_id field (line 1837, 1848)
      const id = data.payment_id || data.id || data._id;
      if (!id) throw new Error('ID is required');

      // PHP line 1836-1839: Build payment_data array
      const payment_data = [
        {
          field_id: this.normalizeId(id),
          field_value: data.payment_value,
        },
      ];

      // PHP lines 1841-1846: Build updateData matching PHP structure
      const updateData = {
        payment_field: data.payment_value,
        payment_value: data.payment_value,
        ...(typeof data.enabled === 'boolean' ? { enabled: data.enabled } : {}),
        payment_fields: payment_data,
        updated_date: new Date(),
        updated_by: this.user?.username || 'system',
        updated_by_id: this.user?._id || null,
      };

      // Both branch_id and license are stored as ObjectId in the database
      const filter = {
        _id: this.normalizeId(id),
        branch_id: this.normalizeId(this.branchId),
        license: this.normalizeId(this.licenseId),
      };

      console.log('DEBUG - editPaymentFiledModel filter:', filter);

      const result = await collection.updateOne(filter, { $set: updateData });

      console.log('DEBUG - editPaymentFiledModel result:', {
        modifiedCount: result.modifiedCount,
        matchedCount: result.matchedCount,
      });

      return {
        status: true,
        data: result.modifiedCount,
        message: 'Payment method updated successfully',
      };
    } catch (error) {
      console.error('Error in editPaymentFiledModel:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async deletePaymentFiledModel(id) {
    try {
      const collection = await this.getCollection(this.paymentCollection);
      if (!id) throw new Error('ID is required');

      // Both branch_id and license are stored as ObjectId in the database
      const filter = {
        _id: this.normalizeId(id),
        branch_id: this.normalizeId(this.branchId),
        license: this.normalizeId(this.licenseId),
      };

      console.log('DEBUG - deletePaymentFiledModel filter:', filter);

      const doc = await collection.findOne(filter);
      if (doc) await BaseModel.deletedDocumentBackup(this.paymentCollection, doc);
      const result = await collection.deleteOne(filter);

      console.log('DEBUG - deletePaymentFiledModel result:', {
        deletedCount: result.deletedCount,
        acknowledged: result.acknowledged,
      });

      // Only return success if something was actually deleted
      if (result.deletedCount > 0) {
        return {
          status: true,
          data: result.deletedCount,
          message: 'Field deleted successfully',
        };
      } else {
        return {
          status: false,
          data: result.deletedCount,
          message: 'Payment not found or already deleted',
        };
      }
    } catch (error) {
      console.error('Error in deletePaymentFiledModel:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  /**
   * Update email settings
   * @param {Object} data - Email settings data
   * @returns {Promise<Object>} - Result of the operation
   */
  async editEmailSetting(data) {
    try {
      const collection = await this.getCollection();
      const updateData = {
        'email.host': data.host?.trim() || '',
        'email.port': parseInt(data.port, 10) || 587,
        'email.username': data.username?.trim() || '',
        'email.password': data.password?.trim() || '',
        'email.encryption': data.encryption?.trim() || 'tls',
        'email.from_address': data.from_address?.trim() || '',
        'email.from_name': data.from_name?.trim() || '',
        updated_at: new Date(),
        updated_by: this.user?.username || 'system',
        updated_by_id: this.user?._id || null,
      };

      const result = await collection.updateOne(
        { _id: this.branchId, license: this.licenseId },
        { $set: updateData }
      );

      return {
        status: true,
        data: result.modifiedCount,
        message: 'Email settings updated successfully',
      };
    } catch (error) {
      console.error('Error in editEmailSetting:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  /**
   * Update SMS settings
   * @param {string} type - Type of SMS provider (way2sms, textlocal, etc.)
   * @param {Object} data - SMS settings data
   * @returns {Promise<Object>} - Result of the operation
   */
  async updateSmsSetting(type, data) {
    try {
      const collection = await this.getCollection();
      let updateData = {
        smstype: type,
        updated_at: new Date(),
        updated_by: this.user?.username || 'system',
        updated_by_id: this.user?._id || null,
      };

      if (type === 'way2sms') {
        updateData = {
          ...updateData,
          // the userid is an identifier; the key and password are credentials
          // and are no longer sent back to the form, so empty means unchanged
          way2sms_userid: data.way2sms_userid?.trim() || '',
          ...secretUpdate('way2sms_api', data.way2sms_api),
          ...secretUpdate('way2sms_password', data.way2sms_password),
        };
      } else if (type === 'textlocal') {
        updateData = {
          ...updateData,
          textlocal_sender: data.textlocal_sender?.trim() || '',
          ...secretUpdate('textlocal_api', data.textlocal_api),
        };
      }

      const result = await collection.updateOne(
        { _id: this.branchId, license: this.licenseId },
        { $set: updateData }
      );

      return {
        status: true,
        data: result.modifiedCount,
        message: `${type} SMS settings updated successfully`,
      };
    } catch (error) {
      console.error(`Error in updateSmsSetting (${type}):`, error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async getTaxAll(taxGroup = 'all') {
    try {
      const collection = await this.getCollection(this.taxCollection);
      const filter = this.buildFilter();
      if (taxGroup !== 'all') {
        filter.tax_group = taxGroup;
      }
      const cursor = await collection.find(filter).sort({ rate: 1 }).toArray();
      const data = cursor.map((doc) => this.formatTaxDocument(doc)).filter(Boolean);
      return {
        status: true,
        data,
        message: 'success',
      };
    } catch (error) {
      console.error('Error in getTaxAll:', error);
      const fallback = this.getFallbackTaxList(taxGroup);
      if (fallback.length) {
        return {
          status: true,
          data: fallback,
          message: 'success',
        };
      }
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async getTaxGroup(taxId) {
    try {
      // PHP lines 1165-1167: Get all individual taxes (tax_group='no')
      const data = { tax_group: 'no' };
      const getAll = await this.getTaxAllModel(data);

      // PHP lines 1168-1173: Find the specific tax group document
      const taxCollection = await this.getCollection(this.taxCollection);
      const document = await taxCollection.findOne({
        branch_id: this.normalizeId(this.branchId),
        _id: this.normalizeId(taxId),
        license: this.normalizeId(this.licenseId),
      });

      if (!document) {
        return { status: false, data: null, message: 'Tax group not found' };
      }

      // PHP lines 1174-1180: Extract tax_fields and build checked array
      const items = document.tax_fields || [];
      const tax_value = [];
      for (const item of items) {
        tax_value.push({
          checked_tax: item.tax_id ? item.tax_id.toString() : '',
        });
      }

      // PHP lines 1181-1183: Build response structure
      const arr_value = {
        name: document.name,
        getall: getAll.data || [],
        checked: tax_value,
      };

      // PHP lines 1184-1188: Return success response
      return {
        status: true,
        data: arr_value,
        message: 'success',
      };
    } catch (error) {
      console.error('Error in getTaxGroup:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async getTaxSuggestions(query = '') {
    try {
      const collection = await this.getCollection(this.taxCollection);
      const filter = this.buildFilter(
        query
          ? {
              name: { $regex: searchPattern(query), $options: 'i' },
            }
          : {}
      );
      const docs = await collection.find(filter).limit(20).toArray();
      const suggestions = docs
        .map((doc) => this.formatTaxDocument(doc))
        .filter(Boolean)
        .map((doc) => ({
          tax_id: doc.tax_id,
          tax_name: doc.tax_name,
          tax_value: doc.tax_value,
        }));
      return {
        status: true,
        data: suggestions,
        message: 'success',
      };
    } catch (error) {
      console.error('Error in getTaxSuggestions:', error);
      const fallback = this.getFallbackTaxList('all')
        .filter((doc) => (query ? doc.tax_name.toLowerCase().includes(query.toLowerCase()) : true))
        .slice(0, 20)
        .map((doc) => ({
          tax_id: doc.tax_id,
          tax_name: doc.tax_name,
          tax_value: doc.tax_value,
        }));
      if (fallback.length) {
        return {
          status: true,
          data: fallback,
          message: 'success',
        };
      }
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  /**
   * Get system settings
   * @returns {Promise<Object>} - System settings
   */
  async getSystemSettings() {
    try {
      const collection = await this.getCollection();
      const settings = await collection.findOne(
        { _id: this.branchId, license: this.licenseId },
        {
          projection: {
            _id: 0,
            email: 1,
            smstype: 1,
            way2sms_api: 1,
            way2sms_userid: 1,
            textlocal_sender: 1,
            textlocal_api: 1,
          },
        }
      );

      return {
        status: true,
        data: settings || {},
        message: 'System settings retrieved successfully',
      };
    } catch (error) {
      console.error('Error in getSystemSettings:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  /**
   * Get all tax entries
   * @param {Object} filters - Filters to apply
   * @param {Object} options - Pagination and sorting options
   * @returns {Promise<Object>} - Paginated list of tax entries
   */
  async getTaxes(filters = {}, options = {}) {
    try {
      const taxCollection = await this.getCollection(this.taxCollection);

      // Apply default filters and pagination
      const defaultFilters = { license: this.licenseId };
      const defaultOptions = {
        page: 1,
        limit: 10,
        sort: { created_at: -1 },
      };

      // Merge provided filters and options with defaults
      const mergedFilters = { ...defaultFilters, ...filters };
      const mergedOptions = { ...defaultOptions, ...options };

      return await this.paginate(mergedFilters, mergedOptions, this.taxCollection);
    } catch (error) {
      console.error('Error in getTaxes:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }
  async getDenomAllModel() {
    try {
      const collection = await this.getCollection(this.denomCollection);

      // Denom collection stores branch_id as string, license as ObjectId
      if (!this.branchId || !this.licenseId) {
        return { status: false, data: [], message: 'Branch context is required' };
      }
      const filter = {
        branch_id: this.branchId.toString(),
        license: this.normalizeId(this.licenseId),
      };

      // PHP just retrieves existing denominations without auto-creation
      const pipeline = [
        { $match: filter },
        {
          $project: {
            denom_id: '$_id',
            denom_value: { $ifNull: ['$denom_value', '$cash_field'] },
          },
        },
        {
          $group: {
            _id: {
              denom_id: '$denom_id',
              denom_value: '$denom_value',
            },
          },
        },
        { $sort: { '_id.denom_value': 1 } },
      ];

      const raw = await collection.aggregate(pipeline).toArray();

      const data = raw
        .map((doc) => {
          const denomId = doc._id?.denom_id;
          const denomValueRaw = doc._id?.denom_value;

          const denomValue =
            typeof denomValueRaw === 'number' ? denomValueRaw : parseFloat(denomValueRaw);

          if (!denomId || !Number.isFinite(denomValue)) {
            return null;
          }

          return {
            denom_id:
              typeof denomId === 'string' ? denomId : denomId.toString?.() || String(denomId),
            denom_value: denomValue,
          };
        })
        .filter(Boolean);

      return {
        status: true,
        data,
        message: 'Denomination list retrieved',
      };
    } catch (error) {
      console.error('Error in getDenomAllModel:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async addDenomModel(data) {
    return this.addDenomFiledModel(data);
  }

  async addDenomDataModel(data) {
    return this.addDenomFiledModel(data);
  }

  async addDenomFiledModel(data) {
    try {
      const collection = await this.getCollection(this.denomCollection);

      // PHP lines 1532-1546: Check for duplicate cash_field value
      // Denom collection stores branch_id as string, license as ObjectId
      const recordsFiltered = await collection.findOne({
        branch_id: this.branchId.toString(),
        cash_field: parseFloat(data.denom_value),
        license: this.normalizeId(this.licenseId),
      });

      if (recordsFiltered) {
        return {
          status: false,
          data: null,
          message: 'This field details already exist in our system',
        };
      }

      // PHP lines 1548-1561: Get branch_name and build insert data
      const branch_name = await this.getBranchName();
      const mongoDate = new Date();

      // Denom collection stores branch_id as string, license as ObjectId
      const insertData = {
        branch_id: this.branchId.toString(),
        branch_name: branch_name,
        denom_value: parseFloat(data.denom_value), // Primary field used by getDenomAll
        cash_field: parseFloat(data.denom_value), // Legacy field for compatibility
        created_date: mongoDate,
        created_by: this.user?.username || 'system',
        created_by_id: this.normalizeId(this.user?._id),
        updated_date: mongoDate,
        updated_by: this.user?.username || 'system',
        updated_by_id: this.normalizeId(this.user?._id),
        license: this.normalizeId(this.licenseId),
      };

      // PHP lines 1562-1563: Insert document
      const insertOneResult = await collection.insertOne(insertData);
      const lastInsertedId = insertOneResult.insertedId;

      // PHP lines 1565-1575: Push to cash_fields array (two-step process)
      const field_array_data = {
        field_id: lastInsertedId,
        field_value: data.denom_value,
      };

      await collection.updateOne(
        {
          _id: lastInsertedId,
          branch_id: this.branchId.toString(),
          license: this.normalizeId(this.licenseId),
        },
        { $push: { cash_fields: field_array_data } }
      );

      // PHP lines 1576-1580: Return success response
      return {
        status: true,
        data: lastInsertedId.toString(),
        message: 'Field Added Successfully',
      };
    } catch (error) {
      console.error('Error in addDenomFiledModel:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async editDenomFiledModel(data) {
    try {
      const collection = await this.getCollection(this.denomCollection);
      // PHP line 1641: uses $data['denom_id']
      const id = data.denom_id || data.id || data._id;
      if (!id) throw new Error('ID is required');

      // PHP lines 1635-1648: Check for duplicate cash_field, excluding current ID
      // Denom collection stores branch_id as string, license as ObjectId
      const recordsFiltered = await collection.findOne({
        branch_id: this.branchId.toString(),
        cash_field: parseFloat(data.denom_value),
        license: this.normalizeId(this.licenseId),
      });

      if (recordsFiltered && recordsFiltered._id.toString() !== id.toString()) {
        return {
          status: false,
          data: null,
          message: 'This details already exist in our system',
        };
      }

      // PHP lines 1662: Build denom_data array for cash_fields
      const denom_data = [
        {
          field_id: this.normalizeId(id),
          field_value: data.denom_value,
        },
      ];

      // PHP lines 1665-1671: Build update data
      const mongoDate = new Date();
      const updateData = {
        denom_value: parseFloat(data.denom_value), // Update denom_value (used by getDenomAll)
        cash_field: parseFloat(data.denom_value), // Update cash_field (legacy field)
        cash_fields: denom_data,
        updated_date: mongoDate,
        updated_by: this.user?.username || 'system',
        updated_by_id: this.normalizeId(this.user?._id),
      };

      // PHP lines 1674-1677: Update document with _id, branch_id and license filters
      // Denom collection stores branch_id as string, license as ObjectId
      const result = await collection.updateOne(
        {
          _id: this.normalizeId(id),
          branch_id: this.branchId.toString(),
          license: this.normalizeId(this.licenseId),
        },
        { $set: updateData }
      );

      return {
        status: true,
        data: result.modifiedCount.toString(),
        message: 'Field Updated Successfully',
      };
    } catch (error) {
      console.error('Error in editDenomFiledModel:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async deleteDenomFiledModel(id) {
    try {
      const collection = await this.getCollection(this.denomCollection);
      if (!id) throw new Error('ID is required');

      // PHP lines 1709-1713: Delete with _id, branch_id, and license filters
      // Denom collection stores branch_id as string, license as ObjectId
      const result = await collection.deleteOne({
        _id: this.normalizeId(id),
        branch_id: this.branchId.toString(),
        license: this.normalizeId(this.licenseId),
      });

      if (result.deletedCount === 0) {
        return {
          status: false,
          data: null,
          message: 'Denomination not found or you do not have permission to delete it',
        };
      }

      return {
        status: true,
        data: result.deletedCount,
        message: 'Field deleted successfully',
      };
    } catch (error) {
      console.error('Error in deleteDenomFiledModel:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  // Table Order Methods
  /*
   * Modifier groups (VARIANT roadmap V2): "Toppings", "Spice level" -
   * named option sets with min/max selection rules and price deltas,
   * referenced by items and picked at sale time. Restaurant-module
   * surface; CRUD mirrors the table-order pattern beside it.
   */
  static normalizeModifierGroup(data = {}) {
    const name = String(data.name || '').trim();
    if (!name) return { error: 'The group needs a name.' };
    if (name.length > 60) return { error: 'Group name is too long (60 max).' };
    let min = parseInt(data.min, 10);
    let max = parseInt(data.max, 10);
    if (isNaN(min) || min < 0) min = 0;
    if (isNaN(max) || max < 0) max = 0; // 0 = no upper limit
    if (max !== 0 && max < min) return { error: 'Max picks cannot be below min picks.' };
    const rawOptions = Array.isArray(data.options) ? data.options : [];
    const options = [];
    const seen = new Set();
    for (const o of rawOptions) {
      const oname = String((o && o.name) || '').trim();
      if (!oname) continue;
      if (seen.has(oname.toLowerCase())) {
        return { error: 'Option "' + oname + '" appears twice.' };
      }
      seen.add(oname.toLowerCase());
      const delta = Number(o.price_delta);
      options.push({ name: oname, price_delta: Number.isFinite(delta) ? delta : 0 });
    }
    if (!options.length) return { error: 'The group needs at least one option.' };
    if (min > options.length) return { error: 'Min picks exceeds the number of options.' };
    return { value: { name, min, max, options } };
  }

  async getModifierGroupsModel() {
    try {
      const collection = await this.getCollection('modifier_groups');
      const list = await collection.find(this.buildFilter()).sort({ name: 1 }).toArray();
      return {
        status: true,
        data: list.map((doc) => ({
          id: doc._id.toString(),
          name: doc.name,
          min: doc.min || 0,
          max: doc.max || 0,
          options: doc.options || [],
        })),
        message: 'success',
      };
    } catch (error) {
      console.error('Error in getModifierGroupsModel:', error);
      return { status: false, data: null, message: error.message };
    }
  }

  async addModifierGroupModel(data) {
    try {
      const norm = SettingModel.normalizeModifierGroup(data);
      if (norm.error) return { status: false, data: null, message: norm.error };
      const collection = await this.getCollection('modifier_groups');
      const dup = await collection.findOne({
        ...this.buildFilter(),
        name: {
          $regex: new RegExp(
            '^' + norm.value.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$',
            'i'
          ),
        },
      });
      if (dup)
        return { status: false, data: null, message: 'A group with this name already exists.' };
      const now = new Date();
      const r = await collection.insertOne({
        ...norm.value,
        branch_id: this.normalizeId(this.branchId),
        branch_name: await this.getBranchName(),
        license: this.normalizeId(this.licenseId),
        created_date: now,
        created_by: this.user?.username || 'system',
        updated_date: now,
        updated_by: this.user?.username || 'system',
      });
      return {
        status: true,
        data: { id: r.insertedId.toString() },
        message: 'Modifier group created',
      };
    } catch (error) {
      console.error('Error in addModifierGroupModel:', error);
      return { status: false, data: null, message: error.message };
    }
  }

  async editModifierGroupModel(id, data) {
    try {
      if (!id) return { status: false, data: null, message: 'Group id required' };
      const norm = SettingModel.normalizeModifierGroup(data);
      if (norm.error) return { status: false, data: null, message: norm.error };
      const collection = await this.getCollection('modifier_groups');
      const r = await collection.updateOne(
        { _id: this.normalizeId(id), license: this.normalizeId(this.licenseId) },
        {
          $set: {
            ...norm.value,
            updated_date: new Date(),
            updated_by: this.user?.username || 'system',
          },
        }
      );
      if (!r.matchedCount) return { status: false, data: null, message: 'No such modifier group' };
      return { status: true, data: null, message: 'Modifier group updated' };
    } catch (error) {
      console.error('Error in editModifierGroupModel:', error);
      return { status: false, data: null, message: error.message };
    }
  }

  async deleteModifierGroupModel(id) {
    try {
      if (!id) return { status: false, data: null, message: 'Group id required' };
      /* Same protection tax rates get: a group items still point at does
         not silently vanish out from under their sale screens. */
      const items = await this.getCollection('items');
      const used = await items.countDocuments({
        license: this.normalizeId(this.licenseId),
        modifier_group_ids: new ObjectId(String(id)),
      });
      if (used > 0) {
        return {
          status: false,
          data: null,
          message: 'This group is used by ' + used + ' item(s). Remove it from them first.',
        };
      }
      const collection = await this.getCollection('modifier_groups');
      const removed = await collection.findOne({
        _id: new ObjectId(String(id)),
        license: this.normalizeId(this.licenseId),
      });
      if (removed) await BaseModel.deletedDocumentBackup('modifier_groups', removed);
      const r = await collection.deleteOne({
        _id: new ObjectId(String(id)),
        license: this.normalizeId(this.licenseId),
      });
      if (!r.deletedCount) return { status: false, data: null, message: 'No such modifier group' };
      return { status: true, data: null, message: 'Modifier group deleted' };
    } catch (error) {
      console.error('Error in deleteModifierGroupModel:', error);
      return { status: false, data: null, message: error.message };
    }
  }

  /*
   * Price lists (variant roadmap V4): customer-group pricing. A list is
   * keyed to a customer category and holds either a percentage rule
   * (percent_off - negative = markup) or per-item price overrides, or
   * both (overrides win). Resolution happens on the sale screen at line
   * price time; discounts and tax flow after it, unchanged.
   */
  static normalizePriceList(data = {}) {
    const categoryId = String(data.customer_category_id || '').trim();
    const customerId = String(data.customer_id || '').trim();
    if (customerId && (categoryId || !/^[a-f0-9]{24}$/.test(customerId)))
      return { error: 'Choose one customer or one category.' };
    if (!categoryId && !customerId)
      return { error: 'Pick the customer category this list prices for.' };
    let percent = Number(data.percent_off);
    if (!Number.isFinite(percent)) percent = 0;
    if (percent <= -1000 || percent >= 100) {
      return { error: 'Percent off must be below 100 (negative means markup).' };
    }
    const rawOverrides = Array.isArray(data.item_overrides) ? data.item_overrides : [];
    const overrides = [];
    const seen = new Set();
    for (const o of rawOverrides) {
      const itemId = String((o && o.item_id) || '').trim();
      const price = Number(o && o.price);
      if (!itemId || seen.has(itemId)) continue;
      if (!Number.isFinite(price) || price < 0) continue;
      seen.add(itemId);
      overrides.push({
        item_id: itemId,
        item_name: String((o && o.item_name) || '').trim(),
        price,
      });
    }
    if (!percent && !overrides.length) {
      return { error: 'A list needs a percentage or at least one item price.' };
    }
    return {
      value: {
        ...(customerId
          ? { customer_id: customerId }
          : {
              customer_category_id: categoryId,
              customer_category_name: String(data.customer_category_name || '').trim(),
            }),
        percent_off: percent,
        item_overrides: overrides,
      },
    };
  }

  async getPriceListsModel() {
    if (!this.licenseId || !this.branchId)
      return { status: false, data: null, message: 'Choose an outlet.' };
    try {
      const collection = await this.getCollection('price_lists');
      const list = await collection
        .find(this.buildFilter())
        .sort({ customer_category_name: 1 })
        .toArray();
      return {
        status: true,
        data: list.map((doc) => ({
          id: doc._id.toString(),
          ...(doc.customer_id
            ? { customer_id: doc.customer_id, customer_name: doc.customer_name }
            : {}),
          customer_category_id: String(doc.customer_category_id || ''),
          customer_category_name: doc.customer_category_name || '',
          percent_off: doc.percent_off || 0,
          item_overrides: (doc.item_overrides || []).map((o) => ({
            item_id: String(o.item_id || ''),
            item_name: o.item_name || '',
            price: o.price,
          })),
        })),
        message: 'success',
      };
    } catch (error) {
      console.error('Error in getPriceListsModel:', error);
      return { status: false, data: null, message: error.message };
    }
  }

  async savePriceListModel(data, { createOnly = false } = {}) {
    if (!this.licenseId || !this.branchId)
      return { status: false, data: null, message: 'Choose an outlet.' };
    try {
      const norm = SettingModel.normalizePriceList(data);
      if (norm.error) return { status: false, data: null, message: norm.error };
      const collection = await this.getCollection('price_lists');
      const now = new Date();
      const individual = norm.value.customer_id;
      if (individual) {
        const scope = this.buildFilter();
        if (!scope.license || !scope.branch_id)
          return { status: false, message: 'Choose an outlet.' };
        const customer = await (
          await this.getCollection('customers')
        ).findOne({
          ...scope,
          _id: new ObjectId(individual),
          is_deleted: { $ne: true },
          del_status: { $nin: [true, 1, '1'] },
          status: { $nin: ['inactive', 'disabled', 'deleted'] },
          is_active: { $ne: false },
        });
        if (!customer || (createOnly && customer.name !== data.customer_name))
          return { status: false, message: 'Check the selected customer.' };
        norm.value.customer_name = customer.name;
        await collection.createIndex(
          { license: 1, branch_id: 1, customer_id: 1 },
          { unique: true, partialFilterExpression: { customer_id: { $type: 'string' } } }
        );
      }
      if (createOnly) {
        const scope = this.buildFilter();
        if (!scope.license || !scope.branch_id) return { status: false };
        // Include the normal settings editor in the same uniqueness constraint.
        if (!individual)
          await collection.createIndex(
            { license: 1, branch_id: 1, customer_category_id: 1 },
            { unique: true, partialFilterExpression: { customer_category_id: { $type: 'string' } } }
          );
        const by = this.user?.username || 'system';
        const result = await collection.insertOne({
          ...scope,
          ...norm.value,
          created_date: now,
          updated_date: now,
          created_by: by,
          updated_by: by,
        });
        return { status: result.acknowledged, data: result.insertedId };
      }
      /* One list per category per branch - saving again replaces it, which
         is what a shopkeeper editing "Wholesale prices" means. */
      await collection.updateOne(
        {
          ...this.buildFilter(),
          ...(individual
            ? { customer_id: individual }
            : { customer_category_id: norm.value.customer_category_id }),
        },
        {
          $set: {
            ...norm.value,
            branch_id: this.normalizeId(this.branchId),
            license: this.normalizeId(this.licenseId),
            updated_date: now,
            updated_by: this.user?.username || 'system',
          },
          $setOnInsert: { created_date: now, created_by: this.user?.username || 'system' },
        },
        { upsert: true }
      );
      return { status: true, data: null, message: 'Price list saved' };
    } catch (error) {
      console.error('Error in savePriceListModel:', error);
      return { status: false, data: null, message: error.message };
    }
  }

  async deletePriceListModel(id) {
    if (!this.licenseId || !this.branchId)
      return { status: false, data: null, message: 'Choose an outlet.' };
    try {
      if (!id) return { status: false, data: null, message: 'List id required' };
      const collection = await this.getCollection('price_lists');
      const removed = await collection.findOne({
        _id: new ObjectId(String(id)),
        ...this.buildFilter(),
      });
      if (removed) await BaseModel.deletedDocumentBackup('price_lists', removed);
      const r = await collection.deleteOne({
        _id: new ObjectId(String(id)),
        ...this.buildFilter(),
      });
      if (!r.deletedCount) return { status: false, data: null, message: 'No such price list' };
      return { status: true, data: null, message: 'Price list deleted' };
    } catch (error) {
      console.error('Error in deletePriceListModel:', error);
      return { status: false, data: null, message: error.message };
    }
  }

  /*
   * The session branch's resolved tax profile (T2): what the country's tax
   * is CALLED, how its registration number is labelled and shaped, how it
   * displays. Presentation only - rates and math never travel here.
   */
  async getTaxProfileModel(country) {
    try {
      // Reference metadata only; this does not read another branch's settings.
      if (typeof country === 'string' && country.trim()) {
        const { code, profile } = require('../services/tax-profiles').profileForBranch({ country });
        return { status: true, data: { code, country, registration: profile.registration } };
      }
      const branchCollection = await this.getCollection();
      const branch = await branchCollection.findOne({
        _id: this.normalizeId(this.branchId),
        license: this.normalizeId(this.licenseId),
      });
      const taxProfiles = require('../services/tax-profiles');
      const { code, profile } = taxProfiles.profileForBranch(branch || {});
      /* The regime rides along so the Tax Configuration page can say which
         family the shop lives in without a second request; the shop's own
         override (the tax settings group) is applied by resolveRegime. */
      const { resolveRegime } = require('../services/tax-regime');
      let taxGroup = {};
      try {
        const SettingsRepository = require('../repositories/settings.repository');
        const r = await new SettingsRepository().resolveGroup('tax', {
          licenseId: this.licenseId,
          branchId: this.branchId,
        });
        if (r && r.status && r.data && r.data.values) taxGroup = r.data.values;
      } catch (e) {
        /* decisions unavailable -> profile alone answers */
      }
      const { regime } = resolveRegime(branch || {}, taxGroup);
      return {
        status: true,
        data: {
          code,
          regime,
          country: (branch && branch.country) || '',
          label: profile.label,
          registration: profile.registration,
          components: { mode: profile.components.mode },
          display: profile.display,
          decisions: taxGroup,
        },
        message: 'success',
      };
    } catch (error) {
      console.error('Error in getTaxProfileModel:', error);
      return { status: false, data: null, message: error.message };
    }
  }

  async getTableOrderAllModel() {
    try {
      const collection = await this.getCollection(this.tableOrderCollection);
      const filter = this.buildFilter();
      const list = await collection.find(filter).sort({ tableorder_value: 1 }).toArray();

      // PHP lines 2868-2887: Map _id to tableorder_id for frontend compatibility
      const tableorder_values = list.map((doc) => ({
        ...require('../utils/table-details').view(doc),
        tableorder_id: doc._id.toString(),
        tableorder_value: doc.tableorder_value,
      }));

      return {
        status: true,
        data: tableorder_values,
        message: 'success',
      };
    } catch (error) {
      console.error('Error in getTableOrderAllModel:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async addTableOrderFiledModel(data) {
    try {
      const collection = await this.getCollection(this.tableOrderCollection);

      await require('../utils/table-details').ensureIdentity(collection);

      // PHP Parity: Duplicate check (case-insensitive)
      // PHP: new MongoDB\BSON\Regex('^' . preg_quote($data['tableorder_value'], '/') . '$', 'i')
      const escapeRegExp = (string) => string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const escapedValue = escapeRegExp(data.tableorder_value);

      const duplicateCheck = await collection.findOne({
        branch_id: this.normalizeId(this.branchId),
        tableorder_value: { $regex: new RegExp(`^${escapedValue}$`, 'i') },
        license: this.normalizeId(this.licenseId),
      });

      if (duplicateCheck) {
        return {
          status: false,
          data: null,
          message: 'This field details already exist in our system',
        };
      }

      // PHP Parity: Fetch branch name
      const branchName = await this.getBranchName();
      const mongoDate = new Date();

      // PHP Parity: Insert Data Structure
      const insertData = {
        branch_id: this.normalizeId(this.branchId),
        branch_name: branchName,
        ...require('../utils/table-details').update(data),
        ...(await require('../utils/table-details').adjacentTables(collection, data, {
          branch_id: this.normalizeId(this.branchId),
          license: this.normalizeId(this.licenseId),
        })),
        tableorder_key: require('../utils/table-details').key(data.tableorder_value),
        captain_table_version: 0,
        tableorder_value: data.tableorder_value,
        created_date: mongoDate, // Matches PHP 'created_date'
        created_by: this.user?.username || 'system',
        created_by_id: this.normalizeId(this.user?._id),
        updated_date: mongoDate, // Matches PHP 'updated_date'
        updated_by: this.user?.username || 'system',
        updated_by_id: this.normalizeId(this.user?._id),
        license: this.normalizeId(this.licenseId),
      };

      const result = await collection.insertOne(insertData);
      const lastInsertedId = result.insertedId;

      // PHP Parity: Secondary update to push to tableorder_fields array
      const fieldArrayData = {
        field_id: lastInsertedId,
        field_value: data.tableorder_value,
      };

      await collection.updateOne(
        { _id: lastInsertedId, license: this.normalizeId(this.licenseId) },
        { $push: { tableorder_fields: fieldArrayData } }
      );

      return {
        status: true,
        data: lastInsertedId.toString(),
        message: 'Field Added Successfully',
      };
    } catch (error) {
      console.error('Error in addTableOrderFiledModel:', error);
      return {
        status: false,
        data: null,
        message: error.code === 11000 ? 'This table already exists.' : error.message,
      };
    }
  }

  async editTableOrderFiledModel(data) {
    try {
      const collection = await this.getCollection(this.tableOrderCollection);
      // PHP line 2969, 2980: uses $data['tableorder_id']
      const id = data.tableorder_id || data.id || data._id;
      if (!id) throw new Error('ID is required');
      if (typeof id !== 'string' || !ObjectId.isValid(id)) {
        throw new Error('A valid table order ID is required');
      }
      const tableFilter = {
        _id: new ObjectId(id),
        branch_id: this.normalizeId(this.branchId),
        license: this.normalizeId(this.licenseId),
      };
      await require('../utils/table-details').ensureIdentity(collection);
      const previous = await collection.findOne(tableFilter);
      if (!previous) throw new Error('Table not found.');

      // PHP lines 2968-2971: Build tableorder_data array
      const tableorder_data = [
        {
          field_id: this.normalizeId(id),
          field_value: data.tableorder_value,
        },
      ];

      // PHP lines 2973-2979: Build update data
      const mongoDate = new Date();
      const updateData = {
        ...require('../utils/table-details').update(data, previous),
        ...(await require('../utils/table-details').adjacentTables(
          collection,
          data,
          { branch_id: this.normalizeId(this.branchId), license: this.normalizeId(this.licenseId) },
          previous._id
        )),
        tableorder_key: require('../utils/table-details').key(data.tableorder_value),
        tableorder_value: data.tableorder_value,
        tableorder_fields: tableorder_data,
        updated_date: mongoDate,
        updated_by: this.user?.username || 'system',
        updated_by_id: this.normalizeId(this.user?._id),
      };

      const openOrders = await (
        await this.getCollection('sales')
      )
        .find(
          {
            branch_id: this.normalizeId(this.branchId),
            license: this.normalizeId(this.licenseId),
            table_number: previous.tableorder_value,
            ...require('../helpers/floor-eligibility').tableOccupancy(),
          },
          { projection: { person_count: 1 } }
        )
        .toArray();
      if (openOrders.length && updateData.tableorder_value !== previous.tableorder_value)
        throw new Error('Close the table before renaming it.');
      if (
        openOrders.length &&
        !require('../utils/table-details').accommodates(
          { ...previous, ...updateData },
          Math.max(...openOrders.map((order) => Number(order.person_count) || 1))
        )
      )
        throw new Error('Choose a table with enough seats.');

      // PHP lines 2981-2984: Update with tableorder_id and license filter
      const result = await collection.updateOne(tableFilter, {
        $set: updateData,
        $inc: { captain_table_version: 1 },
      });

      return {
        status: true,
        data: result.modifiedCount.toString(),
        message: 'Field Updated Successfully',
      };
    } catch (error) {
      console.error('Error in editTableOrderFiledModel:', error);
      return {
        status: false,
        data: null,
        message: error.code === 11000 ? 'This table already exists.' : error.message,
      };
    }
  }

  async deleteTableOrderFiledModel(id) {
    try {
      const collection = await this.getCollection(this.tableOrderCollection);
      if (!id) throw new Error('ID is required');
      /*
       * `id` comes from the settings request. Do not let a malformed value
       * remain an object in the Mongo filter: normalizeId deliberately keeps
       * legacy values unchanged when it cannot convert them.
       */
      if (typeof id !== 'string' || !ObjectId.isValid(id)) {
        throw new Error('A valid table order ID is required');
      }

      const filter = {
        _id: new ObjectId(id),
        branch_id: this.normalizeId(this.branchId),
        license: this.normalizeId(this.licenseId),
      };
      /*
       * A tombstone first, or the delete never leaves this machine.
       *
       * tableorder syncs now. Sync propagates a deletion only through the
       * recycle_bin tombstone every other synced collection writes; a bare
       * deleteOne is invisible to it. Worse than invisible: the other side
       * still holds the row and pushes it straight back, so a table removed
       * on the cloud would reappear from the till on the next cycle, every
       * cycle, forever.
       */
      const doc = await collection.findOne(filter);
      if (doc) {
        await BaseModel.deletedDocumentBackup(this.tableOrderCollection, doc);
      }
      const result = await collection.deleteOne(filter);

      if (result.deletedCount === 0) {
        return {
          status: false,
          data: null,
          message: 'Table order not found or you do not have permission to delete it',
        };
      }

      return {
        status: true,
        data: result.deletedCount,
        message: 'Field deleted successfully',
      };
    } catch (error) {
      console.error('Error in deleteTableOrderFiledModel:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  // Unit CRUD Methods (from PHP)
  async getUnitAllModel() {
    try {
      const collection = await this.getCollection(this.unitCollection);
      const filter = this.buildFilter();

      console.log('DEBUG - getUnitAllModel filter:', {
        branchId: this.branchId,
        licenseId: this.licenseId,
        filter: JSON.stringify(filter),
        filterBranchId: filter.branch_id?.toString(),
        filterLicense: filter.license?.toString(),
      });

      const cursor = await collection.find(filter).sort({ name: 1 }).limit(100);
      const docs = await cursor.toArray();

      console.log('DEBUG - getUnitAllModel results:', {
        count: docs.length,
        firstUnit: docs[0]
          ? {
              name: docs[0].name,
              branch_id: docs[0].branch_id?.toString(),
              license: docs[0].license?.toString(),
            }
          : null,
      });

      const units = docs.map((doc) => ({
        unit_id: doc._id?.toString?.() || doc._id,
        created_date: doc.created_date,
        unit_name: doc.name || '',
        unit_value: doc.value || doc.unit_value || '',
      }));

      return {
        status: true,
        data: units,
        message: 'success',
      };
    } catch (error) {
      console.error('Error in getUnitAllModel:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async addUnitModel(data) {
    try {
      const collection = await this.getCollection(this.unitCollection);

      // Check for duplicates
      const existing = await collection.findOne(this.buildFilter({ value: data.unit_value }));

      if (existing) {
        return {
          status: 'error',
          data: null,
          message: 'This unit details already exist in our system',
        };
      }

      const mongoDate = new Date();
      const insertData = {
        branch_id: this.normalizeId(this.branchId),
        branch_name: this.user?.branch_name || '',
        name: data.unit_name?.trim() || '',
        value: data.unit_value?.trim() || '',
        created_date: mongoDate,
        created_by: this.user?.username || 'system',
        created_by_id: this.normalizeId(this.user?._id),
        updated_date: mongoDate,
        updated_by: this.user?.username || 'system',
        updated_by_id: this.normalizeId(this.user?._id),
        license: this.normalizeId(this.licenseId),
      };

      const result = await collection.insertOne(insertData);

      return {
        status: true,
        data: result.insertedId?.toString?.() || result.insertedId,
        message: 'Unit Added Successfully',
      };
    } catch (error) {
      console.error('Error in addUnitModel:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async editUnitModel(data) {
    try {
      const collection = await this.getCollection(this.unitCollection);
      const mongoDate = new Date();
      const objectId = this.normalizeId(data.unit_id || data.id);

      if (!objectId) {
        throw new Error('Unit ID is required');
      }

      const updateData = {
        name: data.unit_name?.trim() || '',
        value: data.unit_value?.trim() || '',
        updated_date: mongoDate,
        updated_by: this.user?.username || 'system',
        updated_by_id: this.normalizeId(this.user?._id),
      };

      const result = await collection.updateOne(
        { _id: objectId, license: this.normalizeId(this.licenseId) },
        { $set: updateData }
      );

      return {
        status: true,
        data: result.modifiedCount,
        message: 'Unit Updated Successfully',
      };
    } catch (error) {
      console.error('Error in editUnitModel:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async deleteUnitModel(id) {
    try {
      const collection = await this.getCollection(this.unitCollection);
      if (!id) throw new Error('Unit ID is required');

      const result = await collection.deleteOne({
        _id: this.normalizeId(id),
        branch_id: this.normalizeId(this.branchId),
        license: this.normalizeId(this.licenseId),
      });

      if (result.deletedCount === 0) {
        return {
          status: false,
          data: null,
          message: 'Unit not found or you do not have permission to delete it',
        };
      }

      return {
        status: true,
        data: result.deletedCount,
        message: 'Unit deleted successfully',
      };
    } catch (error) {
      console.error('Error in deleteUnitModel:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  // Payment Methods
  async getPaymentAllModel() {
    try {
      const collection = await this.getCollection(this.paymentCollection);

      // Both branch_id and license are stored as ObjectId in the database
      const filters = {
        $and: [],
      };

      if (this.branchId) {
        filters.$and.push({ branch_id: this.normalizeId(this.branchId) });
      }
      if (this.licenseId) {
        filters.$and.push({ license: this.normalizeId(this.licenseId) });
      }

      console.log('DEBUG - getPaymentAllModel filter:', filters);

      // Use aggregation with $group to match PHP behavior - returns unique payment methods
      const pipeline = [
        { $match: filters },
        {
          $group: {
            _id: {
              payment_id: '$_id',
              payment_value: { $ifNull: ['$payment_field', '$payment_value'] },
              enabled: { $ifNull: ['$enabled', true] },
            },
          },
        },
        { $sort: { _id: 1 } },
      ];

      const paymentList = await collection.aggregate(pipeline).toArray();

      console.log('DEBUG - getPaymentAllModel found:', paymentList.length, 'unique payments');

      const branches = await this.getCollection();
      const branch = await branches.findOne({
        _id: this.normalizeId(this.branchId),
        license: this.normalizeId(this.licenseId),
      });
      const paymentMethods = require('../services/payment-methods');
      const upiAvailable = paymentMethods.defaults(branch || {}).includes('Upi');
      const payments = paymentList
        .filter((doc) => upiAvailable || paymentMethods.canonical(doc._id?.payment_value) !== 'Upi')
        .map((doc) => ({
          payment_id: doc._id?.payment_id?.toString?.() || doc._id?.payment_id || '',
          payment_value: doc._id?.payment_value || '',
          enabled: doc._id?.enabled !== false,
        }));

      return {
        status: true,
        data: payments,
        message: 'success',
      };
    } catch (error) {
      console.error('Error in getPaymentAllModel:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  // Store Details
  async getStoreDetails() {
    try {
      const collection = await this.getCollection();
      const branchId = this.normalizeId(this.branchId);
      const licenseId = this.normalizeId(this.licenseId);

      if (!branchId || !licenseId) {
        return {
          status: false,
          data: null,
          message: 'Branch and license context required',
        };
      }

      const settings = await collection.findOne({ _id: branchId, license: licenseId });

      if (!settings) {
        return {
          status: false,
          data: null,
          message: 'Store details not found',
        };
      }

      const storeDetails = {
        id: settings._id?.toString?.() || settings._id,
        store_name: settings.branch_name || '',
        store_address: settings.printing_address || '',
        store_email: settings.store_email || '',
        store_telephone: settings.store_telephone || '',
        store_alternativephone: settings.store_alternativephone || '',
        country: settings.country || '',
        pincode: settings.pincode || '',
        state: settings.state || '',
        city: settings.city || '',
      };

      return {
        status: true,
        data: [storeDetails],
        message: 'success',
      };
    } catch (error) {
      console.error('Error in getStoreDetails:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  // Forgot Password
  /*
   * @param {object} [req] the request, used ONLY to work out this shop's own
   *                       public address for the link in the email.
   */
  async getForgotUserDetails(email, req = null) {
    try {
      // Installation-wide, before looking up an account, so this error does
      // not disclose whether the submitted email exists.
      if (
        require('../utils/recovery-codes').enabled() &&
        !(process.env.BREVO_API_KEY || process.env.SENDINBLUE_KEY)
      ) {
        return {
          status: false,
          data: null,
          message:
            'Email recovery is unavailable on this installation. Use an offline recovery code, or ask your administrator for help.',
        };
      }
      const usersCollection = await this.getCollection('users');
      // Older shops may contain two addresses differing only by case.
      const matches = await usersCollection
        .find({ email: emailMatch(email) })
        .limit(2)
        .toArray();
      const user = matches.length === 1 ? matches[0] : null;

      if (!user) {
        return {
          status: true,
          data: null,
          message:
            'If an account uses this email address, we will send a password reset link. Check your inbox and spam folder.',
        };
      }

      const recovery = require('../utils/password-recovery');
      const challenge = recovery.issue(user);

      /*
       * The link goes to THIS shop, not to a hardcoded address.
       *
       * This used to read SERVER_NAME, which is set on no process in the
       * estate, fall through to the localhost branch, and mail every hosted
       * shop a link to http://localhost:3000 - the recipient's own computer,
       * on a port with nothing listening. Self-service recovery has therefore
       * never once worked for a cloud shop, which is why a locked-out owner
       * needed five days and a database session to get back into his till.
       *
       * publicPageUrl derives the address from the request, but accepts only a
       * host on a domain we actually run: a link inside an email we send is
       * exactly what password-reset poisoning targets.
       */
      const basePath = publicPageUrl(req, 'forgotpassword.html', {
        forgotpassword_Id: challenge.token,
      });

      if (!basePath) {
        /* Refused rather than sent. A dead link and a poisoned link are both
           worse than an error somebody can see and fix. */
        console.error(
          '[forgot-password] no trustworthy public address for this shop - ' +
            'set PUBLIC_BASE_URL. No email sent.'
        );
        return {
          status: false,
          data: null,
          message: 'Password reset is not configured for this shop. Please contact support.',
        };
      }

      // Send email via Brevo (matching PHP lines 714-729)
      try {
        const brevoApiKey = process.env.BREVO_API_KEY || process.env.SENDINBLUE_KEY;

        if (!brevoApiKey) {
          console.warn('BREVO_API_KEY not configured, skipping email send');
          return {
            status: true,
            data: null,
            message:
              'If an account uses this email address, we will send a password reset link. Check your inbox and spam folder.',
          };
        }

        const SibApiV3Sdk = require('sib-api-v3-sdk');
        const defaultClient = SibApiV3Sdk.ApiClient.instance;
        const apiKey = defaultClient.authentications['api-key'];
        apiKey.apiKey = brevoApiKey;

        const apiInstance = new SibApiV3Sdk.TransactionalEmailsApi();
        const sendSmtpEmail = new SibApiV3Sdk.SendSmtpEmail();

        sendSmtpEmail.to = [{ email: user.email, name: user.username }];
        // Keep recovery mail versioned with the API instead of the legacy provider template.
        Object.assign(
          sendSmtpEmail,
          require('../utils/password-reset-email')({
            name: [user.firstname, user.lastname].filter(Boolean).join(' '),
            url: basePath,
          })
        );
        sendSmtpEmail.sender = {
          name: process.env.WHITE_LABEL_NAME || 'Posnic',
          email: process.env.BREVO_SENDER_EMAIL || 'info@posnic.com',
        };

        const stored = await usersCollection.updateOne(recovery.account(user), {
          $set: { passwordRecovery: challenge.record },
          $unset: { expire_date: '' },
        });
        if (stored.matchedCount !== 1) throw new Error('Account changed');
        await apiInstance.sendTransacEmail(sendSmtpEmail);

        return {
          status: true,
          data: null,
          message:
            'If an account uses this email address, we will send a password reset link. Check your inbox and spam folder.',
        };
      } catch {
        console.error('Recovery email delivery was not confirmed.');

        // Still return success to not reveal if email exists (security best practice)
        // This matches PHP behavior
        return {
          status: true,
          data: null,
          message:
            'If an account uses this email address, we will send a password reset link. Check your inbox and spam folder.',
        };
      }
    } catch (error) {
      console.error('Error in getForgotUserDetails:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  // Dashboard Sales Count
  async getDasboardSalesCountModel() {
    try {
      const collection = await this.getCollection();
      const branchId = this.normalizeId(this.branchId);
      const licenseId = this.normalizeId(this.licenseId);

      const branchDetails = await collection.findOne({
        _id: branchId,
        license: licenseId,
      });

      if (!branchDetails || !branchDetails.created_date) {
        return {
          status: false,
          data: 0,
          message: 'Branch details not found',
        };
      }

      const createdDate = new Date(branchDetails.created_date);
      const currentDate = new Date();
      const diffTime = Math.abs(currentDate - createdDate);
      const diffDays = Math.round(diffTime / (1000 * 60 * 60 * 24));

      return {
        status: true,
        data: diffDays,
        message: 'success',
      };
    } catch (error) {
      console.error('Error in getDasboardSalesCountModel:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  // Restore Backup
  async restoreBackup(ids) {
    try {
      if (!Array.isArray(ids) || ids.length === 0) {
        return {
          status: false,
          data: null,
          message: 'No IDs provided for restoration',
        };
      }

      const collection = await this.getCollection(this.backupCollection);
      const objectIds = ids.map((id) => this.normalizeId(id)).filter(Boolean);

      const condition = {
        $and: [{ _id: { $in: objectIds } }, { license: this.normalizeId(this.licenseId) }],
      };

      const restoreDocs = await collection.find(condition).toArray();

      if (!restoreDocs || restoreDocs.length === 0) {
        return {
          status: false,
          data: null,
          message: 'No documents found for restoration',
        };
      }

      if (restoreDocs.some((doc) => doc.body_discarded === true)) {
        return {
          status: false,
          data: null,
          message: 'No documents found for restoration',
        };
      }

      // Restore each document to its original collection
      let restoredCount = 0;
      const errors = [];

      for (const doc of restoreDocs) {
        const collectionName = doc.document_name;
        if (!collectionName) continue;

        try {
          const targetCollection = await this.getCollection(collectionName);
          const backupData = { ...doc };
          delete backupData.document_name;
          delete backupData.document_backup_date;

          // Check if document with this _id already exists
          const existingDoc = await targetCollection.findOne({ _id: backupData._id });

          if (existingDoc) {
            // Document exists, replace it
            await targetCollection.replaceOne({ _id: backupData._id }, backupData);
          } else {
            // Document doesn't exist, insert it
            // Remove _id to let MongoDB generate a new one to avoid conflicts
            const insertData = { ...backupData };
            delete insertData._id;

            const result = await targetCollection.insertOne(insertData);
          }
          restoredCount++;
        } catch (docError) {
          console.error(
            `❌ Error restoring document ${doc._id} to ${collectionName}:`,
            docError.message
          );
          errors.push({ id: doc._id, collection: collectionName, error: docError.message });
        }
      }

      console.log(
        `📊 Restore summary: ${restoredCount} documents restored, ${errors.length} errors`
      );

      // Delete from backup collection
      await collection.deleteMany(condition);

      return {
        status: true,
        data: null,
        message: 'Document Restored successfully',
      };
    } catch (error) {
      console.error('Error in restoreBackup:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  // Get Setting Table Row (Recycle Bin)
  async getSettingTableRow(id) {
    try {
      const collection = await this.getCollection(this.backupCollection);
      const param = await collection.findOne({
        _id: this.normalizeId(id),
        license: this.normalizeId(this.licenseId),
      });

      if (param && param.body_discarded !== true) {
        // Reuse the sale detail adapter for Captain and legacy item/date shapes,
        // using this authorized backup, never a current sale with the same ID.
        if (param.document_name === 'sales') {
          return require('../repositories/sale.repository').getLegacyDetails(id, {
            snapshot: param,
          });
        }
        return {
          status: true,
          data: BaseModel.simplifyFields(param),
          message: 'success',
        };
      }

      return {
        status: false,
        data: null,
        message: 'error',
      };
    } catch (error) {
      console.error('Error in getSettingTableRow:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  // Auto Suggestion for Recycle Bin
  async autoSuggestionRecycleBinTableField(field, collectionName, query = null) {
    try {
      let branchCondition;
      if (collectionName === 'users') {
        branchCondition = {
          'branch_access.branch_id': this.normalizeId(this.branchId),
          document_name: collectionName,
        };
      } else if (collectionName === 'branches') {
        branchCondition = {
          created_by_id: this.normalizeId(this.user?._id),
          document_name: collectionName,
        };
      } else {
        branchCondition = {
          branch_id: this.normalizeId(this.branchId),
          document_name: collectionName,
        };
      }

      const collection = await this.getCollection(this.backupCollection);
      const filter = {
        $and: [
          query ? { [field]: { $regex: searchPattern(query), $options: 'i' } } : {},
          branchCondition,
          { license: this.normalizeId(this.licenseId) },
        ],
      };

      const cursor = await collection.find(filter).limit(5);
      const data = await cursor.toArray();

      const fieldValues = [];
      for (const item of data) {
        if (item[field] && !fieldValues.includes(item[field])) {
          fieldValues.push(item[field]);
        }
      }

      const suggest = [...new Set(fieldValues)];

      return {
        status: true,
        data: suggest,
        message: 'success',
      };
    } catch (error) {
      console.error('Error in autoSuggestionRecycleBinTableField:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  // Get All Collection Total
  async getAllCollectionTotal() {
    try {
      const collectionNames = [
        'sales',
        'receivings',
        'customers',
        'suppliers',
        'categories',
        'expenses',
        'stocklogs',
        'recycle_bin',
        'items',
      ];

      const returnValue = {};

      for (const docValue of collectionNames) {
        let condition;
        if (docValue === 'items') {
          condition = {
            'branch_access.branch_id': this.normalizeId(this.branchId),
            license: this.normalizeId(this.licenseId),
          };
        } else {
          condition = {
            branch_id: this.normalizeId(this.branchId),
            license: this.normalizeId(this.licenseId),
          };
        }

        const collection = await this.getCollection(docValue);
        const count = await collection.countDocuments(condition);
        returnValue[docValue] = count || 0;
      }

      const data = {
        sales_count: returnValue.sales || 0,
        receivings_count: returnValue.receivings || 0,
        customers_count: returnValue.customers || 0,
        suppliers_count: returnValue.suppliers || 0,
        categories_count: returnValue.categories || 0,
        expenses_count: returnValue.expenses || 0,
        stock_activity_log_count: returnValue.stocklogs || 0,
        recycle_bin_count: returnValue.recycle_bin || 0,
        items_count: returnValue.items || 0,
      };

      return {
        status: true,
        data: data,
        message: 'success',
      };
    } catch (error) {
      console.error('Error in getAllCollectionTotal:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  // Get Select Tax Ajax List
  async getSelectTaxAjaxList(query = null) {
    try {
      const collection = await this.getCollection(this.taxCollection);
      const filter = this.buildFilter();

      if (query && typeof query === 'string' && query.trim()) {
        filter.name = { $regex: query.trim(), $options: 'i' };
      }

      const cursor = await collection.find(filter).sort({ name: 1 }).limit(50);
      const data = await cursor.toArray();

      const tax = data.map((item) => ({
        tax_id: item._id?.toString?.() || item._id,
        tax_name: item.name || '',
        tax_value: item.rate || 0,
      }));

      return {
        status: true,
        data: tax,
        message: 'success',
      };
    } catch (error) {
      console.error('Error in getSelectTaxAjaxList:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  // Update Branch Logo Model (PHP: updateBranchLogo)
  async updateBranchLogoModel(file, branchId) {
    try {
      if (!file) {
        return {
          status: true,
          data: 'store.png',
          message: 'Image uploaded successfully',
        };
      }

      // File is already uploaded by multer middleware.
      // Return a public path under /uploads so the browser can
      // load it from whatever host/port is serving the dashboard.
      // This mirrors the behaviour used for kiosk images and
      // avoids hard-coding localhost:5000 which breaks when the
      // API runs on a different port (e.g. 5555).
      const fileUrl = `/uploads/${file.filename}`;

      return {
        status: true,
        data: fileUrl,
        message: 'Image uploaded successfully',
      };
    } catch (error) {
      console.error('Error in updateBranchLogoModel:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  // Update Kiosk Images Model (PHP: updateKioskImages)
  async updateKioskImagesModel(files, branchId) {
    try {
      if (!files || Object.keys(files).length === 0) {
        return {
          status: false,
          data: null,
          message: 'No files uploaded',
        };
      }

      const uploadedFiles = {};
      const fileKeys = ['kiosk_logo', 'kiosk_banner', 'kiosk_homebanner', 'kiosk_advertisement'];

      for (const key of fileKeys) {
        if (files[key] && files[key][0]) {
          const file = files[key][0];
          // Match PHP behaviour conceptually: return a direct URL the
          // browser can use, but avoid hardcoding host/port. We let the
          // frontend use the current origin and only provide the public
          // /uploads path.
          uploadedFiles[key] = `/uploads/${file.filename}`;
        }
      }

      if (Object.keys(uploadedFiles).length === 0) {
        return {
          status: false,
          data: null,
          message: 'No valid files uploaded',
        };
      }

      // Persist kiosk image URLs into the branch document, mirroring
      // PHP's storedKioskImageModel($uploaded_files) call.
      const storeResult = await this.storedKioskImageModel(uploadedFiles);

      if (!storeResult || storeResult.status !== true) {
        return {
          status: false,
          data: storeResult ? storeResult.data : null,
          message:
            (storeResult && storeResult.message) ||
            'Failed to update kiosk images in branch settings',
        };
      }

      // Frontend expects data.logo / data.banner / data.homebanner /
      // data.advertisement when handling the updateKioskImages
      // response, so remap the internal kiosk_* keys into that
      // shape while still storing kiosk_* in MongoDB.
      const responseData = {
        logo: uploadedFiles.kiosk_logo || null,
        banner: uploadedFiles.kiosk_banner || null,
        homebanner: uploadedFiles.kiosk_homebanner || null,
        advertisement: uploadedFiles.kiosk_advertisement || null,
      };

      return {
        status: true,
        data: responseData,
        message: storeResult.message || 'Kiosk image update successfully',
      };
    } catch (error) {
      console.error('Error in updateKioskImagesModel:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  // Stored Image Model
  async storedImageModel(data) {
    try {
      const collection = await this.getCollection();
      const usersCollection = await this.getCollection('users');

      const logoValue = data.setting_logo_value?.trim() || 'store.png';
      // The merged Branch edit page names its target; absent, the session
      // branch as before. License filter keeps it inside this shop.
      const targetBranchId =
        data.target_branch_id && /^[0-9a-fA-F]{24}$/.test(String(data.target_branch_id))
          ? data.target_branch_id
          : this.branchId;

      await collection.updateOne(
        {
          _id: this.normalizeId(targetBranchId),
          license: this.normalizeId(this.licenseId),
        },
        { $set: { logo: logoValue } }
      );

      await usersCollection.updateMany(
        {
          'branch_access.branch_id': this.normalizeId(targetBranchId),
          license: this.normalizeId(this.licenseId),
        },
        { $set: { 'branch_access.$.branch_image': logoValue } }
      );

      return {
        status: true,
        data: logoValue,
        message: 'success',
      };
    } catch (error) {
      console.error('Error in storedImageModel:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  // Stored Kiosk Image Model
  async storedKioskImageModel(data) {
    try {
      const collection = await this.getCollection();
      const branchData = await collection.findOne({
        _id: this.normalizeId(this.branchId),
        license: this.normalizeId(this.licenseId),
      });

      /*
       * Give this branch a channel if it has none.
       *
       * Written out in full rather than left to a read-time default: sync
       * replaces whole documents, so a field the winning copy does not carry
       * is deleted rather than merged, and absent reads the same as the
       * default through the API - the setting would vanish silently.
       */
      if (!branchData.online_ordering) {
        await collection.updateOne(
          {
            _id: this.normalizeId(this.branchId),
            license: this.normalizeId(this.licenseId),
          },
          {
            $set: {
              online_ordering: {
                ...onlineOrdering.defaultConfig(),
                branch_id: this.normalizeId(this.branchId),
                user_id: this.normalizeId(this.user?._id),
                user_name: this.user?.username || '',
              },
            },
          }
        );
      }

      // Prepare update fields
      const updateFields = {};

      if (data.kiosk_logo && typeof data.kiosk_logo === 'string' && data.kiosk_logo.trim()) {
        updateFields['online_ordering.logo'] = data.kiosk_logo.trim();
      }
      if (data.kiosk_banner && typeof data.kiosk_banner === 'string' && data.kiosk_banner.trim()) {
        updateFields['online_ordering.banner'] = data.kiosk_banner.trim();
      }
      if (
        data.kiosk_homebanner &&
        typeof data.kiosk_homebanner === 'string' &&
        data.kiosk_homebanner.trim()
      ) {
        updateFields['online_ordering.homebanner'] = data.kiosk_homebanner.trim();
      }
      if (
        data.kiosk_advertisement &&
        typeof data.kiosk_advertisement === 'string' &&
        data.kiosk_advertisement.trim()
      ) {
        updateFields['online_ordering.advertisement'] = data.kiosk_advertisement.trim();
      }

      if (Object.keys(updateFields).length > 0) {
        await collection.updateOne(
          {
            _id: this.normalizeId(this.branchId),
            license: this.normalizeId(this.licenseId),
          },
          { $set: updateFields }
        );
      }

      return {
        status: true,
        data: updateFields,
        message: 'Kiosk image update successfully',
      };
    } catch (error) {
      console.error('Error in storedKioskImageModel:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  // Email Setting Model
  async emailSettingModel(data) {
    try {
      const collection = await this.getCollection();
      const emailFields = [];
      const emailData = data.email_value || [];

      for (const emailDocument of emailData) {
        emailFields.push({ email: emailDocument });
      }

      const emailArrayData = {
        branch_id: this.normalizeId(this.branchId),
        email_address: emailFields,
        report_type: data.report_type || '',
        send_mail: data.send_mail || false,
      };

      // Remove existing email fields for this branch
      await collection.updateOne(
        {
          _id: this.normalizeId(this.branchId),
          license: this.normalizeId(this.licenseId),
        },
        {
          $pull: {
            email_fields: { branch_id: this.normalizeId(this.branchId) },
          },
        }
      );

      // Add new email fields
      await collection.updateOne(
        {
          _id: this.normalizeId(this.branchId),
          license: this.normalizeId(this.licenseId),
        },
        { $push: { email_fields: emailArrayData } }
      );

      return {
        status: true,
        data: null,
        message: 'Report email setting updated',
      };
    } catch (error) {
      console.error('Error in emailSettingModel:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  // Kiosk Account Settings Model
  async kioskAccountSettingsModel(data) {
    try {
      const collection = await this.getCollection();
      const branchData = await collection.findOne({
        _id: this.normalizeId(this.branchId),
        license: this.normalizeId(this.licenseId),
      });

      /*
       * Give this branch a channel if it has none.
       *
       * Written out in full rather than left to a read-time default: sync
       * replaces whole documents, so a field the winning copy does not carry
       * is deleted rather than merged, and absent reads the same as the
       * default through the API - the setting would vanish silently.
       */
      if (!branchData.online_ordering) {
        await collection.updateOne(
          {
            _id: this.normalizeId(this.branchId),
            license: this.normalizeId(this.licenseId),
          },
          {
            $set: {
              online_ordering: {
                ...onlineOrdering.defaultConfig(),
                branch_id: this.normalizeId(this.branchId),
                user_id: this.normalizeId(this.user?._id),
                user_name: this.user?.username || '',
              },
            },
          }
        );
      }

      /*
       * Check for a duplicate store id, excluding this branch's own.
       *
       * The exclusion is not a nicety. The form posts the store id on every
       * save, so without it a branch collided with itself: change anything
       * else on this tab, press save, and the answer was "A kiosk with this
       * Store ID already exists" - about the id the branch already had. That
       * made the tab a one-shot, which mattered little when the store id was
       * the only field on it and matters a great deal now that the mode, the
       * pause and the opening hours are saved through the same door.
       */
      if (data.store_id && !onlineOrdering.storeIdIsAvailable(data.store_id)) {
        /* A word this resource already uses for one of its own paths. The
           clash is invisible until the one shop that chose it cannot be
           reached, so it is refused at the point of choosing. */
        return {
          status: false,
          data: null,
          message: 'That store address is reserved. Please choose another.',
        };
      }

      if (data.store_id) {
        const exists = await collection.findOne({
          _id: { $ne: this.normalizeId(this.branchId) },
          'online_ordering.store_id': data.store_id,
        });

        if (exists) {
          return {
            status: false,
            data: null,
            message: 'Another branch is already using this store address',
          };
        }
      }

      // Prepare update
      const updateData = {};

      if (data.store_id !== undefined) {
        updateData['online_ordering.store_id'] = data.store_id;
      }

      /*
       * Mode, pause, hours and fulfilment, normalised in one place.
       *
       * Only keys the caller actually sent come back, so a screen that saves
       * the store id alone cannot blank the schedule - the same rule the branch
       * credential fields follow, and for the same reason.
       *
       * The normalising itself lives in the util beside the code that READS
       * these values, so a value can never be stored in a shape the reader does
       * not expect. Clock strings become minutes past midnight; a mode becomes
       * one of two known words rather than whatever arrived; an unparseable
       * pause is refused here rather than shutting the shop silently later.
       */
      let normalized;
      try {
        normalized = onlineOrdering.normalizeSettings(data);
      } catch (err) {
        return { status: false, data: null, message: err.message };
      }
      for (const [key, value] of Object.entries(normalized)) {
        updateData[`online_ordering.${key}`] = value;
      }

      if (Object.keys(updateData).length === 0) {
        return {
          status: false,
          data: null,
          message: 'No valid fields provided for update',
        };
      }
      // Perform the update
      await collection.updateOne(
        {
          _id: this.normalizeId(this.branchId),
          license: this.normalizeId(this.licenseId),
        },
        { $set: updateData }
      );

      return {
        status: true,
        data: null,
        message: 'Kiosk settings updated successfully',
      };
    } catch (error) {
      console.error('Error in kioskAccountSettingsModel:', error);
      return {
        status: false,
        data: null,
        message: 'Error updating kiosk settings: ' + error.message,
      };
    }
  }

  // Kiosk Printer Settings Model
  async kioskPrinterSettingsModel(data) {
    try {
      const collection = await this.getCollection();
      const branchData = await collection.findOne({
        _id: this.normalizeId(this.branchId),
        license: this.normalizeId(this.licenseId),
      });

      /*
       * Give this branch a channel if it has none.
       *
       * Written out in full rather than left to a read-time default: sync
       * replaces whole documents, so a field the winning copy does not carry
       * is deleted rather than merged, and absent reads the same as the
       * default through the API - the setting would vanish silently.
       */
      if (!branchData.online_ordering) {
        await collection.updateOne(
          {
            _id: this.normalizeId(this.branchId),
            license: this.normalizeId(this.licenseId),
          },
          {
            $set: {
              online_ordering: {
                ...onlineOrdering.defaultConfig(),
                branch_id: this.normalizeId(this.branchId),
                user_id: this.normalizeId(this.user?._id),
                user_name: this.user?.username || '',
              },
            },
          }
        );
      }

      // Prepare fields to update
      const updateData = {};

      // Process printer_names array
      let printers = [];
      if (data.printer_names) {
        if (Array.isArray(data.printer_names)) {
          printers = data.printer_names;
        } else {
          printers = [data.printer_names];
        }

        // Normalize: trim, remove empty, unique
        printers = [
          ...new Set(
            printers.map((v) => (typeof v === 'string' ? v.trim() : '')).filter((v) => v !== '')
          ),
        ];
      }

      updateData['online_ordering.printer_names'] = printers;

      // Backward compatibility
      if (printers.length > 0) {
        updateData['online_ordering.printer_name'] = printers[0];
      } else {
        updateData['online_ordering.printer_name'] = null;
      }

      // Perform update using array filter
      await collection.updateOne(
        {
          _id: this.normalizeId(this.branchId),
          license: this.normalizeId(this.licenseId),
        },
        { $set: updateData }
      );

      return {
        status: true,
        data: null,
        message: 'Kiosk settings updated successfully',
      };
    } catch (error) {
      console.error('Error in kioskPrinterSettingsModel:', error);
      return {
        status: false,
        data: null,
        message: 'Error updating kiosk settings: ' + error.message,
      };
    }
  }

  // Kiosk Payment Model
  async kioskPaymentModel(data) {
    try {
      const collection = await this.getCollection();
      const branchData = await collection.findOne({
        _id: this.normalizeId(this.branchId),
        license: this.normalizeId(this.licenseId),
      });

      /*
       * Give this branch a channel if it has none.
       *
       * Written out in full rather than left to a read-time default: sync
       * replaces whole documents, so a field the winning copy does not carry
       * is deleted rather than merged, and absent reads the same as the
       * default through the API - the setting would vanish silently.
       */
      if (!branchData.online_ordering) {
        await collection.updateOne(
          {
            _id: this.normalizeId(this.branchId),
            license: this.normalizeId(this.licenseId),
          },
          {
            $set: {
              online_ordering: {
                ...onlineOrdering.defaultConfig(),
                branch_id: this.normalizeId(this.branchId),
                user_id: this.normalizeId(this.user?._id),
                user_name: this.user?.username || '',
              },
            },
          }
        );
      }

      // Prepare update fields (only allowed payment methods)
      const allowedFields = ['payment_cod', 'payment_razorpay', 'payment_number'];
      const updateData = {};

      for (const field of allowedFields) {
        if (data[field] !== undefined) {
          updateData[`online_ordering.${field}`] = Boolean(data[field]);
        }
      }

      /*
       * The UPI payee: an address and the name a customer's app will show
       * them. Text, not a switch, so it cannot go through the loop above -
       * Boolean('anything') is true and would have written "true" into the
       * field a customer pays into.
       *
       * A UPI address is name@handle. Anything else is refused rather than
       * stored, because a wrong one sends a customer's money to a stranger
       * or nowhere, and neither shows up until somebody complains.
       */
      if (data.payment_upi_id !== undefined) {
        const upi = String(data.payment_upi_id || '')
          .trim()
          .slice(0, 80);
        if (upi && !/^[A-Za-z0-9._-]{2,64}@[A-Za-z][A-Za-z0-9.-]{1,30}$/.test(upi)) {
          return {
            status: false,
            data: null,
            message: 'That does not look like a UPI id. It should read like name@bank.',
          };
        }
        updateData['online_ordering.payment_upi_id'] = upi;
      }
      if (data.payment_upi_name !== undefined) {
        updateData['online_ordering.payment_upi_name'] = String(data.payment_upi_name || '')
          .trim()
          .slice(0, 60);
      }

      if (Object.keys(updateData).length === 0) {
        return {
          status: false,
          data: null,
          message: 'No valid payment settings provided',
        };
      }

      // Perform update
      await collection.updateOne(
        {
          _id: this.normalizeId(this.branchId),
          license: this.normalizeId(this.licenseId),
        },
        { $set: updateData }
      );

      return {
        status: true,
        data: null,
        message: 'Payment settings updated successfully',
      };
    } catch (error) {
      console.error('Error in kioskPaymentModel:', error);
      return {
        status: false,
        data: null,
        message: 'Error updating payment settings: ' + error.message,
      };
    }
  }

  // Kiosk Update Info Model
  async kioskUpdateInfoModel(kioskKey) {
    try {
      const collection = await this.getCollection('kiosk_updates');
      const filter = { update_key: kioskKey };
      const doc = await collection.findOne(filter);

      if (!doc) {
        return {
          status: false,
          data: kioskKey,
          message: kioskKey || 'No update information found',
        };
      }

      const downloadUrl = doc.download_url || null;
      const version = doc.version || null;

      if (!downloadUrl) {
        return {
          status: false,
          data: null,
          message: 'download_url missing in document',
        };
      }

      return {
        status: true,
        data: {
          download_url: downloadUrl,
          version: version,
        },
        message: 'Update info',
      };
    } catch (error) {
      console.error('Error in kioskUpdateInfoModel:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  // Edit Theme Settings
  async editThemeSettings(data) {
    try {
      const collection = await this.getCollection();
      const themeSettings = {
        preset: data.preset?.trim() || 'default',
        primaryColor: data.primaryColor?.trim() || '#5a8dee',
        bodyBg: data.bodyBg?.trim() || '#f2f3f7',
        cardBg: data.cardBg?.trim() || '#ffffff',
        sidebarBg: data.sidebarBg?.trim() || '#ffffff',
        topbarBg: data.topbarBg?.trim() || '#ffffff',
        textPrimary: data.textPrimary?.trim() || '#141d46',
        textSecondary: data.textSecondary?.trim() || '#8A98AC',
        fontFamily: data.fontFamily?.trim() || "'Mukta Vaani', sans-serif",
        fontSize: data.fontSize?.trim() || '16',
        fontWeight: data.fontWeight?.trim() || '300',
        borderColor: data.borderColor?.trim() || '#e6e6e6',
        menuBg: data.menuBg?.trim() || '#ffffff',
        menuText: data.menuText?.trim() || '#8A98AC',
        menuActiveBg: data.menuActiveBg?.trim() || '#5a8dee',
        menuActiveText: data.menuActiveText?.trim() || '#ffffff',
      };

      const updateResult = await collection.updateOne(
        {
          _id: this.normalizeId(this.branchId),
          license: this.normalizeId(this.licenseId),
        },
        { $set: { theme_settings: themeSettings } }
      );

      return {
        status: true,
        data: themeSettings,
        message: 'Theme settings updated successfully',
      };
    } catch (error) {
      console.error('Error in editThemeSettings:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  // Branch Image Delete Model
  async branchImageDeleteModel(imageUrl) {
    try {
      // Delete from S3 or local storage would happen here
      // For now, just reset to default
      const defaultImage = 'store.png';
      const result = await this.storedImageModel({
        setting_logo_value: defaultImage,
      });

      return result;
    } catch (error) {
      console.error('Error in branchImageDeleteModel:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  /**
   * Update branch_name across all collections
   * Matches PHP implementation lines 113-121
   * @param {Object} branchDetails - { id: string, branch_name: string }
   */
  async updateBranchNameInCollections(branchDetails) {
    try {
      const branchId = this.normalizeId(branchDetails.id);
      const newBranchName = branchDetails.branch_name;

      // Collections to update with branch_id filter
      const collectionsWithBranchId = [
        'sales',
        'receivings',
        'customers',
        'expenses',
        'suppliers',
        'recycle_bin',
        'categories',
      ];

      // Update each collection
      for (const collectionName of collectionsWithBranchId) {
        try {
          const collection = await this.getCollection(collectionName);
          await collection.updateMany(
            { branch_id: branchId },
            { $set: { branch_name: newBranchName } }
          );
        } catch (err) {
          console.warn(`Failed to update branch_name in ${collectionName}:`, err.message);
        }
      }

      // Items collection uses branch_access array
      try {
        const itemsCollection = await this.getCollection('items');
        await itemsCollection.updateMany(
          { 'branch_access.branch_id': branchId },
          { $set: { 'branch_access.$.branch_name': newBranchName } }
        );
      } catch (err) {
        console.warn('Failed to update branch_name in items:', err.message);
      }

      // Users collection uses branch_access array
      try {
        const usersCollection = await this.getCollection('users');
        await usersCollection.updateMany(
          { 'branch_access.branch_id': branchId },
          { $set: { 'branch_access.$.branch_name': newBranchName } }
        );
      } catch (err) {
        console.warn('Failed to update branch_name in users:', err.message);
      }

      return true;
    } catch (error) {
      console.error('Error in updateBranchNameInCollections:', error);
      throw error;
    }
  }
}

module.exports = SettingModel;
