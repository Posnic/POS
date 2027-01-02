const { localRegister, isReplica } = require('../utils/register-authority');
const { policy, snapshot, toMinor, fromMinor } = require('../utils/currency');
const {
  tally,
  tender,
  movements,
  reconciliation,
  rangeSummary,
} = require('../helpers/register-tally');
const registerLinkId = require('../utils/register-link');
const accountAuthority = require('../utils/account-authority');
const RegisterModel = require('../models/register.model');
const BaseModel = require('../models/base.model');
const baseRepository = require('../repositories/base.repository');
const { ObjectId } = require('mongodb');
const { formatDate } = require('../utils/helpers');
const {
  ERROR_MESSAGES,
  SUCCESS_MESSAGES,
  REGISTER_STATUS,
} = require('../constants/registers.constants');

const PARKED_TIMEOUT_MS = 120000;

// Check inside the write so a claim acquired after reading the shift still wins.
const noPendingPayments = {
  'invoice_payment_locks.0': { $exists: false },
  'refund_locks.0': { $exists: false },
  'captain_payment_locks.0': { $exists: false },
  'checkout_locks.0': { $exists: false },
  'parked_checkout_locks.0': { $exists: false },
  'payment_correction_locks.0': { $exists: false },
};

class RegisterRepository {
  constructor(model) {
    this.model = model || new RegisterModel();
  }

  // A drawer lock can outlive an assignment. Use the current tenant record
  // for both opening and checkout, including manager demotions.
  async cashierAssigned(userId, license, registerId) {
    if (!ObjectId.isValid(userId)) return false;
    const users = await this.model.getCollection('users');
    const actor = await users.findOne(
      {
        _id: new ObjectId(String(userId)),
        license,
        activate: { $ne: false },
        disabled: { $ne: true },
        isActive: { $ne: false },
        is_active: { $ne: false },
      },
      { projection: { registers: 1, usertype: 1, role: 1 } }
    );
    if (!actor) return false;
    if (accountAuthority.storeManagerType(String(actor.usertype || actor.role || '').toLowerCase()))
      return true;
    const links = actor.registers;
    return (
      links == null ||
      (Array.isArray(links) &&
        (!links.length || links.some((link) => registerLinkId(link) === String(registerId))))
    );
  }

  async canStartPayment(registerId, branchId, licenseId, userId, deviceId) {
    const owner = await this.validateSessionOwner(registerId, userId, deviceId, {
      acquire: false,
      branchId,
      licenseId,
    });
    if (!owner.status) return false;
    const branches = await this.model.getCollection('branches');
    const branch = await branches.findOne(
      { _id: branchId, license: licenseId },
      { projection: { register: 1, cash_register_enable: 1 } }
    );
    if (!branch || branch.cash_register_enable === false) return false;
    // Legacy outlets may predate register lists. A configured list is authoritative.
    return (
      branch.register == null ||
      (Array.isArray(branch.register) &&
        branch.register.some(
          (row) =>
            String(row?.register_id || row?.id || row?._id) === String(owner.data.register_id)
        ))
    );
  }

  async validateSessionOwner(
    registerId,
    userId,
    deviceId,
    { acquire = true, branchId, licenseId } = {}
  ) {
    if (!registerId || !ObjectId.isValid(registerId)) {
      return { status: false, message: ERROR_MESSAGES.INVALID_REGISTER_ID };
    }
    const collection = await this.model.getCollection('cashregister');
    const branch = branchId || this.model.branchId || BaseModel.currentBranch;
    const license = licenseId || this.model.licenseId || BaseModel.license;
    if (!branch || !license || !userId)
      return { status: false, message: ERROR_MESSAGES.UNAUTHORIZED };
    const scope = {
      branch_id: new ObjectId(String(branch)),
      license: new ObjectId(String(license)),
    };
    const document = await collection.findOne({
      ...scope,
      _id: new ObjectId(registerId),
      ...localRegister,
      register_status: REGISTER_STATUS.OPENED,
    });
    if (!document) return { status: false, message: ERROR_MESSAGES.REGISTER_NOT_OPENED };

    if (
      process.env.POSNIC_MANAGED_PROFILE &&
      !(await require('../utils/managed-profile').register(
        this.model,
        branch,
        document.register_id,
        userId,
        license
      ))
    ) {
      return { status: false, message: ERROR_MESSAGES.UNAUTHORIZED };
    }
    const ownerId = document.current_user_id ? String(document.current_user_id) : '';
    const requesterId = userId ? String(userId) : '';
    // Name the holder: "locked" without saying by whom is a dead end, and a
    // manager CAN resolve it (close from the Cash Register page - the close
    // path allows manager/admin/super_admin to close anyone's session).
    const holder = document.current_user ? ` (opened by ${document.current_user})` : '';
    if (ownerId && ownerId !== requesterId) {
      return { status: false, message: ERROR_MESSAGES.REGISTER_SESSION_LOCKED + holder };
    }
    if (document.lock_device_id && document.lock_device_id !== String(deviceId || 'unknown')) {
      return {
        status: false,
        message:
          'This register needs to be resumed on this device. Open Cash Register and choose Resume.',
      };
    }

    if (!(await this.cashierAssigned(userId, scope.license, document.register_id)))
      return { status: false, message: ERROR_MESSAGES.UNAUTHORIZED };

    if (!document.lock_device_id && acquire) {
      const acquired = await collection.updateOne(
        {
          ...scope,
          _id: document._id,
          current_user_id: document.current_user_id ?? null,
          ...localRegister,
          register_status: REGISTER_STATUS.OPENED,
          lock_device_id: document.lock_device_id ?? null,
        },
        {
          $currentDate: { updated_date: true },
          $set: {
            current_user_id: typeof userId === 'string' ? new ObjectId(userId) : userId,
            lock_device_id: String(deviceId || 'unknown'),
            lock_acquired_at: new Date(),
          },
        }
      );
      if (!acquired.matchedCount)
        return { status: false, message: ERROR_MESSAGES.REGISTER_SESSION_LOCKED };
    }
    return { status: true, data: document };
  }

