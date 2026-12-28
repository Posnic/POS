const registerLinkId = require('../utils/register-link');
const { localRegister, isReplica } = require('../utils/register-authority');
const accountAuthority = require('../utils/account-authority');
const RegisterModel = require('../models/register.model');
const BaseModel = require('../models/base.model');
const baseRepository = require('../repositories/base.repository');
const { ObjectId } = require('mongodb');
const { formatRegisterDate } = require('../helpers/registers.helper');
const {
  ERROR_MESSAGES,
  SUCCESS_MESSAGES,
  REGISTER_STATUS,
} = require('../constants/registers.constants');

const CHECKOUT_TIMEOUT_MS = 120000;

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

  async drawerEnabled(branchId, license, registerId) {
    const branches = await this.model.getCollection('branches');
    const branch = await branches.findOne(
      { _id: branchId, license },
      { projection: { register: 1, cash_register_enable: 1 } }
    );
    if (!branch || branch.cash_register_enable === false) return false;
    // Older outlets can predate the register list. An explicit list is authoritative.
    return (
      branch.register == null ||
      (Array.isArray(branch.register) &&
        branch.register.some(
          (row) => String(row?.register_id || row?.id || row?._id) === String(registerId)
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

  async registerReportPage(data = {}, options = {}) {
    try {
      const baseModel = new BaseModel('registers');

      const fromDate = baseModel.startingDate(
        data.starting_date,
        BaseModel.currentTimeZone || 'Asia/Kolkata'
      );
      const toDate = baseModel.endingDate(
        data.ending_date,
        BaseModel.currentTimeZone || 'Asia/Kolkata'
      );

      const filters = [];

      console.log('registerReportPage - Input data:', data);

      // Add register ID filter if provided (using register_id field)
      if (data.register_id && ObjectId.isValid(data.register_id)) {
        filters.push({ register_id: new ObjectId(data.register_id) });
        console.log('Added register_id filter:', data.register_id);
      }

      // Add date filter
      const dateFilter = {
        $or: [
          {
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
      console.log('Date range:', { fromDate, toDate });

      // Add license filter only (don't filter by branch - show all branches)
      if (BaseModel.license) {
        const licenseId = ObjectId.isValid(BaseModel.license)
          ? new ObjectId(BaseModel.license)
          : BaseModel.license;
        filters.push({ license: licenseId });
        console.log('Added license filter:', licenseId);
      }

      console.log('Final filters:', filters);

      const limit = parseInt(options.limit, 10) > 0 ? parseInt(options.limit, 10) : 5;
      const page = parseInt(options.page, 10) > 0 ? parseInt(options.page, 10) : 1;
      const skip = Math.max(0, (page - 1) * limit);

      const collection = await baseModel.getCollection('cashregister');

      // First, let's check what registers exist without filters
      const allRegisters = await collection.find({}).toArray();

      // Get total count with filters
      const totalCount = await collection.countDocuments({
        $and: filters,
      });
      console.log('Total count with filters:', totalCount);

      // Get register data
      const registers = await collection
        .find({ $and: filters })
        .sort({ register_opendate: -1 })
        .skip(skip)
        .limit(limit)
        .toArray();

      console.log('Found registers:', registers.length);
      if (registers.length > 0) {
        console.log('First register:', registers[0]);
      }

      const list = registers.map((register) => {
        // Calculate register_amount from register_sales dynamically
        let calculatedRegisterAmount = 0;

        if (register.register_sales && Array.isArray(register.register_sales)) {
          register.register_sales.forEach((sale, index) => {
            // Only use register_amount (it already includes returns)
            const saleAmount = parseFloat(sale.register_amount || 0);

            calculatedRegisterAmount += saleAmount;
          });
        }

        // Add opening float to the calculated amount
        calculatedRegisterAmount += parseFloat(register.opening_float || 0);

        // Add cash in amounts
        calculatedRegisterAmount += parseFloat(register.cashin_amount || 0);

        // Subtract cash out amounts
        calculatedRegisterAmount -= parseFloat(register.cashout_amount || 0);

        // Format dates
        const openDate = register.register_opendate
          ? new Date(register.register_opendate)
              .toLocaleDateString('en-US', {
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
              })
              .replace(/\//g, '/') +
            ' ' +
            new Date(register.register_opendate)
              .toLocaleTimeString('en-US', {
                hour: '2-digit',
                minute: '2-digit',
                hour12: true,
              })
              .toLowerCase()
              .replace(' ', ' ')
          : '';

        const closeDate = register.register_closedate
          ? new Date(register.register_closedate)
              .toLocaleDateString('en-US', {
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
              })
              .replace(/\//g, '/') +
            ' ' +
            new Date(register.register_closedate)
              .toLocaleTimeString('en-US', {
                hour: '2-digit',
                minute: '2-digit',
                hour12: true,
              })
              .toLowerCase()
              .replace(' ', ' ')
          : '';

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
          cashin_amount: register.cashin_amount || 0,
          cashout_amount: register.cashout_amount || 0,
          // Use dynamically calculated register_amount
          register_amount: parseFloat(calculatedRegisterAmount.toFixed(2)),
          countedAmount: register.countedAmount || [],
        };
      });

      // Calculate payment data from register sales
      const paymentData = [];
      if (registers.length > 0) {
        // Aggregate payment data from all registers
        const paymentTotals = {};

        registers.forEach((register) => {
          if (register.register_sales && Array.isArray(register.register_sales)) {
            register.register_sales.forEach((sale) => {
              const paymentMode = sale.payment_mode || 'Cash';
              if (!paymentTotals[paymentMode]) {
                paymentTotals[paymentMode] = {
                  sale_total: 0,
                  return_total: 0,
                  count: 0,
                };
              }
              paymentTotals[paymentMode].sale_total += sale.grand_total || 0;
              paymentTotals[paymentMode].return_total += sale.return_total || 0;
              paymentTotals[paymentMode].count += 1;
            });
          }
        });

        // Convert to array format
        Object.keys(paymentTotals).forEach((mode) => {
          paymentData.push({
            payment_mode: mode,
            sale_total: parseFloat(paymentTotals[mode].sale_total.toFixed(2)),
            return_total: parseFloat(paymentTotals[mode].return_total.toFixed(2)),
            count: paymentTotals[mode].count,
          });
        });
      }

      // If no payment data, provide default
      if (paymentData.length === 0 && list.length > 0) {
        paymentData.push({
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
        starting_date: startingDate ? formatRegisterDate(startingDate) : null,
        ending_date: endingDate ? formatRegisterDate(endingDate) : null,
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
      if (!(await this.drawerEnabled(branchIdToSave, licenseToSave, registerId)))
        return { status: false, statusCode: 403, message: ERROR_MESSAGES.UNAUTHORIZED };

      if (document) {
        const ownerId = document.current_user_id ? String(document.current_user_id) : '';
        const requesterId = currentUserIdToSave ? String(currentUserIdToSave) : '';
        // A DIFFERENT user is locked out. The SAME user always resumes: web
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
            ...(moved
              ? {
                  'checkout_locks.0': { $exists: false },
                  'parked_checkout_locks.0': { $exists: false },
                }
              : {}),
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

      const registerCollectionData = {
        register_name: (data.register_name || '').trim(),
        register_id: registerId,
        date: new Date(),
        branch_id: branchIdToSave,
        branch_name: this.model.branchName || BaseModel.currentBranchName || '',
        opening_float: parseFloat(data.opening_float) || 0,
        register_status: REGISTER_STATUS.OPENED,
        register_opendate: new Date(),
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
      console.error('Error in registeraddInsert:', error);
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

      if (data.opening_float !== undefined) {
        const opening = parseFloat(data.opening_float);
        if (!Number.isNaN(opening)) {
          updateFields.opening_float = opening;
        }
      }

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

  drawerFilter(id, device) {
    const branch = this.model.branchId || BaseModel.currentBranch;
    const license = this.model.licenseId || BaseModel.license;
    return {
      _id: new ObjectId(id),
      ...localRegister,
      register_status: REGISTER_STATUS.OPENED,
      current_user_id: this.model.user?._id || BaseModel.loggedUser,
      lock_device_id: String(device || 'unknown'),
      ...(branch && { branch_id: new ObjectId(branch) }),
      ...(license && { license: new ObjectId(license) }),
    };
  }

  journalSnapshot(row, fields) {
    const match = {};
    for (const field of fields)
      match[field] = row[field] === undefined ? { $exists: false } : { $eq: row[field] };
    return match;
  }

  async registerInOutDetail(data) {
    try {
      const collection = await this.model.getCollection('cashregister');

      const filter = this.drawerFilter(data.cash_register_id, data.lock_device_id);
      const conflict = {
        status: false,
        statusCode: 409,
        message: ERROR_MESSAGES.REGISTER_SESSION_LOCKED,
      };
      const key = data.movement_id ?? String(new ObjectId());
      const incoming = Number(data.in_amount ?? 0);
      const outgoing = Number(data.out_amount ?? 0);
      if (
        typeof key !== 'string' ||
        !/^[a-z0-9-]{12,64}$/i.test(key) ||
        !Number.isFinite(incoming + outgoing) ||
        incoming < 0 ||
        outgoing < 0 ||
        (!incoming && !outgoing) ||
        [data.in_amount, data.out_amount].some(
          (n) => n != null && typeof n !== 'string' && typeof n !== 'number'
        )
      )
        return { status: false, statusCode: 400, message: ERROR_MESSAGES.NOT_VALID_INPUT };

      const cashInOutCollectionData = {
        movement_id: key,
        actor_id: filter.current_user_id,
        recorded_at: new Date(),
        cashin_amount: incoming,
        cashout_amount: outgoing,
        cashin_description: (data.in_description || '').trim(),
        cashout_description: (data.out_description || '').trim(),
      };
      const replay = (row) => {
        const prior = row?.cashInOutDetail?.find((item) => item?.movement_id === key);
        if (!prior) return null;
        if (
          ['cashin_amount', 'cashout_amount', 'cashin_description', 'cashout_description'].some(
            (field) => prior[field] !== cashInOutCollectionData[field]
          )
        )
          return conflict;
        return {
          status: true,
          duplicate: true,
          data: prior,
          message: SUCCESS_MESSAGES.REGISTER_CASHDETAIL_UPDATED,
        };
      };
      const row = await collection.findOne(filter);
      if (!row) return conflict;
      const previous = replay(row);
      if (previous) return previous;
      if (outgoing && outgoing > this._expectedCashAtClose(row) + incoming)
        return {
          status: false,
          statusCode: 409,
          message: 'The cash till does not have enough funds.',
        };

      const result = await collection.updateOne(
        {
          ...filter,
          ...this.journalSnapshot(row, ['cashInOutDetail', 'register_sales', 'opening_float']),
        },
        {
          $push: { cashInOutDetail: cashInOutCollectionData },
          $currentDate: { updated_date: true },
        }
      );
      if (!result.matchedCount) return replay(await collection.findOne(filter)) || conflict;

      return {
        status: true,
        data: cashInOutCollectionData,
        message: SUCCESS_MESSAGES.REGISTER_CASHDETAIL_UPDATED,
      };
    } catch (error) {
      console.error('Error in registerInOutDetail:', error);
      return {
        status: false,
        data: '',
        message: error.message,
      };
    }
  }

  async deleteCashInOut(data) {
    try {
      const collection = await this.model.getCollection('cashregister');

      const filter = this.drawerFilter(data.register_id, data.lock_device_id);
      const row = await collection.findOne(filter);
      const index = Number(data.index);
      const entries = row?.cashInOutDetail;
      const conflict = {
        status: false,
        statusCode: 409,
        message: ERROR_MESSAGES.REGISTER_SESSION_LOCKED,
      };
      if (!Number.isInteger(index) || !entries?.[index]) return conflict;
      const result = await collection.updateOne(
        { ...filter, cashInOutDetail: { $eq: entries } },
        {
          $set: { cashInOutDetail: entries.filter((_, i) => i !== index) },
          $currentDate: { updated_date: true },
        }
      );
      if (!result.matchedCount) return conflict;

      return {
        status: true,
        data: {},
        message: SUCCESS_MESSAGES.REGISTER_CASH_ENTRY_DELETED,
      };
    } catch (error) {
      console.error('Error in deleteCashInOut:', error);
      return {
        status: false,
        data: '',
        message: error.message,
      };
    }
  }

  /*
   * Expected CASH in the drawer for a session document, by the one agreed
   * formula: opening float + cash takings (single-mode cash sales and the
   * cash slice of multi-payments) + Σ cash-in − Σ cash-out. Mirrors the tally
   * cashRegisterOpenManualModel shows live.
   */
  _expectedCashAtClose(document) {
    let cashSales = 0;
    for (const regSale of document.register_sales || []) {
      let multiPayment = regSale.multi_payment;
      if (typeof multiPayment === 'string') {
        try {
          multiPayment = JSON.parse(multiPayment);
        } catch (e) {
          multiPayment = {};
        }
      }
      if (
        multiPayment &&
        typeof multiPayment === 'object' &&
        Object.keys(multiPayment).length > 0
      ) {
        for (const [method, amount] of Object.entries(multiPayment)) {
          if (String(method).toLowerCase() === 'cash') cashSales += parseFloat(amount) || 0;
        }
      } else if (String(regSale.register_paymentmode || '').toLowerCase() === 'cash') {
        cashSales += parseFloat(regSale.register_amount) || 0;
      }
    }
    let cashIn = 0;
    let cashOut = 0;
    for (const entry of document.cashInOutDetail || []) {
      cashIn += parseFloat(entry.cashin_amount) || 0;
      cashOut += parseFloat(entry.cashout_amount) || 0;
    }
    const openingFloat = parseFloat(document.opening_float) || 0;
    return Math.round((openingFloat + cashSales + cashIn - cashOut) * 100) / 100;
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

      let correctionRevision, checkoutRevision, journal;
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
      const role = String(
        data.request_user_role || this.model.user?.usertype || this.model.user?.role || ''
      ).toLowerCase();
      const managerOverride = accountAuthority.managerType(role);

      // The same cashier and device must own both recovery and close.
      const ownership = managerOverride
        ? {}
        : {
            current_user_id: currentUserId,
            lock_device_id: String(data.lock_device_id || 'unknown'),
          };
      // Persist the close numbers so they are immutable: expected cash by the
      // agreed formula, the counted Cash amount (entered on the register
      // screen before closing), and the over/short. A blind close (nothing
      // counted) stores the expectation with counted/over_short null. The
      // close must use the same tender revision that was read here.
      try {
        const session = await collection.findOne({
          _id: cashRegisterRowId,
          branch_id: branchIdToMatch,
          license: licenseToMatch,
          ...localRegister,
          ...ownership,
          register_status: REGISTER_STATUS.OPENED,
        });
        if (!session)
          return {
            status: false,
            statusCode: 409,
            message: ERROR_MESSAGES.REGISTER_SESSION_LOCKED,
          };
        if (session.payment_correction_locks?.length)
          return {
            status: false,
            message: 'Finish the pending payment correction before closing this register.',
          };
        for (const marker of session.parked_stock_cleanup || [])
          await this.clearParkedReceipts(session, marker);
        checkoutRevision = session.checkout_revision;
        if (session.parked_checkout_locks?.length) {
          for (const lock of session.parked_checkout_locks)
            await this.recoverParkedCheckout(session, lock);
          return {
            status: false,
            message: 'Check the parked payment and refresh the register totals before closing.',
          };
        }
        if (session.checkout_locks?.length) {
          const sales = await this.model.getCollection('sales');
          for (const lock of session.checkout_locks) {
            const bill = await sales.findOne(
              {
                _id: lock.sale,
                branch_id: session.branch_id,
                license: session.license,
                cashregister_id: String(session._id),
              },
              { projection: { sales_id: 1 } }
            );
            if (lock.phase === 'prepared' || lock.phase === 'releasing') {
              if (!bill)
                await this.releaseUnstartedCheckout(session, lock, currentUserId, ownership);
            } else if (bill?.sales_id)
              await this.finishCheckout(session, lock, bill.sales_id, ownership);
          }
          // No document is not proof of cancellation. A delayed insert can
          // still commit. Re-read totals even if recovery just succeeded.
          return {
            status: false,
            statusCode: 409,
            message: 'Check pending sales and refresh the register before closing.',
          };
        }
        correctionRevision = session.payment_correction_revision;
        journal = this.journalSnapshot(session, [
          'cashInOutDetail',
          'countedAmount',
          'register_sales',
        ]);
        const expected = this._expectedCashAtClose(session);
        const countedEntry = (session.countedAmount || []).find(
          (c) => String(c.paymenttype || '').toLowerCase() === 'cash'
        );
        const counted = countedEntry ? parseFloat(countedEntry.value) || 0 : null;
        registerCollectionData.closing_expected = expected;
        registerCollectionData.closing_counted = counted;
        registerCollectionData.over_short =
          counted === null ? null : Math.round((counted - expected) * 100) / 100;
      } catch (varianceErr) {
        console.error('close variance not persisted:', varianceErr.message);
        return {
          status: false,
          statusCode: 409,
          message: 'Refresh the register and verify totals before closing.',
        };
      }

      const updateResult = await collection.updateOne(
        {
          _id: cashRegisterRowId,
          branch_id: branchIdToMatch,
          license: licenseToMatch,
          ...localRegister,
          register_status: REGISTER_STATUS.OPENED,
          'checkout_locks.0': { $exists: false },
          'parked_checkout_locks.0': { $exists: false },
          checkout_revision: checkoutRevision === undefined ? { $exists: false } : checkoutRevision,
          'payment_correction_locks.0': { $exists: false },
          payment_correction_revision:
            correctionRevision === undefined ? { $exists: false } : correctionRevision,
          ...ownership,
          ...journal,
        },
        { $set: registerCollectionData, $currentDate: { updated_date: true } }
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
      // The overview and resume path select the OPEN shift, not whichever
      // historical shift sorts last by date (a corrected clock/import can reorder it).
      const filter = {
        register_id: new ObjectId(id),
        register_status: REGISTER_STATUS.OPENED,
      };
      const branchId = this.model.branchId || BaseModel.currentBranch;
      const licenseId = this.model.licenseId || BaseModel.license;
      if (branchId) filter.branch_id = new ObjectId(String(branchId));
      if (licenseId) filter.license = new ObjectId(String(licenseId));
      const document = await collection.findOne(filter, {
        projection: fields,
        sort: { date: -1 },
      });

      if (!document) {
        throw new Error(ERROR_MESSAGES.DOCUMENT_NOT_FOUND);
      }

      // Check if register is opened - if closed, frontend should show register selection
      if (document.register_status !== REGISTER_STATUS.OPENED) {
        throw new Error(ERROR_MESSAGES.REGISTER_NOT_OPENED);
      }

      // Calculate payment tally dynamically for all payment methods
      const paymentTally = {};

      if (document.register_sales && Array.isArray(document.register_sales)) {
        for (const regSale of document.register_sales) {
          let hasMultiPayment = false;

          if (regSale.multi_payment) {
            let multiPayment = regSale.multi_payment;

            // Parse if string
            if (typeof multiPayment === 'string') {
              try {
                multiPayment = JSON.parse(multiPayment);
              } catch (e) {
                multiPayment = {};
              }
            }

            // Check if multi_payment has any keys (not empty object)
            if (
              typeof multiPayment === 'object' &&
              multiPayment !== null &&
              Object.keys(multiPayment).length > 0
            ) {
              hasMultiPayment = true;
              for (const [method, amount] of Object.entries(multiPayment)) {
                const amt = parseFloat(amount) || 0;
                if (amt > 0) {
                  const methodKey = method.charAt(0).toUpperCase() + method.slice(1).toLowerCase();
                  paymentTally[methodKey] = (paymentTally[methodKey] || 0) + amt;
                }
              }
            }
          }

          // Use single payment mode if no multi_payment
          if (!hasMultiPayment) {
            const paymentMode = regSale.register_paymentmode || '';
            const amount = parseFloat(regSale.register_amount) || 0;

            if (amount > 0 && paymentMode) {
              let methodKey =
                paymentMode.charAt(0).toUpperCase() + paymentMode.slice(1).toLowerCase();
              if (methodKey === 'Creditcard') {
                methodKey = 'Card';
              }
              paymentTally[methodKey] = (paymentTally[methodKey] || 0) + amount;
            }
          }
        }
      }

      // Add cash in/out to Cash expected (PHP lines 246-260)
      let cashInAmount = 0;
      let cashOutAmount = 0;
      if (document.cashInOutDetail && Array.isArray(document.cashInOutDetail)) {
        for (const cashInOut of document.cashInOutDetail) {
          cashInAmount += parseFloat(cashInOut.cashin_amount) || 0;
          cashOutAmount += parseFloat(cashInOut.cashout_amount) || 0;
        }
      }

      const openingFloat = parseFloat(document.opening_float) || 0;
      if (paymentTally['Cash']) {
        paymentTally['Cash'] = openingFloat + paymentTally['Cash'] + cashInAmount - cashOutAmount;
      } else if (openingFloat > 0 || cashInAmount > 0 || cashOutAmount > 0) {
        paymentTally['Cash'] = openingFloat + cashInAmount - cashOutAmount;
      }

      // Round all values
      for (const method in paymentTally) {
        paymentTally[method] = Math.round(paymentTally[method] * 100) / 100;
      }

      const simplifiedDoc = BaseModel.simplifyFields(document);
      simplifiedDoc.paymentTally = paymentTally;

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

      const document = await collection.findOne({ _id: new ObjectId(id) }, { projection: fields });

      if (!document) {
        throw new Error(ERROR_MESSAGES.DOCUMENT_NOT_FOUND);
      }

      return {
        status: true,
        data: BaseModel.simplifyFields(document),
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

  async registerCountedAmount(data) {
    try {
      const collection = await this.model.getCollection('cashregister');
      const filter = this.drawerFilter(data.register_row_Id, data.lock_device_id);
      const paymenttype = data.payment_Type;
      const value = Number(data.countedAmount);
      if (
        typeof paymenttype !== 'string' ||
        !paymenttype.trim() ||
        !Number.isFinite(value) ||
        value < 0
      )
        return { status: false, statusCode: 400, message: ERROR_MESSAGES.NOT_VALID_INPUT };
      const row = await collection.findOne(filter);
      const conflict = {
        status: false,
        statusCode: 409,
        message: ERROR_MESSAGES.REGISTER_SESSION_LOCKED,
      };
      if (!row) return conflict;
      const amounts = row.countedAmount || [];
      const existing = amounts.findIndex(
        (entry) => entry.paymenttype.toLowerCase() === paymenttype.toLowerCase()
      );
      const result = await collection.updateOne(
        { ...filter, ...this.journalSnapshot(row, ['countedAmount']) },
        {
          ...(existing < 0
            ? { $push: { countedAmount: { paymenttype, value } } }
            : { $set: { [`countedAmount.${existing}.value`]: value } }),
          $currentDate: { updated_date: true },
        }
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

      await collection.updateOne(
        { _id: new ObjectId(data.id) },
        { $set: { payment_note: data.note } }
      );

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
      });

      if (!register) {
        return {
          status: false,
          list: [],
          message: ERROR_MESSAGES.REGISTER_NOT_FOUND,
        };
      }

      // Format register details
      const openDate = register.register_opendate
        ? new Date(register.register_opendate)
            .toLocaleDateString('en-US', {
              year: 'numeric',
              month: '2-digit',
              day: '2-digit',
            })
            .replace(/\//g, '/') +
          ' ' +
          new Date(register.register_opendate)
            .toLocaleTimeString('en-US', {
              hour: '2-digit',
              minute: '2-digit',
              hour12: true,
            })
            .toLowerCase()
        : '';

      const closeDate = register.register_closedate
        ? new Date(register.register_closedate)
            .toLocaleDateString('en-US', {
              year: 'numeric',
              month: '2-digit',
              day: '2-digit',
            })
            .replace(/\//g, '/') +
          ' ' +
          new Date(register.register_closedate)
            .toLocaleTimeString('en-US', {
              hour: '2-digit',
              minute: '2-digit',
              hour12: true,
            })
            .toLowerCase()
        : '';

      const details = {
        current_user: register.current_user || '',
        register_name: register.register_name || '',
        branch_name: register.branch_name || '',
        register_status: register.register_status || '',
        register_opendate: openDate,
        register_closedate: closeDate,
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
              { _id: { $in: uniqueObjectIds } },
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
        const saleDate = sale.date
          ? new Date(sale.date)
              .toLocaleDateString('en-US', {
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
              })
              .replace(/\//g, '/') +
            ' ' +
            new Date(sale.date)
              .toLocaleTimeString('en-US', {
                hour: '2-digit',
                minute: '2-digit',
                hour12: true,
              })
              .toLowerCase()
          : '';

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

      // Calculate payment tally - DYNAMIC for all payment types
      const expectedAmounts = {};
      const countedAmounts = {};

      const normalizePaymentMethod = (method) => {
        const normalized = method.toLowerCase().trim();
        if (normalized === 'creditcard' || normalized === 'credit card') return 'card';
        return normalized;
      };

      // Expected amounts from sales
      if (register.register_sales && Array.isArray(register.register_sales)) {
        register.register_sales.forEach((sale, idx) => {
          let hasMultiPayment = false;

          if (sale.multi_payment) {
            let multiPayment = sale.multi_payment;

            if (typeof multiPayment === 'string') {
              try {
                multiPayment = JSON.parse(multiPayment);
              } catch (e) {
                multiPayment = {};
              }
            }

            if (
              typeof multiPayment === 'object' &&
              multiPayment !== null &&
              Object.keys(multiPayment).length > 0
            ) {
              hasMultiPayment = true;

              for (const [method, amount] of Object.entries(multiPayment)) {
                const amt = parseFloat(amount) || 0;
                const methodNormalized = normalizePaymentMethod(method);
                if (amt > 0) {
                  expectedAmounts[methodNormalized] =
                    (expectedAmounts[methodNormalized] || 0) + amt;
                }
              }
            }
          }

          if (!hasMultiPayment) {
            const paymentMode = sale.register_paymentmode || '';
            const amount = parseFloat(sale.register_amount || 0);
            const methodNormalized = normalizePaymentMethod(paymentMode);

            if (amount > 0 && methodNormalized) {
              expectedAmounts[methodNormalized] = (expectedAmounts[methodNormalized] || 0) + amount;
            }
          }
        });
      }

      // Counted amounts from countedAmount array
      if (register.countedAmount && Array.isArray(register.countedAmount)) {
        register.countedAmount.forEach((counted) => {
          const paymentType = counted.paymenttype || '';
          const value = parseFloat(counted.value || 0);
          const methodNormalized = normalizePaymentMethod(paymentType);
          if (value > 0 && methodNormalized) {
            countedAmounts[methodNormalized] = (countedAmounts[methodNormalized] || 0) + value;
          }
        });
      }

      const paymentTally = {};
      const allPaymentMethods = new Set([
        ...Object.keys(expectedAmounts),
        ...Object.keys(countedAmounts),
      ]);

      allPaymentMethods.forEach((method) => {
        const expected = expectedAmounts[method] || 0;
        const counted = countedAmounts[method] || 0;

        if (expected > 0 || counted > 0) {
          paymentTally[`${method}-expected-amount`] = parseFloat(expected.toFixed(2));
          paymentTally[`${method}-counted-amount`] = parseFloat(counted.toFixed(2));
          paymentTally[`${method}-difference-amount`] = parseFloat((expected - counted).toFixed(2));
        }
      });

      return {
        status: true,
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
          { register_opendate: { $gte: new Date(fromDate) } },
          { register_closedate: { $lte: new Date(toDate) } },
          { register_id: new ObjectId(data.register_id) },
          { license: this.model.licenseId || BaseModel.license },
        ],
      };
      // Visibility is a role decision made by the controller (see_all is set
      // server-side, never from the client): managers see every session on
      // this register, a cashier only their own.
      if (!data.see_all) {
        filters.$and.push({
          current_user_id: this.model.loggedUserId || BaseModel.loggedUser,
        });
      }

      // Sales aggregation
      const salesList = await collection
        .aggregate([
          { $unwind: '$register_sales' },
          { $match: filters },
          {
            $group: {
              _id: {
                register_id: '$register_sales.register_id',
                register_paymentmode: '$register_sales.register_paymentmode',
              },
              register_amount: {
                $sum: '$register_sales.register_amount',
              },
              register_return_total: {
                $sum: '$register_sales.registerItems_return_total',
              },
              count: { $sum: 1 },
            },
          },
          { $sort: { register_amount: 1 } },
        ])
        .toArray();

      const tableData = salesList.map((doc) => ({
        payment_mode: doc._id.register_paymentmode,
        sale_total: doc.register_amount,
        return_total: doc.register_return_total,
        count: doc.count,
      }));

      // Cash in/out aggregation
      const cashList = await collection
        .aggregate([
          { $unwind: '$cashInOutDetail' },
          { $match: filters },
          {
            $group: {
              _id: { register_id: '$register_id' },
              cashin_amount: {
                $sum: '$cashInOutDetail.cashin_amount',
              },
              cashout_amount: {
                $sum: '$cashInOutDetail.cashout_amount',
              },
            },
          },
          { $sort: { cashin_amount: 1 } },
        ])
        .toArray();

      const cashData = cashList.map((doc) => ({
        cashin_amount: doc.cashin_amount,
        cashout_amount: doc.cashout_amount,
      }));

      // Common details aggregation
      const commonList = await collection
        .aggregate([
          { $match: filters },
          // Counted cash lives in the countedAmount[] array ({paymenttype, value}),
          // not a top-level `counted_amount` field. Total it per register first
          // (the old `$sum: '$counted_amount'` always resolved to 0), then sum
          // across the matched registers.
          { $addFields: { _counted_total: { $sum: '$countedAmount.value' } } },
          {
            $group: {
              _id: {
                register_id: '$register_id',
                register_name: '$register_name',
                branch_name: '$branch_name',
                current_user: '$current_user',
              },
              counted_amount: { $sum: '$_counted_total' },
              opening_float: { $sum: '$opening_float' },
              mindate: { $first: '$register_opendate' },
              maxdate: { $last: '$register_closedate' },
            },
          },
        ])
        .toArray();

      let commonData = {};
      if (commonList.length > 0) {
        const aggData = commonList[0];
        commonData = {
          opening_float: aggData.opening_float,
          starting_date: formatRegisterDate(aggData.mindate),
          close_date: formatRegisterDate(aggData.maxdate),
          branch_name: aggData._id.branch_name,
          register_name: aggData._id.register_name,
          counted_amount: aggData.counted_amount,
        };
      }

      const responseValue = {
        common_details: commonData,
        cash_details: cashData,
        sale_details: tableData,
      };

      return {
        status: true,
        data: responseValue,
        message: 'success',
      };
    } catch (error) {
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

      // Remove existing denomination for this register
      const pullResult = await collection.updateOne(
        {
          _id: registerId,
          register_status: REGISTER_STATUS.OPENED,
          current_user_id: this.model.user?._id || BaseModel.loggedUser,
          lock_device_id: String(data.lock_device_id || 'unknown'),
        },
        {
          $pull: {
            cashDenomDetail: {
              remove_id: registerId,
            },
          },
        }
      );

      // Convert denomination_values array to object with numeric keys
      // Each denomination should be wrapped in an array for frontend compatibility
      const denomObject = {};
      if (Array.isArray(data.denomination_values)) {
        data.denomination_values.forEach((item, index) => {
          denomObject[index] = [item];
        });
      }

      // Add new denomination data
      const pushData = {
        remove_id: registerId,
        ...denomObject,
      };

      const pushResult = await collection.updateOne(
        {
          _id: registerId,
          register_status: REGISTER_STATUS.OPENED,
          current_user_id: this.model.user?._id || BaseModel.loggedUser,
          lock_device_id: String(data.lock_device_id || 'unknown'),
        },
        {
          $push: {
            cashDenomDetail: pushData,
          },
        }
      );

      if (!pullResult.matchedCount || !pushResult.matchedCount) {
        return {
          status: false,
          statusCode: 409,
          data: '',
          message: ERROR_MESSAGES.REGISTER_SESSION_LOCKED,
        };
      }

      // Get the updated denomination data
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
        message: 'Cash added successfully',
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

      await collection.updateOne(filter, {
        $pull: {
          cashDenomDetail: {
            remove_id: registerId,
          },
        },
      });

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
    if (registerId) {
      const owner = await this.validateSessionOwner(registerId, userId, deviceId, {
        branchId,
        licenseId,
        acquire: false,
      });
      if (!owner.status || !(await this.drawerEnabled(branchId, licenseId, owner.data.register_id)))
        throw Object.assign(new Error(ERROR_MESSAGES.UNAUTHORIZED), { statusCode: 403 });
    }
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
    const wait = Math.ceil((lock.started.getTime() + CHECKOUT_TIMEOUT_MS - Date.now()) / 1000);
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
    } else if (Date.now() - lock.started.getTime() >= CHECKOUT_TIMEOUT_MS) {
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

  async clearParkedReceipts(session, marker) {
    const scope = { license: session.license, branch_id: session.branch_id };
    const drawers = await this.model.getCollection('cashregister');
    await require('../services/checkout-release').retire(
      await BaseModel.getDb(),
      require('../services/parked-sale-stock').itemScope(scope),
      marker
    );
    await drawers.updateOne(
      { ...scope, ...localRegister, _id: session._id },
      {
        $pull: { parked_stock_cleanup: { attempt: marker.attempt } },
        $currentDate: { updated_date: true },
      }
    );
  }
  async releaseUnstartedCheckout(session, lock, actor, ownership) {
    const collection = await this.model.getCollection('cashregister');
    const scope = { branch_id: session.branch_id, license: session.license };
    const drawer = {
      ...scope,
      ...ownership,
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
              started: { $lte: new Date(Date.now() - CHECKOUT_TIMEOUT_MS) },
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
      await require('../services/checkout-release').restore(
        await BaseModel.getDb(),
        scope,
        drawer,
        attempt,
        lines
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
        $inc: { checkout_revision: 1 },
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
    const owner = await this.validateSessionOwner(registerId, userId, deviceId, {
      branchId,
      licenseId,
      acquire: false,
    });
    if (!owner.status || !(await this.drawerEnabled(branchId, licenseId, owner.data.register_id)))
      return null;
    const lock = { sale, entry, started: new Date(), attempt: new ObjectId() };
    if (reservedStock) {
      lock.phase = 'prepared';
      lock.rollback = reservedStock.map(({ itemId, quantity }) => {
        const milli = Math.round(quantity * 1000);
        if (!Number.isSafeInteger(milli) || milli <= 0 || Math.abs(quantity * 1000 - milli) > 1e-6)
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

  async finishCheckout(session, lock, number, ownership = {}) {
    const collection = await this.model.getCollection('cashregister');
    const update = { $pull: { checkout_locks: { attempt: lock.attempt } } };
    if (number !== null) {
      update.$inc = { checkout_revision: 1 };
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
        ...ownership,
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

      await collection.updateOne(
        { _id, license: licenseId },
        { $push: { register_sales: registerData } }
      );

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

  async updateSaleRegisterEntry({ saleId, licenseId, registerData }) {
    try {
      const collection = await this.model.getCollection('cashregister');
      const saleObjectId = new ObjectId(saleId);

      await collection.updateOne(
        { 'register_sales.sale_id': saleObjectId, license: licenseId },
        {
          $set: {
            'register_sales.$.sales_id': saleObjectId,
            'register_sales.$.date': registerData.date,
            'register_sales.$.register_amount': registerData.register_amount,
            'register_sales.$.register_discount': registerData.register_discount,
            'register_sales.$.register_tax': registerData.register_tax,
            'register_sales.$.register_paymentmode': registerData.register_paymentmode,
            'register_sales.$.multi_payment': registerData.multi_payment || [],
          },
        }
      );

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