  async getDataChanges(moduleName, from) {
    try {
      const collectionName = this.model.collectionName || 'cashregister';
      const fields = BaseModel.getSelectFields(this.model.fields || {}, true);

      return await baseRepository.getAllDataChanges(collectionName, moduleName, from, fields);
    } catch (error) {
      console.error('Error in RegisterRepository.getDataChanges:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async getcashFieldData() {
    try {
      // Mirror PHP RegisterModel::getcashFieldData
      // Uses denomination collection filtered by current branch and license
      const denomModel = new BaseModel('denomination');
      const collection = await denomModel.getCollection('denomination');

      const andFilters = [];

      if (BaseModel.currentBranch) {
        andFilters.push({ branch_id: String(BaseModel.currentBranch) });
      }

      if (BaseModel.license) {
        andFilters.push({ license: BaseModel.license });
      }

      const filters = andFilters.length ? { $and: andFilters } : {};

      const pipeline = [];

      // Keep $unwind stage for parity with legacy aggregate pipeline
      pipeline.push({ $unwind: '$cash_fields' });
      if (Object.keys(filters).length > 0) {
        pipeline.push({ $match: filters });
      }

      const denomList = await collection.aggregate(pipeline).toArray();

      const denomData = [];

      denomList.forEach((document) => {
        const rawId = document._id;
        const cashFieldValue =
          document.cash_field ?? (document.cash_fields && document.cash_fields.field_value);

        if (cashFieldValue === undefined || cashFieldValue === null) {
          return;
        }

        const cashfiled_id =
          typeof rawId === 'string' ? rawId : rawId?.toString?.() || String(rawId);

        denomData.push({
          cashfield: cashFieldValue,
          cashfiled_id,
        });
      });

      return {
        status: true,
        data: denomData,
        message: 'denomination data get successfully',
      };
    } catch (error) {
      console.error('Error in RegisterRepository.getcashFieldData:', error);
      return {
        status: false,
        data: '',
        message: error.message,
      };
    }
  }

  reportScope() {
    const scope = {
      branch_id: new ObjectId(String(this.model.branchId || BaseModel.currentBranch)),
      license: new ObjectId(String(this.model.licenseId || BaseModel.license)),
    };
    if (this.model.ownSessionsOnly) {
      const actor = String(this.model.user?._id);
      scope.current_user_id = { $in: [new ObjectId(actor), actor] };
    }
    return scope;
  }

  async registerReportPage(data = {}, options = {}) {
    try {
      const baseModel = new BaseModel('registers');

      const timeZone = this.model.timeZone || BaseModel.currentTimeZone || 'Asia/Kolkata';
      const fromDate = baseModel.startingDate(data.starting_date, timeZone);
      const toDate = baseModel.endingDate(data.ending_date, timeZone);

      const filters = [];

      // Add register ID filter if provided (using register_id field)
      if (data.register_id && ObjectId.isValid(data.register_id)) {
        filters.push({ register_id: new ObjectId(data.register_id) });
      }

      // The close is the financial event. Do not export an overnight shift twice.
      const dateFilter = {
        $or: [
          {
            register_closedate: { $in: [null, ''] },
            register_opendate: {
              $gte: new Date(fromDate),
              $lte: new Date(toDate),
            },
          },
          {
            register_closedate: {
              $gte: new Date(fromDate),
              $lte: new Date(toDate),
            },
          },
        ],
      };
      filters.push(dateFilter);

      filters.push(this.reportScope());
      const limit = parseInt(options.limit, 10) > 0 ? parseInt(options.limit, 10) : 5;
      const page = parseInt(options.page, 10) > 0 ? parseInt(options.page, 10) : 1;
      const skip = Math.max(0, (page - 1) * limit);

      const collection = await baseModel.getCollection('cashregister');

      // Get total count with filters
      const totalCount = await collection.countDocuments({
        $and: filters,
      });

      // Get register data
      const registers = await collection
        .find({ $and: filters })
        .sort({ register_opendate: -1 })
        .skip(skip)
        .limit(limit)
        .toArray();

      const list = registers.map((register) => {
        const summary = reconciliation(register);
        const cash = summary.rows.find((row) => row.method === 'cash');
        const openDate = formatDate(register.register_opendate, { timeZone });
        const closeDate = formatDate(register.register_closedate, { timeZone });

        return {
          open_date: openDate,
          close_date: closeDate,
          id: register._id?.toString() || '',
          register_name: register.register_name || '',
          register_opendate: register.register_opendate
            ? {
                $date: {
                  $numberLong: register.register_opendate.getTime().toString(),
                },
              }
            : null,
          register_closedate: register.register_closedate
            ? {
                $date: {
                  $numberLong: register.register_closedate.getTime().toString(),
                },
              }
            : null,
          opening_float: register.opening_float || 0,
          register_status: register.register_status || '',
          cashin_amount: summary.cashIn,
          cashout_amount: summary.cashOut,
          register_amount: cash.expected,
          counted_cash: cash.counted,
          difference: cash.difference,
          currencyCode: snapshot(register).currencyCode,
          digits: summary.digits,
          tenders: summary.rows,
          countedAmount: register.countedAmount || [],
        };
      });

      // A history page can span a change of currency or contain pre-upgrade
      // shifts with no stored currency. Keep each row, never sum unlike units.
      const mixed =
        (list.length > 1 && !list[0].currencyCode) ||
        list.some(
          (row) => row.currencyCode !== list[0].currencyCode || row.digits !== list[0].digits
        );
      const paymentData = mixed ? [] : rangeSummary(registers).sale_details;
      if (
        !mixed &&
        list.length &&
        !registers.some(
          (register) => register.register_sales?.length || register.invoice_collections?.length
        )
      ) {
        paymentData.splice(0, paymentData.length, {
          payment_mode: 'Cash',
          sale_total: 0,
          return_total: 0,
          count: 0,
        });
      }
      return {
        status: true,
        total: totalCount,
        current_page: page,
        total_pages: limit ? Math.ceil(totalCount / limit) : 0,
        per_page: limit,
        list,
        data: paymentData,
      };
    } catch (error) {
      console.error('Error in registerReportPage:', error);
      return {
        status: false,
        list: [],
        message: error.message || ERROR_MESSAGES.FAILED_FETCH_REGISTER_REPORT,
      };
    }
  }

  async registeropendateFilterPage(data) {
    try {
      const collection = await this.model.getCollection('cashregister');

      if (!data.registerid || !ObjectId.isValid(data.registerid)) {
        return {
          status: false,
          data: '',
          message: ERROR_MESSAGES.INVALID_REGISTER_ID,
        };
      }

      // Build match filter with register_id, branch and license context
      const matchFilter = {
        register_id: new ObjectId(data.registerid),
      };

      // Branch context
      let branchIdToMatch = this.model.branchId || BaseModel.currentBranch;
      if (typeof branchIdToMatch === 'string' && ObjectId.isValid(branchIdToMatch)) {
        branchIdToMatch = new ObjectId(branchIdToMatch);
      }
      if (branchIdToMatch) {
        matchFilter.branch_id = branchIdToMatch;
      }

      // License context
      let licenseToMatch = this.model.licenseId || BaseModel.license;
      if (typeof licenseToMatch === 'string' && ObjectId.isValid(licenseToMatch)) {
        licenseToMatch = new ObjectId(licenseToMatch);
      }
      if (licenseToMatch) {
        matchFilter.license = licenseToMatch;
      }

      const pipeline = [
        { $match: matchFilter },
        {
          $group: {
            _id: null,
            startingDate: { $min: '$register_opendate' },
            endingDate: { $max: '$register_closedate' },
            register_name: { $first: '$register_name' },
            branch_name: { $first: '$branch_name' },
          },
        },
      ];

      const results = await collection.aggregate(pipeline).toArray();

      if (!results.length) {
        return {
          status: false,
          data: '',
          message: ERROR_MESSAGES.REGISTER_NOT_FOUND,
        };
      }

      const agg = results[0];
      const startingDate = agg.startingDate || null;
      const endingDate = agg.endingDate || null;

      const responseData = {
        starting_date: startingDate
          ? formatDate(startingDate, { timeZone: this.model.timeZone })
          : null,
        ending_date: endingDate ? formatDate(endingDate, { timeZone: this.model.timeZone }) : null,
        register_name: agg.register_name || data.registername || '',
        branch_name: agg.branch_name || '',
      };

      return {
        status: true,
        data: responseData,
        message: SUCCESS_MESSAGES.CHANGES_RETRIEVED,
      };
    } catch (error) {
      console.error('Error in registeropendateFilterPage:', error);
      return {
        status: false,
        data: '',
        message: error.message,
      };
    }
  }

  async userFindStatus(data) {
    try {
      const userCollection = await this.model.getCollection('users');

      const userObjectId = BaseModel.loggedUser;
      const registerId = new ObjectId(data.registerid);

      const filters = {
        $and: [
          { 'registers.register_id': registerId },
          {
            _id: userObjectId,
            license: BaseModel.license,
          },
        ],
      };

      const cursor = userCollection.aggregate([
        { $unwind: '$registers' },
        { $match: filters },
        {
          $group: {
            _id: {
              register_id: '$registers.register_id',
              register_name: '$registers.register_name',
              register_status: '$registers.register_status',
              current_registerId: '$registers.current_registerId',
            },
          },
        },
      ]);

      const user_data = [];
      let currentRegisterId = null;
      let index = 0;

      for await (const document of cursor) {
        user_data[index] = {
          register_id: String(document._id.register_id),
          register_name: document._id.register_name,
          register_status: document._id.register_status,
          current_registerId: document._id.current_registerId,
        };
        currentRegisterId = document._id.current_registerId;
        index += 1;
      }

      const userData = {
        register_data: user_data,
      };

      if (currentRegisterId) {
        await userCollection.updateOne(
          {
            _id: userObjectId,
            'registers.register_id': registerId,
            license: BaseModel.license,
          },
          {
            $set: {
              updated_registerId: currentRegisterId,
            },
          }
        );
      }

      return {
        status: true,
        data: userData,
        message: '',
      };
    } catch (error) {
      console.error('Error in userFindStatus:', error);
      return {
        status: false,
        data: '',
        message: error.message,
      };
    }
  }

  async registeraddInsert(data) {
    try {
      const collection = await this.model.getCollection('cashregister');

      // Only typed identifiers may reach membership, lock and session filters.
      const identifier = (value) => {
        const hex = value instanceof ObjectId ? value.toHexString() : value;
        return typeof hex === 'string' && /^[0-9a-f]{24}$/i.test(hex)
          ? new ObjectId(String(hex))
          : null;
      };
      const branchIdToSave = identifier(this.model.branchId || BaseModel.currentBranch);
      const licenseToSave = identifier(this.model.licenseId || BaseModel.license);
      const currentUserIdToSave = identifier(this.model.user?._id || BaseModel.loggedUser);
      const registerId = identifier(data.register_Id);
      if (!branchIdToSave || !licenseToSave || !currentUserIdToSave || !registerId)
        return { status: false, statusCode: 403, message: ERROR_MESSAGES.UNAUTHORIZED };
      if (
        process.env.POSNIC_MANAGED_PROFILE &&
        !(await require('../utils/managed-profile').register(
          this.model,
          branchIdToSave,
          registerId,
          currentUserIdToSave,
          licenseToSave
        ))
      ) {
        return { status: false, statusCode: 403, message: ERROR_MESSAGES.UNAUTHORIZED };
      }
      const deviceId = String(data.lock_device_id || 'unknown');

      if (!(await this.cashierAssigned(currentUserIdToSave, licenseToSave, registerId)))
        return { status: false, statusCode: 403, message: ERROR_MESSAGES.UNAUTHORIZED };

      let indexConflict = false;
      if (typeof collection.createIndex === 'function') {
        try {
          await collection.createIndex(
            { register_id: 1, branch_id: 1, license: 1 },
            {
              unique: true,
              partialFilterExpression: { register_status: REGISTER_STATUS.OPENED },
              name: 'one_open_session_per_register',
            }
          );
        } catch (indexError) {
          if (indexError?.code !== 11000) throw indexError;
          indexConflict = true;
        }
      }

      // Without the unique constraint, never insert or choose between duplicates.
      // Unaffected single shifts can still resume while a manager reconciles.
      if (indexConflict) {
        const count = await collection.countDocuments({
          register_id: registerId,
          branch_id: branchIdToSave,
          license: licenseToSave,
          register_status: REGISTER_STATUS.OPENED,
        });
        if (count !== 1)
          return {
            status: false,
            statusCode: 409,
            message: ERROR_MESSAGES.REGISTER_SESSION_LOCKED,
          };
      }

      // Check if register is already opened
      const document = await collection.findOne({
        register_id: registerId,
        branch_id: branchIdToSave,
        license: licenseToSave,
        register_status: REGISTER_STATUS.OPENED,
      });

      if (
        (indexConflict && !document) ||
        (data.resume_session_id !== undefined &&
          (!document || data.resume_session_id !== String(document._id)))
      )
        return { status: false, statusCode: 409, message: ERROR_MESSAGES.REGISTER_NOT_OPENED };

      if (isReplica(document))
        return { status: false, statusCode: 409, message: ERROR_MESSAGES.REGISTER_SESSION_LOCKED };
      // Freeze the outlet scale when opening. Resuming or closing a till
      // must not reinterpret the journal using a later currency setting.
      const branches = await this.model.getCollection('branches');
      const branch = await branches.findOne(
        { _id: branchIdToSave, license: licenseToSave },
        {
          projection: {
            cash_register_enable: 1,
            register: 1,
            currency: 1,
            currencyCode: 1,
            currency_code: 1,
            currencyDigits: 1,
            currency_digits: 1,
            currency_text: 1,
            currency_type: 1,
          },
        }
      );
      if (!branch || branch.cash_register_enable === false)
        return { status: false, statusCode: 403, message: ERROR_MESSAGES.UNAUTHORIZED };
      // Older Community fixtures may predate the list. An explicit list is authoritative.
      const configured = Array.isArray(branch.register)
        ? branch.register.find(
            (row) => String(row.register_id || row.id || row._id) === String(registerId)
          )
        : null;
      if (Array.isArray(branch.register) && !configured)
        return { status: false, statusCode: 403, message: ERROR_MESSAGES.UNAUTHORIZED };

      if (document) {
        const ownerId = document.current_user_id ? String(document.current_user_id) : '';
        const requesterId = currentUserIdToSave ? String(currentUserIdToSave) : '';
        // A DIFFERENT user is locked out. The SAME user can resume: web
        // device ids derive from ip+user-agent, which changes across browsers
        // and networks, so matching on device here locked people out of their
        // own session (single-user shop, one register, refused as "another
        // device"). Resume transfers the lock to the requesting device; the
        // previous device's next till action fails validateSessionOwner and
        // asks for a reopen - last resume wins, exactly what moving tills means.
        const holder = document.current_user ? ` (opened by ${document.current_user})` : '';
        if (ownerId && ownerId !== requesterId) {
          return {
            status: false,
            statusCode: 409,
            data: { register_id: String(document._id), current_user: document.current_user || '' },
            message: ERROR_MESSAGES.REGISTER_SESSION_LOCKED + holder,
          };
        }

        const moved = !!document.lock_device_id && document.lock_device_id !== deviceId;
        const acquiredAt = new Date();
        const resumed = await collection.updateOne(
          {
            _id: document._id,
            register_id: registerId,
            branch_id: branchIdToSave,
            license: licenseToSave,
            ...localRegister,
            register_status: REGISTER_STATUS.OPENED,
            current_user_id: document.current_user_id ?? null,
            lock_device_id: document.lock_device_id ?? null,
            ...(moved ? noPendingPayments : {}),
          },
          {
            ...(moved ||
            !document.lock_device_id ||
            !document.current_user_id ||
            !document.lock_acquired_at
              ? { $currentDate: { updated_date: true } }
              : {}),
            $set: {
              current_user_id: currentUserIdToSave,
              lock_device_id: deviceId,
              lock_acquired_at: moved ? acquiredAt : document.lock_acquired_at || acquiredAt,
            },
            ...(moved
              ? {
                  $push: {
                    device_transfers: {
                      actor: currentUserIdToSave,
                      from: document.lock_device_id,
                      to: deviceId,
                      at: acquiredAt,
                    },
                  },
                }
              : {}),
          }
        );

        if (!resumed.matchedCount)
          return {
            status: false,
            statusCode: 409,
            message: ERROR_MESSAGES.REGISTER_SESSION_LOCKED,
          };

        return {
          status: true,
          data: String(document._id),
          resumed: true,
          transferred: moved,
          message: SUCCESS_MESSAGES.REGISTER_OPENED,
        };
      }

      if (data.may_open === false)
        return { status: false, statusCode: 403, message: ERROR_MESSAGES.UNAUTHORIZED };
      const { currencyCode, currencyDigits } = policy(branch);
      // Opening cash is a physical count. Reject precision loss instead of
      // rounding a different amount into the till's permanent opening balance.
      const raw = data.opening_float ?? 0;
      const text = String(raw).trim();
      const invalid = {
        status: false,
        statusCode: 400,
        message: ERROR_MESSAGES.NOT_VALID_INPUT,
        data: { field: 'opening_float', digits: currencyDigits },
      };
      if (
        !['number', 'string'].includes(typeof raw) ||
        text.length > 32 ||
        !/^(?:\d+|\d*\.\d+)$/.test(text)
      )
        return invalid;
      const normalized = text.replace(/^\./, '0.');
      const fraction = normalized.split('.')[1] || '';
      if (fraction.length > currencyDigits && !/^0+\.0+$/.test(normalized)) return invalid;
      const money = { currencyCode, currencyDigits };
      let opening;
      try {
        const units = toMinor(normalized, money);
        opening = fromMinor(units, money);
        if (toMinor(opening, money) !== units) return invalid;
      } catch {
        return invalid;
      }
      const registerCollectionData = {
        currencyCode,
        currencyDigits,
        register_name: (configured?.register_name || data.register_name || '').trim(),
        register_id: registerId,
        date: new Date(),
        branch_id: branchIdToSave,
        branch_name: this.model.branchName || BaseModel.currentBranchName || '',
        opening_float: opening,
        register_status: REGISTER_STATUS.OPENED,
        register_opendate: new Date(),
        // Incremental sync scans updated_date. An undated row is only
        // discovered once, even when its journal changes after that scan.
        updated_date: new Date(),
        register_closedate: '',
        register_sales: [],
        payment_note: '',
        countedAmount: [],
        current_user: this.model.user?.username || this.model.user?.firstname || 'system',
        current_user_id: currentUserIdToSave,
        lock_device_id: deviceId,
        lock_acquired_at: new Date(),
        license: licenseToSave,
      };

      const insertResult = await collection.insertOne(registerCollectionData);

      return {
        status: true,
        data: String(insertResult.insertedId),
        message: SUCCESS_MESSAGES.REGISTER_OPENED,
      };
    } catch (error) {
      if (error?.code === 11000) {
        return {
          status: false,
          statusCode: 409,
          data: '',
          message: ERROR_MESSAGES.REGISTER_SESSION_LOCKED,
        };
      }
      return {
        status: false,
        data: '',
        message: error.message,
      };
    }
  }

  async registerUpdateList(data) {
    try {
      const collection = await this.model.getCollection('cashregister');

      if (!data.cash_register_id || !ObjectId.isValid(data.cash_register_id)) {
        return {
          status: false,
          data: '',
          message: ERROR_MESSAGES.INVALID_REGISTER_ID,
        };
      }

      const updateFields = {};

      if (typeof data.register_name === 'string') {
        updateFields.register_name = data.register_name.trim();
      }

      // The float is fixed at open. Subsequent adjustments belong in the cash journal.
      if (data.payment_note !== undefined) {
        updateFields.payment_note = (data.payment_note || '').toString();
      }

      if (Object.keys(updateFields).length === 0) {
        return {
          status: false,
          data: '',
          message: ERROR_MESSAGES.NOT_VALID_INPUT,
        };
      }

      const filter = {
        _id: new ObjectId(data.cash_register_id),
        ...localRegister,
        register_status: REGISTER_STATUS.OPENED,
        current_user_id: this.model.user?._id || BaseModel.loggedUser,
        lock_device_id: String(data.lock_device_id || 'unknown'),
      };

      // Branch context
      let branchIdToMatch = this.model.branchId || BaseModel.currentBranch;
      if (typeof branchIdToMatch === 'string' && ObjectId.isValid(branchIdToMatch)) {
        branchIdToMatch = new ObjectId(branchIdToMatch);
      }
      if (branchIdToMatch) {
        filter.branch_id = branchIdToMatch;
      }

      // License context
      let licenseToMatch = this.model.licenseId || BaseModel.license;
      if (typeof licenseToMatch === 'string' && ObjectId.isValid(licenseToMatch)) {
        licenseToMatch = new ObjectId(licenseToMatch);
      }
      if (licenseToMatch) {
        filter.license = licenseToMatch;
      }

      const result = await collection.updateOne(filter, {
        $currentDate: { updated_date: true },
        $set: updateFields,
      });

      if (result.matchedCount === 0) {
        return {
          status: false,
          data: '',
          message: ERROR_MESSAGES.REGISTER_NOT_FOUND,
        };
      }

      return {
        status: true,
        data: updateFields,
        message: SUCCESS_MESSAGES.CHANGES_RETRIEVED,
      };
    } catch (error) {
      console.error('Error in registerUpdateList:', error);
      return {
        status: false,
        data: '',
        message: error.message,
      };
    }
  }

  async registerInOutDetail(data) {
    try {
      const collection = await this.model.getCollection('cashregister');

      const filter = {
        _id: new ObjectId(data.cash_register_id),
        ...this.reportScope(),
        ...this.activeTillFilter(data),
      };
      const conflict = {
        status: false,
        statusCode: 409,
        message: ERROR_MESSAGES.REGISTER_SESSION_LOCKED,
      };
      const row = await collection.findOne(filter);
      if (!row) return conflict;
      const money = snapshot(row);
      const value = (input) => toMinor(input === '' ? 0 : input, money);
      const incoming = value(data.in_amount),
        outgoing = value(data.out_amount);
      const key = data.movement_id ?? String(new ObjectId());
      if (
        typeof key !== 'string' ||
        !/^[a-z0-9-]{12,64}$/i.test(key) ||
        incoming < 0 ||
        outgoing < 0 ||
        (!incoming && !outgoing)
      )
        return { status: false, statusCode: 400, message: ERROR_MESSAGES.NOT_VALID_INPUT };
      const entry = {
        movement_id: key,
        actor_id: filter.current_user_id,
        recorded_at: new Date(),
        cashin_amount: fromMinor(incoming, money),
        cashout_amount: fromMinor(outgoing, money),
        cashin_description: (data.in_description || '').trim(),
        cashout_description: (data.out_description || '').trim(),
      };
      const prior = row.cashInOutDetail?.find((item) => item?.movement_id === key);
      if (prior) {
        if (
          ['cashin_amount', 'cashout_amount', 'cashin_description', 'cashout_description'].some(
            (field) => prior[field] !== entry[field]
          )
        )
          return conflict;
        return {
          status: true,
          duplicate: true,
          data: prior,
          message: SUCCESS_MESSAGES.REGISTER_CASHDETAIL_UPDATED,
        };
      }
      const available = BigInt(tally(row, money).get('cash')) + BigInt(incoming);
      if (outgoing && BigInt(outgoing) > available)
        return {
          status: false,
          statusCode: 409,
          message: 'The cash till does not have enough funds.',
        };
      // Compare both journals so racing paid-outs cannot spend the same cash.
      for (const field of [
        'cashInOutDetail',
        'cashMovementRevision',
        'invoice_collections',
        'cashin_amount',
        'cashout_amount',
        'register_sales',
        'opening_float',
      ])
        filter[field] = row[field] === undefined ? { $exists: false } : { $eq: row[field] };
      // Promote aggregate-only shifts atomically with the first new entry. Keep the
      // original fields for audit, never treat their totals as a reversible posting.
      const carried = row.cashInOutDetail == null ? movements(row) : [];
      const update =
        carried.length || row.cashInOutDetail === null
          ? { $set: { cashInOutDetail: [...carried, entry] } }
          : { $push: { cashInOutDetail: entry } };
      const result = await collection.updateOne(filter, {
        ...update,
        $currentDate: { updated_date: true },
      });
      if (!result.matchedCount) return conflict;
      return { status: true, data: entry, message: SUCCESS_MESSAGES.REGISTER_CASHDETAIL_UPDATED };
    } catch {
      return {
        status: false,
        statusCode: 409,
        message: 'Check cash movements before trying again.',
      };
    }
  }

  // The legacy route name is retained. Never remove or re-index a cash posting.
  async deleteCashInOut(data) {
    try {
      const collection = await this.model.getCollection('cashregister');
      const filter = {
        _id: new ObjectId(data.register_id),
        ...this.reportScope(),
        ...this.activeTillFilter(data),
      };
      const row = await collection.findOne(filter);
      const index =
        typeof data.index === 'number' ||
        (typeof data.index === 'string' && /^\d+$/.test(data.index))
          ? Number(data.index)
          : NaN;
      const entries = row?.cashInOutDetail;
      const original = entries?.[index];
      const conflict = {
        status: false,
        statusCode: 409,
        message: 'Check the entry and enter a reason for the reversal.',
      };
      const reason = typeof data.reason === 'string' ? data.reason.trim() : '';
      if (
        !Number.isSafeInteger(index) ||
        index < 0 ||
        !original ||
        (data.movement_id != null && original.movement_id !== data.movement_id) ||
        (data.movement_revision ?? 0) !== (row.cashMovementRevision ?? 0) ||
        original.legacy_summary ||
        original.reversal_of != null ||
        !reason ||
        reason.length > 500
      )
        return conflict;
      const money = snapshot(row);
      const incoming = toMinor(original.cashin_amount, money);
      const outgoing = toMinor(original.cashout_amount, money);
      if (incoming < 0 || outgoing < 0) return conflict;
      const mixed = incoming > 0 && outgoing > 0;
      // Older clients can omit the side only when the row is unambiguous.
      // An older reversal without a side always cancelled the entire row.
      const side = data.type ?? (mixed ? null : incoming > 0 ? 'in' : 'out');
      if (side === 'in' ? incoming === 0 : side !== 'out' || outgoing === 0) return conflict;
      const opposite = side === 'in' ? 'out' : 'in';
      if (
        entries.some(
          (entry) => entry?.reversal_of === index && (!mixed || entry.reversal_type !== opposite)
        )
      )
        return conflict;
      const reversal = {
        movement_id: String(new ObjectId()),
        actor_id: filter.current_user_id,
        recorded_at: new Date(),
        reversal_of: index,
        reason,
        ...(mixed ? { reversal_type: side } : {}),
        cashin_amount: side === 'out' ? fromMinor(outgoing, money) : 0,
        cashout_amount: side === 'in' ? fromMinor(incoming, money) : 0,
      };
      const result = await collection.updateOne(
        { ...filter, cashInOutDetail: { $eq: entries } },
        { $currentDate: { updated_date: true }, $push: { cashInOutDetail: reversal } }
      );
      if (!result.matchedCount)
        return { status: false, statusCode: 409, message: ERROR_MESSAGES.REGISTER_SESSION_LOCKED };
      return { status: true, data: reversal, message: 'Cash entry reversed.' };
    } catch {
      return {
        status: false,
        statusCode: 409,
        message: 'Check cash movements before trying again.',
      };
    }
  }

  _expectedCashAtClose(document) {
    const money = snapshot(document);
    return fromMinor(tally(document, money).get('cash'), money);
  }

  async registercloseUpdate(data) {
    try {
      const collection = await this.model.getCollection('cashregister');
      const mongoDate = new Date();
      const cashRegisterRowId = new ObjectId(data.cash_register_id);

      // Convert branch_id to ObjectId if it's a string
      let branchIdToMatch = this.model.branchId || BaseModel.currentBranch;
      if (typeof branchIdToMatch === 'string' && ObjectId.isValid(branchIdToMatch)) {
        branchIdToMatch = new ObjectId(branchIdToMatch);
      }

      // Convert license to ObjectId if it's a string
      let licenseToMatch = this.model.licenseId || BaseModel.license;
      if (typeof licenseToMatch === 'string' && ObjectId.isValid(licenseToMatch)) {
        licenseToMatch = new ObjectId(licenseToMatch);
      }

      let correctionRevision, countedSnapshot, journal, closeRevision;
      const registerCollectionData = {
        register_status: REGISTER_STATUS.CLOSED,
        register_closedate: mongoDate,
      };

      let currentUserId = this.model.user?._id || BaseModel.loggedUser || null;
      if (typeof currentUserId === 'string' && ObjectId.isValid(currentUserId))
        currentUserId = new ObjectId(currentUserId);
      // Record who actually performed the close. This can differ from
      // current_user_id (the session owner) when a manager closes another
      // cashier's till, and it feeds the shift / payout reports.
      registerCollectionData.register_closed_by = currentUserId;
      const role = String(this.model.user?.usertype || this.model.user?.role || '').toLowerCase();
      const manager = accountAuthority.managerType(role);

      // Persist the close numbers so they are immutable: expected cash by the
      // agreed formula and the signed variance. A blind count remains null.
      try {
        const session = await collection.findOne({
          _id: cashRegisterRowId,
          branch_id: branchIdToMatch,
          license: licenseToMatch,
          ...localRegister,
          register_status: REGISTER_STATUS.OPENED,
        });
        if (!session)
          return { status: false, statusCode: 409, message: ERROR_MESSAGES.REGISTER_NOT_OPENED };
        const override =
          String(session.current_user_id || '') !== String(currentUserId) ||
          session.lock_device_id !== String(data.lock_device_id || 'unknown');
        // Recovery mutates the journal before the final close predicate runs.
        if (override && !manager)
          return {
            status: false,
            statusCode: 409,
            message: ERROR_MESSAGES.REGISTER_SESSION_LOCKED,
          };
        if (override && manager) {
          if (typeof data.closing_reason !== 'string' || !data.closing_reason.trim())
            return {
              status: false,
              statusCode: 409,
              message: 'Enter a reason for closing another till.',
            };
          registerCollectionData.closing_override = true;
        }
        if (session.invoice_payment_locks?.length) {
          const sales = await this.model.getCollection('sales');
          const sources = { registers: collection, sales };
          for (const lock of session.invoice_payment_locks)
            await require('../services/invoice-register').recover(sources, session, lock);
          return {
            status: false,
            statusCode: 409,
            message: 'Check the invoice payment and refresh the register before closing.',
          };
        }
        if (session.refund_locks?.length) {
          const sales = await this.model.getCollection('sales');
          const { recoverRefund } = require('../services/business-return-register');
          let recovered = false;
          for (const lock of session.refund_locks) {
            if (
              await recoverRefund(
                { registers: collection, sales },
                session,
                lock,
                currentUserId,
                override ? data.closing_reason.trim() : null
              )
            )
              recovered = true;
          }
          return {
            status: false,
            statusCode: 409,
            message: recovered
              ? 'Refund status updated. Refresh the register and review the count before closing.'
              : 'Check pending refunds before closing this register.',
          };
        }
        if (session.captain_payment_locks?.length)
          return {
            status: false,
            statusCode: 409,
            message: 'Check pending sales and refresh the register before closing.',
          };
        if (session.checkout_locks?.length) {
          // A crashed writer may have saved the invoice before publishing its tender.
          // Absence alone cannot prove that a delayed insert won't still commit.
          const sales = await this.model.getCollection('sales');
          for (const lock of session.checkout_locks) {
            const sale = await sales.findOne(
              {
                _id: lock.sale,
                branch_id: session.branch_id,
                license: session.license,
                cashregister_id: String(session._id),
              },
              { projection: { sales_id: 1 } }
            );
            if (lock.phase === 'prepared' || lock.phase === 'releasing') {
              if (!sale) await this.releaseUnstartedCheckout(session, lock, currentUserId);
            } else if (sale) await this.finishCheckout(session, lock, sale.sales_id);
          }
          return {
            status: false,
            statusCode: 409,
            message: 'Check pending sales and refresh the register before closing.',
          };
        }
        // Never leave the close at the same checkpoint as the last payment,
        // even if both writes occur within one clock tick.
        closeRevision = new Date(
          Math.max(
            Date.now(),
            session.updated_date instanceof Date ? session.updated_date.getTime() + 1 : 0
          )
        );
        journal = {};
        for (const field of [
          'current_user_id',
          'lock_device_id',
          'lock_acquired_at',
          'register_sales',
          'invoice_collections',
          'cashInOutDetail',
          'cashMovementRevision',
          'cashin_amount',
          'cashout_amount',
          'opening_float',
          'currencyCode',
          'currencyDigits',
          'currency_digits',
          'payment_note',
          'cashDenomDetail',
        ]) {
          journal[field] =
            session[field] === undefined ? { $exists: false } : { $eq: session[field] };
        }
        countedSnapshot = session.countedAmount;
        for (const marker of session.parked_stock_cleanup || [])
          await this.clearParkedReceipts(session, marker);
        if (session.parked_checkout_locks?.length) {
          for (const lock of session.parked_checkout_locks)
            await this.recoverParkedCheckout(session, lock);
          // Close from a fresh count after recovery. Never use the earlier snapshot.
          return {
            status: false,
            statusCode: 409,
            message: 'Check the parked payment and refresh the register totals before closing.',
          };
        }
        if (session.payment_correction_locks?.length)
          return {
            status: false,
            message: 'Finish the pending payment correction before closing this register.',
          };
        correctionRevision = session.payment_correction_revision;
        const money = snapshot(session);
        const totals = tally(session, money);
        const expected = totals.get('cash');
        const counts = (session.countedAmount || []).filter(
          (c) => tender(c.paymenttype) === 'cash'
        );
        if (counts.length > 1 || (counts.length && counts[0].value == null))
          throw Error('Invalid cash count');
        const counted = counts.length ? toMinor(counts[0].value, money) : null;
        // The journal guard below covers changes after this read. Also check
        // the interval between reviewing the report and submitting Close.
        if (data.reviewed_cash !== undefined) {
          const reviewed = data.reviewed_cash;
          if (
            !reviewed ||
            reviewed.expected !== fromMinor(expected, money) ||
            reviewed.counted !== (counted === null ? null : fromMinor(counted, money))
          )
            return {
              status: false,
              statusCode: 409,
              message: 'Cash totals changed. Refresh and review the count before closing.',
            };
        }
        const reason = typeof data.closing_reason === 'string' ? data.closing_reason.trim() : '';
        if (
          reason.length > 500 ||
          (data.require_close_reason && counted !== null && counted !== expected && !reason)
        )
          return {
            status: false,
            statusCode: 409,
            message: 'Enter a reason for the cash difference before closing.',
          };
        Object.assign(registerCollectionData, {
          closing_reason: reason,
          closing_tenders: Array.from(totals, ([method, units]) => ({
            method,
            amount: fromMinor(units, money),
          })),
          closing_expected: fromMinor(expected, money),
          closing_counted: counted === null ? null : fromMinor(counted, money),
          over_short: counted === null ? null : fromMinor(counted - expected, money),
        });
      } catch {
        return {
          status: false,
          statusCode: 409,
          message: 'Could not reconcile this register. Check payments and counts before closing.',
        };
      }

      const updateResult = await collection.updateOne(
        {
          _id: cashRegisterRowId,
          branch_id: branchIdToMatch,
          license: licenseToMatch,
          ...localRegister,
          register_status: REGISTER_STATUS.OPENED,
          ...noPendingPayments,
          // Keep the close conditional on the exact journal read, even on standalone MongoDB.
          ...journal,
          // A count saved after the close calculation requires a fresh close.
          countedAmount: countedSnapshot === undefined ? { $exists: false } : countedSnapshot,
          payment_correction_revision:
            correctionRevision === undefined ? { $exists: false } : correctionRevision,
          ...(manager
            ? {}
            : {
                current_user_id: currentUserId,
                lock_device_id: String(data.lock_device_id || 'unknown'),
              }),
        },
        { $max: { updated_date: closeRevision }, $set: registerCollectionData },
        // A till can shut down immediately after the cashier closes the shift.
        { writeConcern: { j: true } }
      );

      if (!updateResult.matchedCount) {
        return {
          status: false,
          statusCode: 409,
          data: '',
          message: ERROR_MESSAGES.REGISTER_SESSION_LOCKED,
        };
      }

      return {
        status: true,
        data: registerCollectionData,
        message: SUCCESS_MESSAGES.REGISTER_CLOSED,
      };
    } catch (error) {
      console.error('Error in registercloseUpdate:', error);
      return {
        status: false,
        data: '',
        message: error.message,
      };
    }
  }

  async cashRegisterOpenManualModel(id) {
    try {
      const collection = await this.model.getCollection('cashregister');
      const fields = this.model.getSelectFields(this.model.fields);
      const document = await collection.findOne(
        {
          register_id: new ObjectId(id),
          ...this.reportScope(),
          ...localRegister,
          register_status: REGISTER_STATUS.OPENED,
        },
        {
          projection: { ...fields, cashMovementRevision: 1, cashin_amount: 1, cashout_amount: 1 },
          sort: { date: -1 },
        }
      );

      if (!document) {
        throw new Error(ERROR_MESSAGES.DOCUMENT_NOT_FOUND);
      }

      // Check if register is opened - if closed, frontend should show register selection
      if (document.register_status !== REGISTER_STATUS.OPENED) {
        throw new Error(ERROR_MESSAGES.REGISTER_NOT_OPENED);
      }

      const money = snapshot(document);
      const paymentTally = Object.fromEntries(
        [...tally(document, money)].map(([method, units]) => [
          method.charAt(0).toUpperCase() + method.slice(1),
          fromMinor(units, money),
        ])
      );

      const simplifiedDoc = BaseModel.simplifyFields(document, { timeZone: this.model.timeZone });
      simplifiedDoc.paymentTally = paymentTally;
      if (document.cashInOutDetail == null) simplifiedDoc.cashInOutDetail = movements(document);

      // Add register_id to response for frontend use
      simplifiedDoc.register_id = id;

      return {
        status: true,
        data: simplifiedDoc,
        message: SUCCESS_MESSAGES.REGISTER_FETCHED,
      };
    } catch (error) {
      console.error('Error in cashRegisterOpenManualModel:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async getCashRegisterModel(id) {
    try {
      const collection = await this.model.getCollection('cashregister');
      const fields = this.model.getSelectFields(this.model.fields);

      const document = await collection.findOne(
        {
          _id: new ObjectId(id),
          ...this.reportScope(),
        },
        {
          projection: Object.keys(fields).length
            ? { ...fields, closing_reason: 1, register_closed_by: 1 }
            : fields,
        }
      );

      if (!document) {
        throw new Error(ERROR_MESSAGES.DOCUMENT_NOT_FOUND);
      }

      return {
        status: true,
        data: {
          ...BaseModel.simplifyFields(document, { timeZone: this.model.timeZone }),
          reconciliation: reconciliation(document),
        },
        message: SUCCESS_MESSAGES.REGISTER_FETCHED,
      };
    } catch (error) {
      console.error('Error in getCashRegisterModel:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  activeTillFilter(data) {
    const user = this.model.user?._id || BaseModel.loggedUser;
    return {
      ...localRegister,
      register_status: REGISTER_STATUS.OPENED,
      current_user_id: typeof user === 'string' ? new ObjectId(user) : user,
      lock_device_id: String(data.lock_device_id || 'unknown'),
    };
  }

  async registerCountedAmount(data) {
    try {
      const collection = await this.model.getCollection('cashregister');
      const branch = this.model.branchId || BaseModel.currentBranch;
      const license = this.model.licenseId || BaseModel.license;
      const filter = {
        _id: new ObjectId(data.register_row_Id),
        branch_id: typeof branch === 'string' ? new ObjectId(branch) : branch,
        license: typeof license === 'string' ? new ObjectId(license) : license,
        ...this.activeTillFilter(data),
      };
      const conflict = {
        status: false,
        statusCode: 409,
        message: 'Register changed. Refresh before counting again.',
      };
      if (!branch || !license) return conflict;
      const row = await collection.findOne(filter, {
        projection: { countedAmount: 1, currencyDigits: 1, currency_digits: 1 },
      });
      if (!row || (row.countedAmount != null && !Array.isArray(row.countedAmount))) return conflict;
      const money = snapshot(row);
      const invalid = {
        status: false,
        statusCode: 400,
        message: 'Enter a non-negative count in the register currency.',
      };
      if (
        typeof data.payment_Type !== 'string' ||
        !data.payment_Type.trim() ||
        !['number', 'string'].includes(typeof data.countedAmount) ||
        !String(data.countedAmount).trim()
      )
        return invalid;
      const value = Number(data.countedAmount);
      if (!Number.isFinite(value) || value < 0) return invalid;
      try {
        if (fromMinor(toMinor(data.countedAmount, money), money) !== value) return invalid;
      } catch {
        return invalid;
      }
      const method = tender(data.payment_Type);
      const counts = row.countedAmount || [];
      const matches = counts.filter((entry) => tender(entry.paymenttype) === method);
      if (matches.length > 1) return conflict;
      // Preserve the original label and any other tender counts. Compare the
      // snapshot so two simultaneous first counts cannot append duplicates.
      const update = matches.length
        ? { $set: { ['countedAmount.' + counts.indexOf(matches[0]) + '.value']: value } }
        : { $push: { countedAmount: { paymenttype: data.payment_Type, value } } };
      const result = await collection.updateOne(
        {
          ...filter,
          countedAmount: row.countedAmount === undefined ? { $exists: false } : row.countedAmount,
        },
        { ...update, $currentDate: { updated_date: true } }
      );
      if (!result.matchedCount) return conflict;

      return {
        status: true,
        data: null,
        message: SUCCESS_MESSAGES.AMOUNT_UPDATED,
      };
    } catch (error) {
      console.error('Error in registerCountedAmount:', error);
      return {
        status: false,
        data: '',
        message: error.message,
      };
    }
  }

  async registerPaymentNoteModel(data) {
    try {
      const collection = await this.model.getCollection('cashregister');

      const result = await collection.updateOne(
        {
          _id: new ObjectId(data.id),
          ...this.reportScope(),
          ...this.activeTillFilter(data),
        },
        { $currentDate: { updated_date: true }, $set: { payment_note: data.note } }
      );
      if (!result.matchedCount)
        return { status: false, statusCode: 409, message: ERROR_MESSAGES.REGISTER_SESSION_LOCKED };

      return {
        status: true,
        data: null,
        message: SUCCESS_MESSAGES.PAYMENT_NOTE_UPDATED,
      };
    } catch (error) {
      console.error('Error in registerPaymentNoteModel:', error);
      return {
        status: false,
        data: '',
        message: error.message,
      };
    }
  }

  async registerSaleDetailsPage(data, options) {
    try {
      if (!data.id || !ObjectId.isValid(data.id)) {
        return {
          status: false,
          list: [],
          message: ERROR_MESSAGES.INVALID_REGISTER_ID,
        };
      }

      const limit = parseInt(options.limit, 10) > 0 ? parseInt(options.limit, 10) : 5;
      const page = parseInt(options.page, 10) > 0 ? parseInt(options.page, 10) : 1;
      const skip = Math.max(0, (page - 1) * limit);

      const collection = await this.model.getCollection('cashregister');

      // Find the register by ID
      const register = await collection.findOne({
        _id: new ObjectId(data.id),
        ...this.reportScope(),
      });

      if (!register) {
        return {
          status: false,
          list: [],
          message: ERROR_MESSAGES.REGISTER_NOT_FOUND,
        };
      }

      const timeZone = this.model.timeZone;
      const openDate = formatDate(register.register_opendate, { timeZone });
      const closeDate = formatDate(register.register_closedate, { timeZone });

      const details = {
        currencyCode: snapshot(register).currencyCode,
        current_user: register.current_user || '',
        register_name: register.register_name || '',
        branch_name: register.branch_name || '',
        register_status: register.register_status || '',
        register_opendate: openDate,
        register_closedate: closeDate,
        closing_reason: register.closing_reason || '',
      };

      // Get sales from register_sales array
      const sales = register.register_sales || [];
      const totalCount = sales.length;

      // Apply pagination
      const paginatedSales = sales.slice(skip, skip + limit);

      // Build a lookup map of sale ObjectId -> human-readable sales_id
      // using the main sales collection so we can show friendly IDs in
      // register reports instead of raw ObjectId strings.
      const saleIdMap = new Map();
      try {
        const rawSaleIds = paginatedSales.map((sale) => sale.sales_id).filter((id) => !!id);

        const uniqueObjectIds = [];
        const seen = new Set();

        rawSaleIds.forEach((id) => {
          let key = null;
          if (typeof id === 'string') {
            if (!ObjectId.isValid(id)) {
              return;
            }
            key = id;
          } else if (id && typeof id === 'object' && id.toString) {
            key = id.toString();
          }

          if (key && !seen.has(key)) {
            seen.add(key);
            uniqueObjectIds.push(new ObjectId(key));
          }
        });

        if (uniqueObjectIds.length > 0) {
          const salesModel = new BaseModel('sales');
          const salesCollection = await salesModel.getCollection('sales');
          const salesDocs = await salesCollection
            .find(
              {
                _id: { $in: uniqueObjectIds },
                branch_id: register.branch_id,
                license: register.license,
              },
              { projection: { _id: 1, sales_id: 1, invoice_number: 1 } }
            )
            .toArray();

          salesDocs.forEach((doc) => {
            const key = doc._id.toString();
            const humanId =
              (doc.sales_id && doc.sales_id.toString()) ||
              (doc.invoice_number && doc.invoice_number.toString()) ||
              key;
            saleIdMap.set(key, humanId);
          });
        }
      } catch (mapError) {
        console.error('Error building saleIdMap in registerSaleDetailsPage:', mapError);
      }

      // Format sales data
      const list = paginatedSales.map((sale) => {
        const saleDate = formatDate(sale.date, { timeZone });

        // Prefer human-readable sale number stored on the
        // register_sales entry; fall back to lookup from the
        // sales collection, and finally the raw ObjectId.
        let displaySaleId = '';
        if (typeof sale.sale_no === 'string' && sale.sale_no.trim()) {
          displaySaleId = sale.sale_no.trim();
        } else if (sale.sales_id) {
          let key = null;
          if (typeof sale.sales_id === 'string') {
            key = sale.sales_id;
          } else if (sale.sales_id && typeof sale.sales_id === 'object' && sale.sales_id.toString) {
            key = sale.sales_id.toString();
          }

          if (key) {
            displaySaleId = saleIdMap.get(key) || key;
          }
        }

        return {
          sale_id: displaySaleId,
          date: saleDate,
          register_paymentmode: sale.register_paymentmode || '',
          register_amount: parseFloat(sale.register_amount || 0),
          register_return_total: parseFloat(sale.registerItems_return_total || 0),
        };
      });

      const summary = reconciliation(register);
      const paymentTally = {};
      for (const row of summary.rows) {
        for (const field of ['expected', 'counted', 'difference'])
          paymentTally[row.method + '-' + field + '-amount'] = row[field];
      }

      return {
        status: true,
        reconciliation: summary,
        total: totalCount,
        current_page: page,
        total_pages: limit ? Math.ceil(totalCount / limit) : 0,
        per_page: limit,
        details,
        list,
        paymentTally,
      };
    } catch (error) {
      console.error('Error in registerSaleDetailsPage:', error);
      return {
        status: false,
        list: [],
        message: error.message || ERROR_MESSAGES.FAILED_FETCH_REGISTER_SALE_DETAILS,
      };
    }
  }

  async getRegisterReportDetailsPage(data) {
    try {
      const collection = await this.model.getCollection('cashregister');

      const fromDate = BaseModel.startingDate(
        data.starting_date,
        this.model.timeZone || 'Asia/Kolkata'
      );
      const toDate = BaseModel.endingDate(data.ending_date, this.model.timeZone || 'Asia/Kolkata');

      const filters = {
        $and: [
          { register_closedate: { $gte: new Date(fromDate), $lte: new Date(toDate) } },
          { register_id: new ObjectId(data.register_id) },
        ],
      };
      // Visibility is a role decision made by the controller (see_all is set
      // server-side, never from the client): managers see every session on
      // this register, a cashier only their own.
      if (!data.see_all) {
        filters.$and.push({
          current_user_id: {
            $in: [
              new ObjectId(
                String(this.model.user?._id || this.model.loggedUserId || BaseModel.loggedUser)
              ),
              String(this.model.user?._id || this.model.loggedUserId || BaseModel.loggedUser),
            ],
          },
        });
      }

      filters.$and.push(this.reportScope(), { register_status: REGISTER_STATUS.CLOSED });
      const sessions = await collection.find(filters).sort({ register_opendate: 1 }).toArray();
      const responseValue = rangeSummary(sessions);
      if (sessions.length) {
        const first = sessions[0];
        Object.assign(responseValue.common_details, {
          starting_date: formatDate(first.register_opendate, { timeZone: this.model.timeZone }),
          close_date: formatDate(
            new Date(Math.max(...sessions.map((row) => Number(row.register_closedate)))),
            { timeZone: this.model.timeZone }
          ),
          branch_name: first.branch_name,
          register_name: first.register_name,
        });
      }

      return {
        status: true,
        data: responseValue,
        message: 'success',
      };
    } catch (error) {
      if (error.code === 'REGISTER_CURRENCY_CONFLICT') {
        return {
          status: false,
          statusCode: 422,
          data: { code: error.code },
          message:
            'These shifts have different or missing currency details. View individual shifts or select a shorter date range.',
        };
      }
      console.error('Error in getRegisterReportDetailsPage:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async registerDenomsubmitModel(data) {
    try {
      const collection = await this.model.getCollection('cashregister');
      const registerId = new ObjectId(data.register_id);

      const branch = this.model.branchId || BaseModel.currentBranch;
      const license = this.model.licenseId || BaseModel.license;
      if (!branch || !license || !(this.model.user?._id || BaseModel.loggedUser)) {
        return { status: false, statusCode: 403, message: ERROR_MESSAGES.UNAUTHORIZED };
      }
      if (!Array.isArray(data.denomination_values) || !data.denomination_values.length) {
        return { status: false, statusCode: 400, message: ERROR_MESSAGES.NOT_VALID_INPUT };
      }

      // Keep the established nested format. Replace this shift's worksheet in one
      // write so concurrent saves cannot append duplicates or leave a gap.
      const cashfield = { remove_id: registerId };
      data.denomination_values.forEach((item, index) => {
        cashfield[index] = [item];
      });
      const result = await collection.updateOne(
        { ...this.reportScope(), ...this.activeTillFilter(data), _id: registerId },
        [
          {
            $set: {
              // Raw MongoDB updates must move the branch sync cursor in the same write.
              updated_date: '$$NOW',
              cashDenomDetail: {
                $concatArrays: [
                  { $literal: [cashfield] },
                  {
                    $filter: {
                      input: { $ifNull: ['$cashDenomDetail', []] },
                      as: 'sheet',
                      cond: {
                        $not: [{ $in: ['$$sheet.remove_id', [registerId, String(registerId)]] }],
                      },
                    },
                  },
                ],
              },
            },
          },
        ]
      );
      if (!result.matchedCount) {
        return {
          status: false,
          statusCode: 409,
          data: '',
          message: ERROR_MESSAGES.REGISTER_SESSION_LOCKED,
        };
      }
      return {
        status: true,
        data: { cashfield },
        message: 'Saved',
      };
    } catch (error) {
      console.error('Error in registerDenomsubmitModel:', error);
      return {
        status: false,
        data: '',
        message: error.message,
      };
    }
  }

  async editCashDenominationModel(id) {
    try {
      const collection = await this.model.getCollection('cashregister');

      const registerId = new ObjectId(id);

      const filters = {
        _id: registerId,
      };

      const denomList = await collection
        .aggregate([{ $match: filters }, { $unwind: '$cashDenomDetail' }])
        .toArray();

      let denomData = {};

      if (denomList.length > 0) {
        denomData = {
          cashfield: denomList[0].cashDenomDetail,
        };
      }

      return {
        status: true,
        data: denomData,
        message: 'denomination data get successfully',
      };
    } catch (error) {
      console.error('Error in RegisterRepository.editCashDenominationModel:', error);
      return {
        status: false,
        data: '',
        message: error.message,
      };
    }
  }

  async deleteCashDenominationModel(data) {
    try {
      const collection = await this.model.getCollection('cashregister');

      const rawId = data?.register_id || data?.id;

      if (!rawId || !ObjectId.isValid(rawId)) {
        return {
          status: false,
          data: '',
          message: ERROR_MESSAGES.INVALID_REGISTER_ID,
        };
      }

      const registerId = new ObjectId(rawId);

      // Build filter with branch and license context (mirror PHP model)
      const filter = {
        _id: registerId,
      };

      // Branch context
      let branchIdToMatch = this.model.branchId || BaseModel.currentBranch;
      if (typeof branchIdToMatch === 'string' && ObjectId.isValid(branchIdToMatch)) {
        branchIdToMatch = new ObjectId(branchIdToMatch);
      }
      if (branchIdToMatch) {
        filter.branch_id = branchIdToMatch;
      }

      // License context
      let licenseToMatch = this.model.licenseId || BaseModel.license;
      if (typeof licenseToMatch === 'string' && ObjectId.isValid(licenseToMatch)) {
        licenseToMatch = new ObjectId(licenseToMatch);
      }
      if (licenseToMatch) {
        filter.license = licenseToMatch;
      }

      const result = await collection.updateOne(
        { ...filter, ...this.activeTillFilter(data) },
        {
          $currentDate: { updated_date: true },
          $pull: {
            cashDenomDetail: {
              remove_id: { $in: [registerId, String(registerId)] },
            },
          },
        }
      );
      if (!result.matchedCount)
        return { status: false, statusCode: 409, message: ERROR_MESSAGES.REGISTER_SESSION_LOCKED };

      return {
        status: true,
        data: null,
        message: SUCCESS_MESSAGES.DELETE_SUCCESS,
      };
    } catch (error) {
      console.error('Error in RegisterRepository.deleteCashDenominationModel:', error);
      return {
        status: false,
        data: '',
        message: error.message,
      };
    }
  }

  // Keep a close from reading a half-finished settlement. There is no
  // register income until the cashier actually collects the payment.
  async beginParkedCheckout({
    registerId,
    branchId,
    licenseId,
    userId,
    deviceId,
    saleId,
    entry,
    previous,
    stock,
    editToken,
    sourceProcess,
    sourceRegisterId,
    partial,
  }) {
    const sale = new ObjectId(saleId);
    const collection = await this.model.getCollection(registerId ? 'cashregister' : 'sales');
    const scope = {
      branch_id: branchId,
      license: licenseId,
      ...(registerId
        ? {
            _id: new ObjectId(registerId),
            ...localRegister,
            register_status: REGISTER_STATUS.OPENED,
            current_user_id: userId,
            lock_device_id: String(deviceId || 'unknown'),
          }
        : { _id: sale, sale_process: 'Hold', payment_status: 'Unpaid' }),
    };
    // An unpaid order can survive close. Its pending row stays on that
    // immutable shift. A payment in the same shift replaces just that row.
    const ids = [sale, String(sale)];
    const pending = {
      register_paymentmode: 'Pending',
      $or: [{ sales_id: { $in: ids } }, { sale_id: { $in: ids } }],
    };
    const replace = Boolean(sourceRegisterId && String(sourceRegisterId) === String(registerId));
    if (sourceRegisterId) {
      const origin = await collection.findOne(
        {
          _id: new ObjectId(sourceRegisterId),
          branch_id: branchId,
          license: licenseId,
          register_status: replace ? REGISTER_STATUS.OPENED : REGISTER_STATUS.CLOSED,
        },
        { projection: { register_sales: 1 } }
      );
      const rows = origin?.register_sales?.filter(
        (row) => sale.equals(row.sales_id) || sale.equals(row.sale_id)
      );
      if (rows?.length !== 1 || rows[0].register_paymentmode !== 'Pending')
        throw Object.assign(
          new Error('Check the original register and pending order before collecting payment.'),
          { statusCode: 409 }
        );
    }
    const attempt = new ObjectId().toHexString();
    if (stock)
      Object.assign(stock.audit, { attempt, document: scope._id, register: Boolean(registerId) });
    const lock = { sale, attempt, entry, stock, previous: previous || null, started: new Date() };
    if (editToken) lock.editToken = editToken;
    if (sourceProcess) lock.sourceProcess = sourceProcess;
    if (replace) lock.replacePending = true;
    if (partial) lock.partial = true;
    if (
      registerId &&
      !(await this.canStartPayment(registerId, branchId, licenseId, userId, deviceId))
    )
      throw Object.assign(new Error(ERROR_MESSAGES.UNAUTHORIZED), { statusCode: 403 });
    const claimed = await collection.updateOne(
      {
        ...scope,
        'parked_checkout_locks.sale': { $ne: sale },
        ...(replace
          ? { register_sales: { $elemMatch: pending } }
          : {
              'register_sales.sales_id': { $nin: ids },
              'register_sales.sale_id': { $nin: ids },
            }),
      },
      {
        ...(registerId ? { $currentDate: { updated_date: true } } : {}),
        $push: { parked_checkout_locks: lock },
        $inc: { payment_correction_revision: 1 },
      }
    );
    if (!claimed.modifiedCount)
      throw new Error('Check the open register and payment status before resuming this sale.');
    if (
      stock?.lines.length &&
      !(await require('../services/parked-sale-stock').reserve(
        await BaseModel.getDb(),
        { license: licenseId, branch_id: branchId },
        stock
      ))
    ) {
      await this.finishParkedCheckout(scope, lock, false);
      throw new Error('Not enough stock for this change. The original sale is still on hold.');
    }
    return { attempt, finish: () => this.finishParkedCheckout(scope, lock, true) };
  }

  async clearParkedReceipts(session, marker) {
    const collection = await this.model.getCollection(
      session.register_status ? 'cashregister' : 'sales'
    );
    // A local drawer can sell items downloaded from another device.
    const scope = {
      license: session.license,
      branch_id: session.branch_id,
    };
    await require('../services/parked-sale-stock').retire(await BaseModel.getDb(), scope, marker);
    await collection.updateOne(
      { ...scope, ...(session.register_status ? localRegister : {}), _id: session._id },
      {
        ...(session.register_status ? { $currentDate: { updated_date: true } } : {}),
        $pull: { parked_stock_cleanup: { attempt: marker.attempt } },
      }
    );
  }

  // Never collect on the request that clears a stale claim. The cashier
  // must check the refreshed basket before submitting a new payment.
  async checkParkedAttempt({
    saleId,
    registerId,
    branchId,
    licenseId,
    userId,
    deviceId,
    readOnly,
  }) {
    const collection = await this.model.getCollection(registerId ? 'cashregister' : 'sales');
    const sale = new ObjectId(saleId);
    const session = await collection.findOne(
      {
        license: licenseId,
        branch_id: branchId,
        'parked_checkout_locks.sale': sale,
        ...(registerId
          ? {
              _id: new ObjectId(registerId),
              ...localRegister,
              register_status: REGISTER_STATUS.OPENED,
              current_user_id: userId,
              lock_device_id: String(deviceId || 'unknown'),
            }
          : { _id: sale }),
      },
      { projection: { license: 1, branch_id: 1, register_status: 1, parked_checkout_locks: 1 } }
    );
    if (!session) return;
    const lock = session.parked_checkout_locks.find((row) => sale.equals(row.sale));
    const wait = Math.ceil((lock.started.getTime() + PARKED_TIMEOUT_MS - Date.now()) / 1000);
    if (wait > 0)
      return `Checkout is in progress. Do not collect again. Check the receipt in ${wait} seconds.`;
    if (!readOnly && (await this.recoverParkedCheckout(session, lock)))
      return 'Checkout was interrupted. Refresh the receipt and verify payment before continuing.';
    return 'Check the current receipt and register before continuing.';
  }

  // A retry after a lost connection must use the original settlement, never
  // the amount, lines or payment method from the resubmission.
  async reconcileParkedPayment({
    saleId,
    attempt,
    registerId,
    branchId,
    licenseId,
    userId,
    deviceId,
  }) {
    const collection = await this.model.getCollection(registerId ? 'cashregister' : 'sales');
    const session = await collection.findOne(
      {
        license: licenseId,
        branch_id: branchId,
        ...(registerId
          ? {
              _id: new ObjectId(registerId),
              ...localRegister,
              register_status: REGISTER_STATUS.OPENED,
              current_user_id: userId,
              lock_device_id: String(deviceId || 'unknown'),
            }
          : { _id: new ObjectId(saleId), parked_checkout_attempt: attempt }),
      },
      {
        projection: {
          license: 1,
          branch_id: 1,
          register_status: 1,
          parked_checkout_locks: 1,
          parked_stock_cleanup: 1,
        },
      }
    );
    if (!session) return;
    const matches = (row) => row.attempt === attempt && String(row.sale) === String(saleId);
    const lock = session.parked_checkout_locks?.find(matches);
    if (lock) await this.recoverParkedCheckout(session, lock);
    const marker = session.parked_stock_cleanup?.find(matches);
    if (marker) await this.clearParkedReceipts(session, marker);
  }

  async finishParkedCheckout(session, lock, committed) {
    const registered = Boolean(session.register_status);
    const collection = await this.model.getCollection(registered ? 'cashregister' : 'sales');
    if (lock.stock?.lines.length)
      await require('../services/parked-sale-stock').finish(
        await BaseModel.getDb(),
        { license: session.license, branch_id: session.branch_id },
        lock.stock,
        committed
      );
    const marker = lock.stock?.lines.length
      ? {
          sale: lock.sale,
          attempt: lock.attempt,
          lines: lock.stock.lines.map(({ id, forward }) => ({ id, forward })),
        }
      : null;
    const push = {};
    const replace = committed && registered && lock.replacePending;
    const ids = [lock.sale, String(lock.sale)];
    if (committed && registered && !replace) push.register_sales = lock.entry;
    if (marker) push.parked_stock_cleanup = marker;
    const result = await collection.updateOne(
      {
        _id: session._id,
        branch_id: session.branch_id,
        license: session.license,
        ...(registered ? { ...localRegister, register_status: REGISTER_STATUS.OPENED } : {}),
        'parked_checkout_locks.attempt': lock.attempt,
        ...(replace
          ? {
              register_sales: {
                $elemMatch: {
                  register_paymentmode: 'Pending',
                  $or: [{ sales_id: { $in: ids } }, { sale_id: { $in: ids } }],
                },
              },
            }
          : {}),
      },
      {
        $pull: { parked_checkout_locks: { attempt: lock.attempt } },
        $inc: { payment_correction_revision: 1 },
        $currentDate: { updated_date: true },
        ...(replace ? { $set: { 'register_sales.$[pending]': lock.entry } } : {}),
        ...(Object.keys(push).length ? { $push: push } : {}),
      },
      replace
        ? {
            arrayFilters: [
              {
                'pending.register_paymentmode': 'Pending',
                $or: [{ 'pending.sales_id': { $in: ids } }, { 'pending.sale_id': { $in: ids } }],
              },
            ],
          }
        : {}
    );
    if (!result.modifiedCount)
      throw new Error('Check the saved payment and register before retrying.');
    if (marker) {
      try {
        await this.clearParkedReceipts(session, marker);
      } catch {
        // Leftover receipts are harmless. Never report a failed payment after commit.
        console.warn('Parked stock receipt cleanup pending.');
      }
    }
  }

  async recoverParkedCheckout(session, lock) {
    const sales = await this.model.getCollection('sales');
    const key = { _id: lock.sale, branch_id: session.branch_id, license: session.license };
    const saved = await sales.findOne(key);
    if (!saved) return;
    if (saved.parked_checkout_attempt === lock.attempt) {
      if (
        saved.payment_status !== (lock.partial ? 'Partialy Paid' : 'Paid') ||
        (session.register_status && saved.cashregister_id !== String(session._id)) ||
        (lock.partial ? saved.partial_balance : saved.sales_total) !== lock.entry.register_amount ||
        saved.payment_mode !== lock.entry.register_paymentmode
      )
        return;
      await this.finishParkedCheckout(session, lock, true);
      return true;
    } else if (Date.now() - lock.started.getTime() >= PARKED_TIMEOUT_MS) {
      // Fence a stalled writer before releasing its reservation. Any delayed
      // save still requires the original attempt value in its write predicate.
      const sourceProcess = lock.sourceProcess || 'Hold';
      if (saved.sale_process === sourceProcess && saved.payment_status === 'Unpaid') {
        const fenced = await sales.updateOne(
          {
            ...key,
            sale_process: sourceProcess,
            payment_status: 'Unpaid',
            parked_checkout_attempt: lock.previous,
          },
          { $set: { parked_checkout_attempt: new ObjectId().toHexString() } }
        );
        if (!fenced.modifiedCount && (saved.parked_checkout_attempt || null) === lock.previous)
          return;
      }
      // Only after fencing the stalled writer may its edit lease be retired.
      // An intervening edit has a different token and must keep its lease.
      if (lock.editToken)
        await sales.updateOne(
          {
            ...key,
            sale_process: sourceProcess,
            payment_status: 'Unpaid',
            captain_edit_token: lock.editToken,
          },
          { $unset: { captain_edit_token: '', captain_edit_until: '' } }
        );
      await this.finishParkedCheckout(session, lock, false);
      return true;
    }
  }

  async releaseUnstartedCheckout(session, lock, actor) {
    const collection = await this.model.getCollection('cashregister');
    const scope = { branch_id: session.branch_id, license: session.license };
    const drawer = {
      ...scope,
      _id: session._id,
      ...localRegister,
      register_status: REGISTER_STATUS.OPENED,
    };
    const attempt = lock.attempt;
    if (lock.phase === 'prepared') {
      // Compete with beginInsert in a single drawer write. Age alone never
      // permits releasing a legacy checkout or a writer past this boundary.
      const claimed = await collection.updateOne(
        {
          ...drawer,
          checkout_locks: {
            $elemMatch: {
              attempt,
              phase: 'prepared',
              started: { $lte: new Date(Date.now() - PARKED_TIMEOUT_MS) },
            },
          },
        },
        { $set: { 'checkout_locks.$.phase': 'releasing' }, $currentDate: { updated_date: true } }
      );
      if (!claimed.modifiedCount) return;
    }
    const lines = lock.rollback;
    const marker = { attempt, lines: lines.map(({ id, forward }) => ({ id, forward })) };
    if (lines.length)
      await require('../services/parked-sale-stock').finish(
        await BaseModel.getDb(),
        scope,
        {
          lines,
          audit: { register: true, document: session._id, attempt, checkoutRelease: true },
        },
        true
      );
    const result = await collection.updateOne(
      { ...drawer, checkout_locks: { $elemMatch: { attempt, phase: 'releasing' } } },
      {
        $pull: { checkout_locks: { attempt } },
        $push: {
          ...(lines.length ? { parked_stock_cleanup: marker } : {}),
          checkout_recoveries: {
            attempt,
            sale: lock.sale,
            actor,
            at: new Date(),
            reason: 'before-insert',
          },
        },
        $inc: { payment_correction_revision: 1 },
        $currentDate: { updated_date: true },
      }
    );
    if (result.modifiedCount && lines.length) await this.clearParkedReceipts(session, marker);
  }

  async reserveCheckout({
    registerId,
    branchId,
    licenseId,
    userId,
    deviceId,
    sale,
    entry,
    reservedStock,
  }) {
    const collection = await this.model.getCollection('cashregister');
    const session = { _id: new ObjectId(registerId), branch_id: branchId, license: licenseId };
    if (!(await this.canStartPayment(registerId, branchId, licenseId, userId, deviceId)))
      return null;
    const lock = { sale, entry, started: new Date(), attempt: new ObjectId() };
    if (reservedStock) {
      lock.phase = 'prepared';
      lock.rollback = reservedStock.map(({ itemId, quantity }) => {
        const milli = Math.round(quantity * 1000);
        if (!Number.isSafeInteger(milli) || milli <= 0 || milli / 1000 !== quantity)
          throw new Error('Invalid stock quantity.');
        return { id: new ObjectId(itemId), milli, forward: new ObjectId() };
      });
    }
    const ids = [sale, String(sale)];
    let result;
    try {
      result = await collection.updateOne(
        {
          ...session,
          ...localRegister,
          register_status: REGISTER_STATUS.OPENED,
          current_user_id: userId,
          lock_device_id: String(deviceId || 'unknown'),
          'checkout_locks.sale': { $nin: ids },
          'register_sales.sales_id': { $nin: ids },
          'register_sales.sale_id': { $nin: ids },
        },
        { $currentDate: { updated_date: true }, $push: { checkout_locks: lock } }
      );
    } catch (error) {
      // A prepared lock can arrive after the connection fails. Only its
      // recovery path may compensate the same stock.
      if (reservedStock) error.checkoutUncertain = true;
      throw error;
    }
    if (!result.matchedCount) return null;
    let attempted = false;
    const beginInsert = async () => {
      if (attempted) return false;
      attempted = true;
      const drawer = {
        ...session,
        ...localRegister,
        register_status: REGISTER_STATUS.OPENED,
        current_user_id: userId,
        lock_device_id: String(deviceId || 'unknown'),
      };
      const match = (phase) => ({
        ...drawer,
        checkout_locks: { $elemMatch: { attempt: lock.attempt, phase } },
      });
      try {
        const claim = await collection.updateOne(match('prepared'), {
          $set: { 'checkout_locks.$.phase': 'writing' },
          $currentDate: { updated_date: true },
        });
        return claim.modifiedCount === 1;
      } catch {
        // Only this invocation could have moved this attempt to writing.
        // Verify a lost reply on the primary before permitting an insert.
        return Boolean(
          await collection.findOne(match('writing'), {
            projection: { _id: 1 },
            readPreference: 'primary',
          })
        );
      }
    };
    return {
      beginInsert: reservedStock ? beginInsert : undefined,
      finish: (number) => this.finishCheckout(session, lock, number),
      cancel: () => this.finishCheckout(session, lock, null),
    };
  }

  async finishCheckout(session, lock, number) {
    const collection = await this.model.getCollection('cashregister');
    const update = { $pull: { checkout_locks: { attempt: lock.attempt } } };
    if (number !== null) {
      update.$push = { register_sales: { ...lock.entry, sales_id: lock.sale, sale_no: number } };
    }
    // The unique attempt disappears in the same write that publishes the tender.
    // A recovery reader and the original writer can race safely.
    return collection.updateOne(
      {
        _id: session._id,
        license: session.license,
        branch_id: session.branch_id,
        ...localRegister,
        register_status: REGISTER_STATUS.OPENED,
        checkout_locks: {
          $elemMatch: { attempt: lock.attempt, phase: { $nin: ['prepared', 'releasing'] } },
        },
      },
      { ...update, $currentDate: { updated_date: true } }
    );
  }

  async addSaleRegisterEntry({ registerId, licenseId, registerData }) {
    try {
      const collection = await this.model.getCollection('cashregister');
      const _id = new ObjectId(registerId);

      const id = registerData.sales_id || registerData.sale_id;
      const ids = id && ObjectId.isValid(id) ? [new ObjectId(id), String(id)] : [id];
      const result = await collection.updateOne(
        {
          _id,
          license: licenseId,
          branch_id: new ObjectId(String(this.model.branchId || BaseModel.currentBranch)),
          ...localRegister,
          register_status: REGISTER_STATUS.OPENED,
          ...(id
            ? { 'register_sales.sales_id': { $nin: ids }, 'register_sales.sale_id': { $nin: ids } }
            : {}),
        },
        { $currentDate: { updated_date: true }, $push: { register_sales: registerData } }
      );
      if (!result.matchedCount)
        return { status: false, message: ERROR_MESSAGES.REGISTER_NOT_OPENED };

      return {
        status: true,
        data: null,
        message: SUCCESS_MESSAGES.CHANGES_RETRIEVED,
      };
    } catch (error) {
      console.error('Error in RegisterRepository.addSaleRegisterEntry:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async updateSaleRegisterEntry({ saleId, licenseId, registerData, registerId, branchId }) {
    try {
      const collection = await this.model.getCollection('cashregister');
      const saleObjectId = new ObjectId(saleId);

      const ids = [saleObjectId, String(saleObjectId)];
      const updated = await collection.updateOne(
        {
          license: licenseId,
          ...(registerId ? { _id: new ObjectId(registerId) } : {}),
          ...(branchId ? { branch_id: branchId } : {}),
          ...localRegister,
          register_status: REGISTER_STATUS.OPENED,
          register_sales: {
            $elemMatch: { $or: [{ sales_id: { $in: ids } }, { sale_id: { $in: ids } }] },
          },
        },
        {
          $currentDate: { updated_date: true },
          $set: {
            'register_sales.$.sales_id': saleObjectId,
            'register_sales.$.date': registerData.date,
            'register_sales.$.register_amount': registerData.register_amount,
            'register_sales.$.register_discount': registerData.register_discount,
            'register_sales.$.register_tax': registerData.register_tax,
            'register_sales.$.register_paymentmode': registerData.register_paymentmode,
            'register_sales.$.multi_payment': registerData.multi_payment || [],
          },
          $inc: { payment_correction_revision: 1 },
        }
      );
      if (updated.matchedCount === 0)
        return { status: false, message: 'No matching sale in this open register.' };

      return {
        status: true,
        data: null,
        message: SUCCESS_MESSAGES.CHANGES_RETRIEVED,
      };
    } catch (error) {
      console.error('Error in RegisterRepository.updateSaleRegisterEntry:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }
}

module.exports = RegisterRepository;
