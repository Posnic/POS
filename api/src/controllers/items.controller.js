// src/controllers/items_controller.js
const { moduleAccessAllowed } = require('../utils/access-resolver');
const BaseController = require('./base.controller');
const { currentSecret } = require('../db/tenant-context');
const ItemService = require('../services/item.service');
const { safeJsonParse, formatDate } = require('../utils/helpers');
const { ERROR_MESSAGES, SUCCESS_MESSAGES } = require('../constants/items.constants');
const sessionFilterUtil = require('../utils/session-filter.util');
const { toObjectId } = require('../utils/tenant-context');
const salesChannels = require('../utils/sales-channels');
const { parseFilterParam } = require('../utils/mongo-guard');
const { scanItems } = require('../services/gst-readiness');
const dishIcons = require('../utils/dish-icons');
const { CHANNEL } = require('../utils/sales-channels');
const ai = require('../services/ai.service');
const itemDescription = require('../services/ai-item-description');
const dishFactsDraft = require('../services/ai-dish-facts');
const budget = require('../services/ai-budget');
const voiceMeter = require('../services/voice-meter');

class ItemsController extends BaseController {
  constructor() {
    // Initialise without a legacy Item model; use a lightweight context
    // object for branch/license and delegate all DB access to ItemService.
    super();
    // Preserve the legacy `this.model.*` API without storing tenant data on
    // this singleton controller. BaseModel delegates these properties to the
    // request AsyncLocalStorage context in the running application.
    const BaseModel = require('../models/base.model');
    const legacyContextModel = {};
    Object.defineProperties(legacyContextModel, {
      branchId: {
        get: () => BaseModel.currentBranch,
        set: (value) => {
          BaseModel.currentBranch = value;
        },
      },
      licenseId: {
        get: () => BaseModel.license,
        set: (value) => {
          BaseModel.license = value;
        },
      },
      loggedUserId: {
        get: () => BaseModel.loggedUser,
        set: (value) => {
          BaseModel.loggedUser = value;
        },
      },
      loggedUserName: {
        get: () => BaseModel.loggedUserName,
        set: (value) => {
          BaseModel.loggedUserName = value;
        },
      },
    });
    Object.defineProperty(this, 'model', {
      configurable: false,
      enumerable: true,
      get: () => legacyContextModel,
      // Some legacy callers/tests clear `model`; tenant state must never be
      // replaced with a process-global plain object.
      set: () => {},
    });
    this.service = new ItemService();
  }

  async linkedVariants(req, res) {
    try {
      const context = await this.ensureContext(req);
      const allowed = req.user?.branch_access;
      if (
        !context.branchId ||
        !context.licenseId ||
        !this.checkPermission('item', 'read', req.user) ||
        !this.checkPermission('item', 'write', req.user) ||
        (Array.isArray(allowed) &&
          allowed.length &&
          !allowed.some((b) => String(b.branch_id || b) === String(context.branchId)))
      )
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      const data = await require('../services/linked-variants')(
        this.service.repository,
        req.body || {},
        { ...context, user: req.user }
      );
      return this.success(res, data, 'Linked variants');
    } catch (error) {
      return this.error(res, error.message || 'Check the variant file.', 400);
    }
  }

  async printableMenu(req, res) {
    try {
      if (req.user?.access?.item?.read === false || req.user?.access?.setting?.read === false) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }
      const context = await this.ensureContext(req);
      const allowed = req.user?.branch_access;
      if (
        Array.isArray(allowed) &&
        allowed.length &&
        !allowed.some((b) => String(b.branch_id || b) === String(context.branchId))
      ) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }
      const db = await require('../models/base.model').getDb();
      const data = await require('../services/printable-menu').snapshot(db, context);
      return this.success(res, data, 'Menu loaded');
    } catch (error) {
      return this.error(res, error.message || 'Could not load the printable menu', 400);
    }
  }

  setRequestContext(req) {
    const BaseModel = require('../models/base.model');
    const user = req.user || {};
    const sessionBranch = req.session?.selectedBranchId || req.session?.branch_id;
    const branchAccessEntry = Array.isArray(user.branch_access) ? user.branch_access[0] : null;

    const branchParam =
      req.tenantContext?.branchId ||
      sessionBranch ||
      user.branch_id ||
      user.branchId ||
      user.branch?._id ||
      user.default_branch_id ||
      branchAccessEntry?.branch_id ||
      branchAccessEntry?._id ||
      null;

    const rawBranch = Array.isArray(branchParam) ? branchParam[0] : branchParam;
    const branchId = toObjectId(rawBranch);

    const licenseParam = req.tenantContext?.licenseId || user.license || user.license_id || null;

    const licenseId = toObjectId(licenseParam);
    req.itemContext = {
      branchId,
      branchName: req.tenantContext?.branchName || user.branch_name || '',
      licenseId,
    };
    BaseModel.currentBranch = branchId;
    BaseModel.currentBranchName = req.itemContext.branchName;
    BaseModel.license = licenseId;

    if (user._id) {
      BaseModel.loggedUser = user._id;
      req.itemContext.loggedUserId = user._id;
    }

    if (user.name || user.username || user.email) {
      BaseModel.loggedUserName = user.name || user.username || user.email;
      req.itemContext.loggedUserName = user.name || user.username || user.email;
    }
    return req.itemContext;
  }

  async ensureContext(req) {
    const requestContext = this.setRequestContext(req);

    if (requestContext.branchId && requestContext.licenseId) {
      return requestContext;
    }

    const userBranchId = req.user?.branch_id || req.user?.branchId;
    const currentLicenseId =
      requestContext.licenseId || req.user?.license || req.user?.license_id || null;

    const context = await this.service.resolveBranchContext({
      userBranchId,
      licenseId: currentLicenseId,
      currentBranchId: requestContext.branchId || null,
      currentLicenseId,
    });

    if (context.branchId) {
      requestContext.branchId = toObjectId(context.branchId);
    }
    if (context.licenseId && !requestContext.licenseId) {
      requestContext.licenseId = toObjectId(context.licenseId);
    }
    return requestContext;
  }

  /* Kept for any caller that still wants the lenient shape, but it goes
     through the same guard - a helper that parses client filters must not be
     the one place a code operator can still get through. */
  parseFilters(rawFilters) {
    const guarded = parseFilterParam(rawFilters);
    if (guarded.rejected) return {};
    if (!rawFilters) {
      return {};
    }
    if (typeof rawFilters === 'object' && !Array.isArray(rawFilters)) {
      return rawFilters;
    }
    if (typeof rawFilters === 'string') {
      const parsed = safeJsonParse(rawFilters, null);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed;
      }
      console.warn('Unable to parse filters for items_controller');
      return {};
    }
    return {};
  }

  normalizeBranchesInput(rawBranches) {
    let branches = rawBranches;

    if (branches == null) {
      return [];
    }

    if (typeof branches === 'string' && branches.includes(',')) {
      branches = branches
        .split(',')
        .map((b) => b.trim())
        .filter(Boolean);
    } else if (!Array.isArray(branches)) {
      branches = [branches];
    }

    return branches;
  }

  /**
   * List items with pagination and optional filters
   * GET /items (legacy default endpoint)
   */
  /**
   * The catalogue, seen from one channel.
   *
   * A shop with four hundred lines is not going to open four hundred item
   * pages to decide what goes on Swiggy, so the work is doable from the
   * channel's own side, filtered the way a shop thinks about its catalogue:
   * by category, or by typing part of a name.
   */
  async channelItems(req, res) {
    try {
      const response = await this.service.channelItems({
        channel: req.query.channel,
        categoryId: req.query.category_id,
        search: req.query.search,
      });
      if (response.status === true) return this.success(res, response.data, response.message);
      return this.error(res, response.message, 400);
    } catch (error) {
      return this.error(res, error.message, 500);
    }
  }

  /** Turning a filtered set on or off for that channel in one go. */
  async setChannelForItems(req, res) {
    try {
      const body = req.body || {};
      const response = await this.service.setChannelForItems({
        channel: body.channel,
        itemIds: body.item_ids,
        on: body.on,
      });
      if (response.status === true) return this.success(res, response.data, response.message);
      return this.error(res, response.message, 400);
    } catch (error) {
      return this.error(res, error.message, 500);
    }
  }

  /** The hours one item keeps on one channel. */
  async setChannelHours(req, res) {
    try {
      const body = req.body || {};
      const response = await this.service.setChannelHours({
        itemId: req.params.id,
        channel: body.channel,
        window: body.window,
      });
      if (response.status === true) return this.success(res, response.data, response.message);
      return this.error(res, response.message, 400);
    } catch (error) {
      return this.error(res, error.message, 500);
    }
  }

  async getAll(req, res) {
    try {
      await this.ensureContext(req);

      // Check user access
      const userAccess = req.user?.access?.item?.read;
      if (userAccess === false) {
        return this.sendError(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      const limitParam = parseInt(req.query.limit, 10);
      const pageParam = parseInt(req.query.page, 10);
      const limit = Number.isFinite(limitParam) && limitParam > 0 ? Math.min(limitParam, 100) : 5;
      const page = Number.isFinite(pageParam) && pageParam > 0 ? pageParam : 1;

      /*
       * Preserve existing flexible filter parsing semantics, minus the
       * operators that execute code.
       *
       * app.js strips '$' keys from req.query, but this filter arrives as a
       * JSON STRING - one ordinary-looking value the sanitiser copies across
       * untouched, then parsed back here with its operators intact and spread
       * into a live query. See utils/mongo-guard.js for why the line is drawn
       * at code execution rather than at '$': the real query operators are in
       * use ($ne keeps KOT out of Sales History, $gte/$lte drive date windows)
       * and removing those would un-filter lists rather than harden them.
       */
      const { filters, rejected } = parseFilterParam(req.query.filters);
      if (rejected) {
        return this.sendError(res, `Filter operator "${rejected}" is not allowed`, 400);
      }

      /*
       * Sort, whitelisted (owner: high/low margin, recent, low stock, cost,
       * price). Only these names reach the query; { $margin } is the
       * repository's computed-sort marker, not a Mongo operator.
       */
      const ITEM_SORTS = {
        recent: { updated_date: -1, _id: -1 },
        name: { name: 1 },
        margin_desc: { $margin: -1 },
        margin_asc: { $margin: 1 },
        price_desc: { selling_price: -1, _id: -1 },
        price_asc: { selling_price: 1, _id: -1 },
        cost_desc: { company_price: -1, _id: -1 },
        cost_asc: { company_price: 1, _id: -1 },
        created_desc: { created_date: -1, _id: -1 },
        stock_asc: { available_quantity: 1, _id: -1 },
        stock_desc: { available_quantity: -1, _id: -1 },
      };
      const options = { limit, page, sort: ITEM_SORTS[req.query.sort] || { _id: -1 } };

      // Use the service layer (ItemService → ItemRepository → LegacyItemModel)
      const branchId = this.model?.branchId || null;
      const licenseId = this.model?.licenseId || null;

      const result = await this.service.getAllItems({
        branchId,
        licenseId,
        filters,
        options,
        includeSummary: req.query.include_summary === 'true',
        labelPricing: req.query.label_pricing === 'true',
      });

      if (result.status === true) {
        /*
         * Whether this branch runs a kiosk at all.
         *
         * The Item List carries a Kiosk toggle on every row. On a shop with no
         * kiosk that column is a control that does nothing, taking space from
         * the columns that matter on the page staff use most.
         *
         * Sent from here rather than read from a cached setting: the cache is
         * only written when the Settings page is opened, so a till that never
         * visited Settings would have to guess - and guessing wrong either
         * hides a control a kiosk shop needs or shows one nobody can use.
         */
        // Shape already matches legacy itemPage() result.data
        return this.sendResponse(res, result.data, result.message);
      }

      return this.sendError(res, ERROR_MESSAGES.ITEM_DETAILS_NOT_FOUND, 404, result.data);
    } catch (error) {
      console.error('Error fetching items:', error);
      return this.sendError(res, ERROR_MESSAGES.FAILED_TO_FETCH_ITEMS, 500, error);
    }
  }

  async itemLowStockTable(req, res) {
    try {
      await this.ensureContext(req);

      if (!moduleAccessAllowed(req.user, 'item', 'read')) {
        return this.sendError(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      const limitParam = parseInt(req.query.limit, 10);
      const pageParam = parseInt(req.query.page, 10);
      const limit = Number.isFinite(limitParam) && limitParam > 0 ? Math.min(limitParam, 100) : 5;
      const page = Number.isFinite(pageParam) && pageParam > 0 ? pageParam : 1;

      // The linked Assist report uses the persisted outlet threshold.
      // A cached browser preference must not change its fallback.
      const belowReorderPoint = req.query.reorder === 'below';
      const atReorderPoint = req.query.reorder === 'at';
      const positiveStock = req.query.reorder === 'positive';
      const notificationRaw =
        belowReorderPoint || atReorderPoint || positiveStock
          ? null
          : (req.query.notificationrange ?? req.query.notificationRange);
      const notificationRange =
        notificationRaw !== undefined && notificationRaw !== null
          ? parseInt(notificationRaw, 10)
          : null;

      /* Same string-shaped filter, same guard - the low-stock list spreads it
         into a query exactly as the main list does. */
      const { filters, rejected } = parseFilterParam(req.query.filters);
      if (rejected) {
        return this.sendError(res, `Filter operator "${rejected}" is not allowed`, 400);
      }

      const branchId = this.model?.branchId || null;
      const licenseId = this.model?.licenseId || null;

      const response = await this.service.getLowStockItems(
        {
          branchId,
          notificationRange,
          page,
          limit,
          filters,
        },
        {
          branchId,
          licenseId,
          belowReorderPoint,
          atReorderPoint,
          positiveStock,
        }
      );

      if (response && response.status === true) {
        return this.sendResponse(res, response.data, response.message || 'success');
      }

      return this.sendError(
        res,
        response?.message || ERROR_MESSAGES.FAILED_TO_FETCH_ITEMS,
        500,
        response?.data || null
      );
    } catch (error) {
      console.error('Error in itemLowStockTable:', error);
      return this.sendError(res, ERROR_MESSAGES.FAILED_TO_FETCH_ITEMS, 500, error);
    }
  }

  // PHP: getReceivingItemsAjaxList() - New Purchase item autocomplete
  // Frontend expects a bare { query, suggestions } payload (no type/status
  // wrapper) on success, and a standard { type: 'error', message, data }
  // structure on failure. This mirrors the legacy PHP controller which uses
  // $this->jsonResponse($response) for success.
  /*
   * getReceivingItemsAjaxList was defined twice in this class. A later definition
   * replaces an earlier one, so this first version never ran - the live one is
   * further down this file. Removed rather than merged: merging would change
   * behaviour, and what runs today is the other one.
   */

  /**
   * Create a whole variant family atomically (V1). One request replaces
   * the old one-POST-per-variant flow whose partial failures left half a
   * family behind. Validation and rollback live in the service.
   */
  async createFamily(req, res) {
    try {
      if (req.user?.access?.item?.write === false) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }
      await this.ensureContext(req);
      const result = await this.service.createItemFamily({
        data: req.body || {},
        branchId: this.model?.branchId || null,
        licenseId: this.model?.licenseId || null,
        user: req.user || {},
      });
      if (result && result.status) return this.success(res, result.data, result.message);
      return this.error(
        res,
        result?.message || 'Could not create the family',
        400,
        result?.data || null
      );
    } catch (error) {
      console.error('Error in createFamily:', error);
      return this.error(res, error.message, 500);
    }
  }

  /** The family strip's data: every member of one variant group (V1). */
  async getFamily(req, res) {
    try {
      await this.ensureContext(req);
      if (
        !this.checkPermission('item', 'read', req.user) ||
        !this.model?.branchId ||
        !this.model?.licenseId
      )
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      const result = await this.service.repository.getFamily(req.query.group_id, {
        branchId: this.model.branchId,
        licenseId: this.model?.licenseId || null,
      });
      if (result && result.status) return this.success(res, result.data, result.message);
      return this.error(res, result?.message || 'Could not load the family', 400);
    } catch (error) {
      console.error('Error in getFamily:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: add() - Create new item (POST /items)
   */
  async add(req, res) {
    try {
      await this.ensureContext(req);

      const branchId = this.model?.branchId || null;
      const licenseId = this.model?.licenseId || null;
      const user = req.user || {};

      const result = await this.service.addItem({
        data: req.body || {},
        branchId,
        licenseId,
        user,
      });

      if (result && result.status === true && result.data) {
        // Legacy frontend expects response.data to be the created item
        return this.success(res, result.data, result.message || 'Item created successfully');
      }

      if (result?.status === 'exist') {
        return this.error(
          res,
          result.message || 'This item already exists',
          409,
          result.data || null
        );
      }

      return this.error(
        res,
        result?.message || ERROR_MESSAGES.FAILED_TO_CREATE_ITEM,
        400,
        result?.data || null
      );
    } catch (error) {
      console.error('Error in add:', error);
      return this.error(res, ERROR_MESSAGES.FAILED_TO_CREATE_ITEM, 500, error);
    }
  }

  /**
   * PHP: delete() - Delete items (bulk support)
   * Legacy frontend calls DELETE /items/delete with { data: [ids] }.
   */
  /*
   * delete was defined twice in this class. A later definition
   * replaces an earlier one, so this first version never ran - the live one is
   * further down this file. Removed rather than merged: merging would change
   * behaviour, and what runs today is the other one.
   */

  async getByCategory(req, res) {
    try {
      const { categoryId } = req.params;

      const result = await this.service.getItemsByCategory(categoryId);

      if (result.status === true) {
        // Legacy endpoint expected a bare list, not wrapped object
        return this.sendResponse(res, result.data);
      }

      return this.sendError(
        res,
        ERROR_MESSAGES.FAILED_TO_FETCH_ITEMS_BY_CATEGORY,
        500,
        result.data
      );
    } catch (error) {
      console.error('Error in getByCategory:', error);
      return this.sendError(res, ERROR_MESSAGES.FAILED_TO_FETCH_ITEMS_BY_CATEGORY, 500, error);
    }
  }

  /**
   * PHP: edit() - Update existing item (PUT /items/:id)
   */
  async edit(req, res) {
    try {
      if (!this.checkPermission('item', 'write', req.user))
        return this.error(res, 'Item write permission is required.', 403);
      await this.ensureContext(req);

      const id = req.params.id;
      if (!id) {
        return this.error(res, ERROR_MESSAGES.ITEM_ID_REQUIRED, 400);
      }

      const branchId = this.model?.branchId || null;
      const licenseId = this.model?.licenseId || null;
      const user = req.user || {};

      const result = await this.service.updateItem({
        id,
        data: req.body || {},
        branchId,
        licenseId,
        user,
      });

      if (result && result.status === true && result.data) {
        return this.success(res, result.data, result.message || 'Item updated successfully');
      }

      return this.error(
        res,
        result?.message || ERROR_MESSAGES.FAILED_TO_UPDATE_ITEM,
        result?.status === 'exist' ? 409 : 500,
        result?.data || null
      );
    } catch (error) {
      console.error('Error in edit:', error);
      return this.error(res, ERROR_MESSAGES.FAILED_TO_UPDATE_ITEM, 500, error);
    }
  }

  async instantItemTax(req, res) {
    try {
      await this.ensureContext(req);
      const tax = await require('../services/quick-sale-tax').defaultTax({
        branchId: this.model.branchId,
        licenseId: this.model.licenseId,
      });
      return this.success(res, tax);
    } catch (error) {
      return this.error(res, error.message, 400);
    }
  }

  async instanceItemInsert(req, res) {
    try {
      await this.ensureContext(req);

      const branchId = this.model?.branchId || null;
      const licenseId = this.model?.licenseId || null;
      const user = req.user || {};

      if (!branchId || !licenseId) {
        return this.error(res, ERROR_MESSAGES.BRANCH_LICENSE_REQUIRED, 400);
      }

      const context = {
        branchId,
        licenseId,
        userId: user._id || null,
        userName: user.name || user.username || user.email || null,
      };

      let payload = req.body || {};
      if (req.captainSession || payload.quick_sale_default_tax === true) {
        try {
          payload = await require('../services/quick-sale-tax').applyDefaultTax(payload, context);
        } catch (error) {
          return this.error(res, error.message, 400);
        }
      }

      const result = await this.service.createInstantItem({
        data: payload,
        context: { ...context, quickSaleEntry: true },
      });

      if (result && result.status === true && result.data) {
        // Match legacy PHP response: type: 'success', data: full item doc
        return this.success(res, result.data, result.message || 'success');
      }

      return this.error(
        res,
        result?.message || ERROR_MESSAGES.FAILED_TO_CREATE_ITEM,
        500,
        result?.data || null
      );
    } catch (error) {
      console.error('Error in instanceItemInsert:', error);
      return this.error(res, ERROR_MESSAGES.FAILED_TO_CREATE_ITEM, 500, error);
    }
  }

  /**
   * PHP: deleteInstant()
   * Delete an instant item by id.
   */
  async deleteInstant(req, res) {
    try {
      await this.ensureContext(req);

      const branchId = this.model?.branchId || null;
      const licenseId = this.model?.licenseId || null;

      const context = {
        branchId,
        licenseId,
      };

      const id = (req.body && (req.body.id || req.body._id)) || req.query.id || null;

      if (!id) {
        return this.error(res, ERROR_MESSAGES.ITEM_ID_REQUIRED, 400);
      }

      const result = await this.service.deleteInstantItem({ id, context });

      if (result && result.status === true) {
        // PHP returns: response('success', 'success', deletedCount, 200)
        return this.success(res, result.data, result.message || 'success');
      }

      return this.error(
        res,
        result?.message || ERROR_MESSAGES.FAILED_TO_DELETE_INSTANT_ITEM,
        500,
        result?.data || null
      );
    } catch (error) {
      console.error('Error in deleteInstant:', error);
      return this.error(res, ERROR_MESSAGES.FAILED_TO_DELETE_INSTANT_ITEM, 500, error);
    }
  }

  async updateKioskStatus(req, res) {
    try {
      const { id, status } = req.body;
      const response = await this.service.updateKioskStatus(id, status);
      if (response.status === true) {
        return this.success(res, response.data, response.message);
      }

      return this.error(res, response.message, 404, response.data);
    } catch (error) {
      console.error('Error in updateKioskStatus:', error);
      return this.error(res, error.message, 500);
    }
  }

  async bulkUpdateKioskStatus(req, res) {
    try {
      const items = req.body.items || [];
      const status = req.body.status || false;

      if (!Array.isArray(items) || items.length === 0) {
        return this.error(res, ERROR_MESSAGES.NO_ITEMS_TO_BULK_UPDATE, 400);
      }

      const results = [];
      for (const itemId of items) {
        try {
          const response = await this.service.updateKioskStatus(itemId, status);
          results.push({ id: itemId, success: response.status === true });
        } catch (e) {
          results.push({ id: itemId, success: false, error: e.message });
        }
      }

      return this.success(res, results, 'Bulk update completed');
    } catch (error) {
      console.error('Error in bulkUpdateKioskStatus:', error);
      return this.error(res, error.message, 500);
    }
  }

  async getItemsByCategoryId(req, res) {
    try {
      await this.ensureContext(req);
      const categoryId = req.query.category_id;

      if (!categoryId) {
        return this.error(res, ERROR_MESSAGES.CATEGORY_ID_REQUIRED, 400);
      }

      const response = await this.service.getItemsByCategoryId(categoryId, {
        branchId: this.model?.branchId || null,
        licenseId: this.model?.licenseId || null,
      });
      if (response.status === true) {
        return this.success(res, response.data, response.message);
      }

      return this.error(res, response.message, 404, response.data);
    } catch (error) {
      console.error('Error in getItemsByCategoryId:', error);
      return this.error(res, error.message, 500);
    }
  }

  async getOne(req, res) {
    try {
      await this.ensureContext(req);

      const id = req.params.id || req.query.id;
      if (!id) {
        return this.error(res, ERROR_MESSAGES.ITEM_ID_REQUIRED, 400);
      }

      const licenseId = this.model?.licenseId || req.user?.license || req.user?.license_id || null;

      const result = await this.service.getItemById(id, {
        branchId: this.model?.branchId || null,
        licenseId,
      });

      if (result && result.status === true && result.data) {
        if (req.query.label_pricing === 'true') {
          result.data = (
            await this.service.withLabelPricing([result.data], this.model.branchId)
          )[0];
        }
        return this.success(res, result.data, result.message || 'success');
      }

      return this.error(res, ERROR_MESSAGES.ITEM_DETAILS_NOT_FOUND, 404, result?.data || null);
    } catch (error) {
      console.error('Error in getOne:', error);
      return this.error(res, ERROR_MESSAGES.FAILED_TO_LOAD_ITEM, 500, error);
    }
  }

  async getItemDetails(req, res) {
    try {
      await this.ensureContext(req);

      const id = req.query.id;
      if (!id) {
        return this.error(res, ERROR_MESSAGES.ITEM_ID_REQUIRED, 400);
      }

      const licenseId = this.model?.licenseId || req.user?.license || req.user?.license_id || null;

      const result = await this.service.getItemById(id, {
        branchId: this.model?.branchId || null,
        licenseId,
      });

      if (result && result.status === true && result.data) {
        return this.success(res, result.data, result.message || 'success');
      }

      return this.error(res, ERROR_MESSAGES.ITEM_DETAILS_NOT_FOUND, 404, result?.data || null);
    } catch (error) {
      console.error('Error in getItemDetails:', error);
      return this.error(res, ERROR_MESSAGES.FAILED_TO_LOAD_ITEM, 500, error);
    }
  }

  async itemSearchTable(req, res) {
    try {
      await this.ensureContext(req);
      // Match the existing Catalog Display plan toggle. Legacy sessions may omit it.
      if (req.user?.access?.plan?.read === false)
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);

      const limit = parseInt(req.query.limit) > 0 ? parseInt(req.query.limit) : 52;
      const page = parseInt(req.query.page) > 0 ? parseInt(req.query.page) : 1;
      const options = { limit, page };
      const filter = req.query.filter || '';
      const startingPrice = req.query.starting_price;
      const endingPrice = req.query.ending_price;

      const response = await this.service.itemSearchPage(
        {
          startingPrice,
          endingPrice,
          itemId: req.query.item_id,
          search: typeof req.query.search === 'string' ? req.query.search.trim() : '',
          includeCurrency: req.query.includeCurrency === 'true',
          displayPrices: req.query.display_prices === 'true',
          filterValue: filter,
          options,
        },
        {
          branchId: this.model?.branchId || null,
          licenseId: this.model?.licenseId || null,
        }
      );

      if (response.status === true) {
        return this.success(res, response, 'Get Successfully');
      }

      return this.error(res, ERROR_MESSAGES.ITEM_DETAILS_NOT_FOUND, 404, response);
    } catch (error) {
      console.error('Error in itemSearchTable:', error);
      return this.error(res, error.message, 500);
    }
  }

  async onlineSalesItemsAjaxLists(req, res) {
    try {
      await this.ensureContext(req);

      const limitParam = parseInt(req.query.limit, 10);
      const limit = Number.isFinite(limitParam) && limitParam > 0 ? limitParam : 100;

      const response = await this.service.getOnlineSalesItems(
        {
          limit: Math.min(limit, 500),
          offset: Math.max(0, parseInt(req.query.offset, 10) || 0),
          tilePage: req.query.tile_page === 'true',
          categoryId: req.query.category_id,
        },
        {
          branchId: this.model?.branchId || null,
          licenseId: this.model?.licenseId || null,
        }
      );

      if (response && response.status === true) {
        return this.success(
          res,
          req.query.paginate === 'true'
            ? { items: response.data, next_offset: response.next_offset }
            : response.data,
          response.message || 'success'
        );
      }

      return this.error(res, ERROR_MESSAGES.ITEM_DETAILS_NOT_FOUND, 404, response?.data || null);
    } catch (error) {
      console.error('Error in onlineSalesItemsAjaxLists:', error);
      return this.error(res, error.message, 500);
    }
  }

  async getOnlineItemsAjaxList(req, res) {
    try {
      await this.ensureContext(req);

      const query = req.query.query || '';
      const type = req.query.type || 'normal';
      const limitParam = parseInt(req.query.limit, 10);
      const limit = Number.isFinite(limitParam) && limitParam > 0 ? limitParam : 5;

      const response = await this.service.getOnlineItemsAjaxList(
        {
          query,
          type,
          limit,
          ...(req.query.categoryId ? { categoryId: req.query.categoryId } : {}),
        },
        {
          branchId: this.model?.branchId || null,
          licenseId: this.model?.licenseId || null,
        }
      );

      if (response && response.status === true) {
        return res.status(200).json({
          query,
          suggestions: response.data || [],
        });
      }

      return this.error(res, ERROR_MESSAGES.ITEM_NOT_FOUND, 404, response?.data || null);
    } catch (error) {
      console.error('Error in getOnlineItemsAjaxList:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * The menu, for a self-service machine standing in a shop.
   *
   * Kept in the shape it has always answered in, because the machines are
   * already out there and cannot be updated from here. `GET
   * /online-ordering/:storeId/device` is the endpoint to build anything new
   * against; this one is the same query wearing the old names, so there is
   * still a single storefront implementation rather than two that can drift.
   *
   * Guarded by the kiosk key at the route, which is what distinguishes a
   * machine the shop owns from a stranger with a store address.
   */
  async accesskiosk(req, res) {
    try {
      const response = await this.service.storefront({
        storeId: req.body.branch,
        /* The self-service machine's own channel. */
        channel: salesChannels.CHANNEL.KIOSK,
      });

      if (response.status !== true) {
        return this.error(res, response.message, 404, response.data);
      }

      const data = response.data || {};
      return this.success(
        res,
        {
          products: data.products || [],
          kiosk_images: {
            logo: data.store?.logo || '',
            banner: data.store?.banner || '',
            homebanner: data.store?.homebanner || '',
            advertisement: data.store?.advertisement || '',
          },
          money: require('../utils/currency').policy(data.store || {}),
          restaurant_service_v1: true,
          kiosk_payment: data.payment || {},
          kiosk_print: data.print || {},
        },
        response.message
      );
    } catch (error) {
      console.error('Error in accesskiosk:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * What emoji this name suggests, so the item form can show it while it is
   * being typed.
   *
   * The suggestion is a pure function of the name - no database, no branch, no
   * item - which is why it can answer this cheaply on every keystroke the form
   * chooses to send.
   */
  async iconSuggestion(req, res) {
    const name = String(req.query.name || '').slice(0, 200);
    return this.success(res, { name, icon: dishIcons.guess(name) }, 'success');
  }

  /**
   * The menu, for a waiter's phone - the captain app.
   *
   * Kept in the shape it has always answered in, because the handsets are
   * already out there and cannot be updated from here. `GET
   * /online-ordering/:storeId/device` is the endpoint to build anything new
   * against; this is the same query wearing the old names.
   *
   * The branch comes from the body, as it always has, and is honoured only
   * because the route in front of this one has already established that the
   * caller works for the shop. See routes/items.routes.js, and
   * repositories/item.repository.js `_storefrontBranch` for why that
   * distinction is the whole guard.
   *
   * TABLESIDE, not ONLINE. A waiter at a table is not a stranger's phone, and
   * a shop may keep a line off the public storefront while still selling it
   * from the floor.
   */
  /*
   * A WAITER SAYS IT HAS RUN OUT.
   *
   * Behind the ordinary session, like every other write here: a person who is
   * signed in, on a handset the shop gave them. The branch comes from the body
   * because that is what the handset knows about itself, and the repository
   * refuses a dish that is not on that branch's menu.
   */
  async markSoldOut(req, res) {
    try {
      const response = await this.service.markSoldOut({
        itemId: req.body.item || req.body.item_id,
        /* Absent means "it has run out". Only an explicit false puts it back,
           so a body that loses a field cannot quietly restock the kitchen. */
        off: req.body.off === false ? false : true,
        branchId: req.body.branch || req.body.branch_id,
      });

      if (response.status !== true) {
        return this.error(res, response.message, 404, response.data);
      }

      return this.success(res, response.data, response.message);
    } catch (error) {
      console.error('Error in markSoldOut:', error);
      return this.error(res, error.message, 500);
    }
  }

  async accessQr(req, res) {
    try {
      const response = await this.service.storefront({
        branchId: req.body.branch,
        channel: CHANNEL.TABLESIDE,
      });

      if (response.status !== true) {
        return this.error(res, response.message, 404, response.data);
      }

      const data = response.data || {};
      return this.success(
        res,
        {
          products: data.products || [],
          kiosk_images: {
            logo: data.store?.logo || '',
            banner: data.store?.banner || '',
            homebanner: data.store?.homebanner || '',
            advertisement: data.store?.advertisement || '',
          },
          money: require('../utils/currency').policy(data.store || {}),
          restaurant_service_v1: true,
          kiosk_payment: data.payment || {},
          /* The floor plan. The captain app reads this to draw its tables, and
             is the only caller that ever did. */
          tableorders: data.tableorders || [],
          /*
           * Whether this shop does table service at all.
           *
           * An empty floor plan means two different things - a restaurant
           * mid-setup, and a shop that does not seat anybody - and a handset
           * that cannot tell them apart shows the same blank screen for both.
           * With this it can say which, and what to do about it.
           */
          table_service: data.table_service === true,
          /*
           * Whether this shop's handsets may listen, and in what language.
           *
           * WHERE THE AUDIO GOES, never which vendor transcribes it. A handset
           * told the vendor is a handset that will eventually be asked to hold
           * the key for it, and telling one phone tells every phone in the
           * building. See utils/voice-settings.js.
           *
           * Sent with the menu because that is the one call every handset
           * already makes on every start, so a shop that changes this setting
           * has it in force by the next time a waiter opens the app.
           */
          voice: data.voice || {},
        },
        response.message
      );
    } catch (error) {
      console.error('Error in accessQr:', error);
      return this.error(res, error.message, 500);
    }
  }

  async accessMobileApp(req, res) {
    try {
      const response = await this.service.accessMobileApp(req.body.branch);
      if (response.status === true) {
        return this.success(res, response.data, response.message);
      } else {
        return this.error(res, response.message, 404, response.data);
      }
    } catch (error) {
      console.error('Error in accessMobileApp:', error);
      return this.error(res, error.message, 500);
    }
  }

  /*
   * The sale screen's inline editors: when the cashier chooses "update
   * the item too", only the changed money fields land on the record.
   * Item write ACL - the same right the full edit form needs.
   */
  async quickPatch(req, res) {
    try {
      if (!this.checkPermission('item', 'write', req.user)) {
        return this.error(res, 'Unauthorized access', 403);
      }
      const { id } = req.body || {};
      if (!id) return this.error(res, 'Item id is required', 400);
      const result = await this.service.quickPatch(id, req.body, this.setRequestContext(req));
      if (!result || result.status !== true) {
        return this.error(res, (result && result.message) || 'Could not update the item', 400);
      }
      return this.success(res, null, 'Item updated');
    } catch (error) {
      console.error('Error in quickPatch:', error);
      return this.error(res, error.message, 500);
    }
  }

  /*
   * GST 2.0 readiness (HSN_GST2_RATE_REFRESH_DESIGN increment 2): a
   * read-only checklist of items whose tax rate needs a human look -
   * those on a withdrawn slab, and those disagreeing with the bundled
   * HSN reference where that reference still names a live slab. Report
   * ACL, because it is a report; it writes nothing.
   */
  async gstReadiness(req, res) {
    try {
      if (req.user?.access?.report?.read !== true) {
        return this.error(res, 'Unauthorized access', 403);
      }
      this.setRequestContext(req);
      const { branchId, licenseId } = req.itemContext || {};
      if (!branchId || !licenseId) {
        return this.error(res, 'Branch context is required', 400);
      }
      const db = req.db || (await require('../models/base.model').getDb());
      const branch = await db.collection('branches').findOne({
        _id: toObjectId(branchId),
        license: toObjectId(licenseId),
      });
      if (require('../utils/branch-country')(branch || {}) !== 'IN')
        return this.error(res, 'GST readiness is available only for Indian branches.', 403);
      const items = await this.service.listForGstReadiness({ branchId, licenseId });
      const result = scanItems(items || []);
      return this.success(res, result, 'GST readiness scan complete');
    } catch (error) {
      console.error('Error in gstReadiness:', error);
      return this.error(res, error.message, 500);
    }
  }

  async updateItemQuantity(req, res) {
    try {
      if (!this.checkPermission('item', 'write', req.user))
        return this.error(res, 'Unauthorized', 403);
      const { id, value } = req.body;

      if (!id || value === undefined) {
        return this.error(res, ERROR_MESSAGES.INVALID_ID_AND_QUANTITY_REQUIRED, 400);
      }

      const result = await this.service.updateItemQuantity(id, value, this.setRequestContext(req));

      if (!result || result.status !== true) {
        const message =
          ERROR_MESSAGES.FAILED_TO_UPDATE_QUANTITY_PREFIX + (result?.message || 'Unknown error');
        return this.error(res, message, 500);
      }

      return this.success(res, null, 'Quantity Updated Successfully');
    } catch (error) {
      console.error('Error in updateItemQuantity:', error);
      const message = ERROR_MESSAGES.FAILED_TO_UPDATE_QUANTITY_PREFIX + error.message;
      return this.error(res, message, 500);
    }
  }

  /**
   * PHP: categoryItemsReportTable()
   * Category-based product summary report
   * Endpoint: GET /items/categoryItemsReportTable
   */
  /*
   * categoryItemsReportTable was defined twice in this class. A later
   * definition replaces an earlier one, so this first version never ran - the
   * live one is further down this file. Removed rather than merged: merging
   * would change behaviour, and what runs today is the other one.
   */

  /**
   * PHP: supplierItemsReportTable()
   * Supplier-based item summary report
   * Endpoint: GET /items/supplierItemsReportTable
   */
  /*
   * supplierItemsReportTable was defined twice in this class. A later
   * definition replaces an earlier one, so this first version never ran - the
   * live one is further down this file. Removed rather than merged: merging
   * would change behaviour, and what runs today is the other one.
   */

  async categoryProductDetails(req, res) {
    try {
      await this.ensureContext(req);

      const limit = parseInt(req.query.limit) > 0 ? parseInt(req.query.limit) : 5;
      const page = parseInt(req.query.page) > 0 ? parseInt(req.query.page) : 1;
      const options = { limit, page };

      // Handle both 'branch' and 'branch[]' query params
      const branches = req.query['branch[]'] || req.query.branch || [];

      const data = {
        category_id: req.query.category_id,
        branchid: Array.isArray(branches) ? branches : [branches],
        starting_date: req.query.starting_date,
        ending_date: req.query.ending_date,
      };

      const result = await this.service.categoryProductDetails(data, {
        licenseId: this.model?.licenseId || null,
        options,
      });
      return this.success(res, result.data, result.message || 'Get Successfully');
    } catch (error) {
      console.error('Error in categoryProductDetails:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: supplierProductDetails()
   * Get supplier product details
   */
  async supplierProductDetails(req, res) {
    try {
      await this.ensureContext(req);

      const limit = parseInt(req.query.limit) > 0 ? parseInt(req.query.limit) : 5;
      const page = parseInt(req.query.page) > 0 ? parseInt(req.query.page) : 1;
      const options = { limit, page };

      // Handle both 'branch' and 'branch[]' query params
      const branches = req.query['branch[]'] || req.query.branch || [];

      const data = {
        supplier_id: req.query.supplier_id,
        branchid: Array.isArray(branches) ? branches : [branches],
        starting_date: req.query.starting_date,
        ending_date: req.query.ending_date,
      };

      const result = await this.service.supplierProductDetails(data, {
        licenseId: this.model?.licenseId || null,
        options,
      });
      return this.success(res, result.data, result.message || 'Get Successfully');
    } catch (error) {
      console.error('Error in supplierProductDetails:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: getCustomerSearchItemsAjaxList()
   * Get items for customer search
   */
  async getCustomerSearchItemsAjaxList(req, res) {
    try {
      await this.ensureContext(req);
      // Match the existing Catalog Display plan toggle. Legacy sessions may omit it.
      if (req.user?.access?.plan?.read === false)
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      const query = req.query.query || '';

      const response = await this.service.getCustomerSearchItems(query, {
        branchId: this.model?.branchId || null,
        licenseId: this.model?.licenseId || null,
      });
      if (response.status === true) {
        return res.status(200).json({
          query: query,
          suggestions: response.data,
        });
      } else {
        return this.error(res, ERROR_MESSAGES.ITEM_NOT_FOUND, 404, response.data);
      }
    } catch (error) {
      console.error('Error in getCustomerSearchItemsAjaxList:', error);
      return this.error(res, error.message, 500);
    }
  }

  async quantityCount(req, res) {
    try {
      await this.ensureContext(req);

      const branchId = this.model?.branchId || null;
      const licenseId = this.model?.licenseId || null;

      // notificationrange can come from query string or be derived from branch settings
      const rawRange =
        req.query.notificationrange ??
        req.query.notificationRange ??
        req.query.notification_range ??
        null;

      let notificationRange =
        rawRange !== undefined && rawRange !== null && String(rawRange).trim() !== ''
          ? parseInt(rawRange, 10)
          : NaN;

      if (!Number.isFinite(notificationRange) || notificationRange < 0) {
        const branchRange = await this.service.getBranchNotificationRange(branchId);
        if (Number.isFinite(branchRange) && branchRange >= 0) {
          notificationRange = branchRange;
        }
      }

      if (!Number.isFinite(notificationRange) || notificationRange < 0) {
        return this.success(res, { count: 0, list: [] }, 'No notification range configured');
      }

      const match = {
        available_quantity: { $lte: notificationRange },
        track_inventory: true,
        item_status: { $ne: 'instant' },
      };

      // Add branch and license filtering
      // Match PHP behaviour: filter by current branch via branch_access.branch_id,
      // while also supporting documents that store a direct branch_id field.
      if (branchId) {
        match.$or = [{ 'branch_access.branch_id': branchId }, { branch_id: branchId }];
      }

      if (licenseId) {
        match.license = licenseId;
      }

      const result = await this.service.quantityCount(match);

      if (!result || result.status !== true || !result.data) {
        return this.error(
          res,
          ERROR_MESSAGES.FAILED_TO_GET_QUANTITY_COUNT,
          500,
          result?.data || null
        );
      }

      const { count = 0, listDocs = [] } = result.data || {};
      const list = Array.isArray(listDocs)
        ? listDocs.map((doc) => ({
            ...doc,
            date: formatDate(doc.created_date || doc.date || null),
          }))
        : [];

      return this.success(res, { count, list }, result.message || 'success');
    } catch (error) {
      console.error('Error in quantityCount:', error);
      return this.error(res, ERROR_MESSAGES.FAILED_TO_GET_QUANTITY_COUNT, 500, error);
    }
  }

  /**
   * PHP: itemStockReportTable()
   * Get item stock report
   */
  async itemStockReportTable(req, res) {
    try {
      await this.ensureContext(req);

      const limit = parseInt(req.query.limit, 10) > 0 ? parseInt(req.query.limit, 10) : 5;
      const page = parseInt(req.query.page, 10) > 0 ? parseInt(req.query.page, 10) : 1;
      const options = { limit, page };

      const branches = this.normalizeBranchesInput(req.query['branch[]'] || req.query.branch || []);

      const data = {
        branchid: branches,
        starting_date: req.query.starting_date,
        ending_date: req.query.ending_date,
      };

      // Apply session filtering if user has permission and dates are provided
      if (data.starting_date || data.ending_date) {
        const startDate = data.starting_date ? new Date(data.starting_date) : null;
        const endDate = data.ending_date ? new Date(data.ending_date) : null;

        const originalDateRange = {
          start_date: startDate || new Date(0),
          end_date: endDate || new Date(),
        };

        const filteredDateRange = await sessionFilterUtil.applySessionFilter(
          req,
          originalDateRange
        );

        // Update data with filtered dates
        data.starting_date = filteredDateRange.start_date;
        data.ending_date = filteredDateRange.end_date;
      } else {
      }

      const response = await this.service.itemStockReportTable(data, {
        licenseId: this.model?.licenseId || null,
        options,
      });

      if (response.status === true) {
        return this.success(
          res,
          {
            total: response.total,
            current_page: response.current_page,
            total_pages: response.total_pages,
            per_page: response.per_page,
            list: response.list,
            selling_total: response.selling_total,
            company_total: response.company_total,
          },
          'Get Successfully'
        );
      }

      return this.error(res, ERROR_MESSAGES.ITEM_DETAILS_NOT_FOUND, 404, response);
    } catch (error) {
      console.error('Error in itemStockReportTable:', error);
      return this.error(res, error.message, 500);
    }
  }

  /*
   * GET /api/items/export/jsonld
   *
   * The catalogue in a format somebody else's software can read, rather than
   * the 18-column CSV that exportItems produces. See PRODUCT_EXPORT_FORMATS.md
   * for why schema.org and not GDSN or UBL.
   *
   * Read-only, and gated on the same item:read the list is gated on - this
   * exposes nothing a user cannot already see, only in a different shape.
   */
  /*
   * DELETE the demo data, as opposed to hiding it.
   *
   * Guarded by the item DELETE permission, not read or write: this destroys
   * records, and the person who may edit a price is not automatically the
   * person who may clear a catalogue.
   */
  /*
   * Put the sample data back.
   *
   * Guarded by item WRITE rather than delete: this creates records. The
   * service refuses when demo data is already present, so a double click
   * cannot give a shop two of everything.
   */
  async reseedDemoData(req, res) {
    try {
      if (req.user?.access?.item?.write === false) {
        return this.sendError(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }
      await this.ensureContext(req);
      const InstallService = require('../services/install.service');
      const installer = new InstallService();
      const result = await installer.reseedDemoData({
        keepExisting: req.body?.keepExisting === true,
        branchId: this.model?.branchId || null,
        licenseId: this.model?.licenseId || null,
        user: req.user,
        /* Optional. Absent means "put back whatever this shop had", which is
           what the Demo Data switch asks for; a value means the shop has
           chosen a different trade from the list on its Demo Data page. */
        businessType: req.body?.businessType,
      });
      if (!result.status) return this.sendError(res, result.message, 400);
      return this.success(res, result.data, result.message);
    } catch (error) {
      console.error('Error in reseedDemoData:', error);
      return this.sendError(res, error.message, 500);
    }
  }

  /*
   * The packs a shop can choose from.
   *
   * Served rather than hard-coded in the page, so the chooser cannot drift
   * from what the server will actually install. A list typed into the
   * frontend is correct until somebody adds a pack, and then it is a menu
   * that silently omits an option nobody knows exists.
   *
   * Read permission, not write: this says what is available, not what is
   * installed, and a cashier looking at the Demo Data page should see the
   * page rather than an error.
   */
  async listDemoPacks(req, res) {
    try {
      if (req.user?.access?.item?.read === false) {
        return this.sendError(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }
      await this.ensureContext(req);
      const { listDemoPacks } = require('../../utils/demoData');
      const packs = listDemoPacks();
      let signupTrade = null;

      /*
       * Plus the website's per-currency trades, when this shop's currency has
       * the zip. The probe is cached ten minutes and can only ADD rows - a
       * posnic.com hiccup costs the extra trades, never the page.
       */
      try {
        const demoDatasetSvc = require('../services/demo-dataset');
        const BaseModelC = require('../models/base.model');
        const dbc = await BaseModelC.getDb();
        const { ObjectId: OIDC } = require('mongodb');
        const br = await dbc
          .collection('branches')
          .findOne(
            { _id: new OIDC(String(this.model.branchId)) },
            { projection: { currency_value: 1, country: 1, business_type: 1, businessType: 1 } }
          );
        signupTrade = br?.business_type || br?.businessType;
        const cur =
          br && Array.isArray(br.currency_value) && br.currency_value[0]
            ? br.currency_value[0].currency_text
            : null;
        if (cur) {
          const extra = await demoDatasetSvc.listDatasetPacks(cur);
          for (const row of extra) {
            if (!packs.some((x) => x.key === row.key)) packs.push(row);
          }
        }
      } catch (e) {
        /* the built-in list stands on its own */
      }

      /* Which one this shop is on now, so the chooser opens on the right
         answer instead of on the first row of the list. */
      let current = null;
      try {
        const BaseModel = require('../models/base.model');
        const db = await BaseModel.getDb();
        const { ObjectId } = require('mongodb');
        const row = await db.collection('items').findOne(
          {
            demo_pack: { $exists: true },
            license: new ObjectId(String(this.model.licenseId)),
          },
          { projection: { demo_pack: 1 } }
        );
        current = (row && row.demo_pack) || null;
      } catch (e) {
        /* A shop with no samples has no current pack, which is a fact about
           the shop and not a failure to report. */
        current = null;
      }

      // Prefer the loaded pack. For a fresh shop, preselect its signup trade.
      // Resolve aliases such as fashion_boutique using the same catalogue as setup.
      const preferred = current || signupTrade;
      if (preferred && !packs.some((p) => p.key === preferred)) {
        const { getDemoDataByType } = require('../../utils/demoData');
        const catalogue = getDemoDataByType(preferred);
        current = packs.find((p) => getDemoDataByType(p.key) === catalogue)?.key || null;
      } else if (preferred) current = preferred;
      return this.success(res, { packs, current }, 'success');
    } catch (error) {
      console.error('Error in listDemoPacks:', error);
      return this.sendError(res, error.message, 500);
    }
  }

  /**
   * Whether this shop still has samples, and how many of each.
   *
   * Read by the dashboard and by the line every page carries while samples
   * are on, so that both can say something true and both can stop saying
   * anything the moment the samples are gone.
   */
  async demoStatus(req, res) {
    try {
      if (req.user?.access?.item?.read === false) {
        return this.sendError(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }
      await this.ensureContext(req);
      const result = await this.service.demoStatus({
        branchId: this.model?.branchId || null,
        licenseId: this.model?.licenseId || null,
      });
      return this.success(res, result.data, 'success');
    } catch (error) {
      console.error('Error in demoStatus:', error);
      return this.success(res, { on: false, counts: {}, total: 0 });
    }
  }

  async purgeDemoData(req, res) {
    try {
      const clearRelatedSales = req.body?.clear_related_sales === true;
      if (clearRelatedSales && !this.checkPermission('sales', 'delete', req.user)) {
        return this.sendError(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }
      if (req.user?.access?.item?.delete === false) {
        return this.sendError(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }
      await this.ensureContext(req);
      const result = await this.service.purgeDemoData({
        branchId: this.model?.branchId || null,
        licenseId: this.model?.licenseId || null,
        user: req.user,
        clearRelatedSales,
      });
      if (!result.status) return this.sendError(res, result.message, 400);
      return this.success(res, result.data, result.message);
    } catch (error) {
      console.error('Error in purgeDemoData:', error);
      return this.sendError(res, error.message, 500);
    }
  }

  async exportCatalogueJsonLd(req, res) {
    try {
      if (req.user?.access?.item?.read === false) {
        return this.sendError(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }
      await this.ensureContext(req);

      const branchId = this.model?.branchId || null;
      const licenseId = this.model?.licenseId || null;

      /*
       * ISO 4217, not the symbol. schema.org wants "INR"; the shop stores a
       * sign (Rs) for display and the code separately. A symbol in
       * priceCurrency is invalid, and "$" would not even identify a currency -
       * it is used by a dozen of them.
       */
      const currency = String(req.query.currency || '')
        .trim()
        .toUpperCase();
      const result = await this.service.exportCatalogueJsonLd({
        branchId,
        licenseId,
        currency: /^[A-Z]{3}$/.test(currency) ? currency : null,
      });

      if (!result.status) return this.sendError(res, result.message, 400);

      res.setHeader('Content-Type', 'application/ld+json; charset=utf-8');
      return res.status(200).send(JSON.stringify(result.data));
    } catch (error) {
      console.error('Error in exportCatalogueJsonLd:', error);
      return this.sendError(res, error.message, 500);
    }
  }

  async exportItems(req, res) {
    try {
      const userAccess = req.user?.access?.item?.read;
      if (userAccess === false) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      await this.ensureContext(req);

      const normalizeIds = (raw) => {
        if (!raw) return [];
        if (Array.isArray(raw)) return raw;
        if (typeof raw === 'string') {
          const trimmed = raw.trim();
          if (!trimmed) return [];
          try {
            const parsed = JSON.parse(trimmed);
            return Array.isArray(parsed) ? parsed : [trimmed];
          } catch (e) {
            return [trimmed];
          }
        }

        if (typeof raw === 'object') {
          if (Array.isArray(raw.data)) {
            return raw.data;
          }
          if (typeof raw.data === 'string') {
            const candidate = raw.data.trim();
            if (!candidate) return [];
            try {
              const parsed = JSON.parse(candidate);
              return Array.isArray(parsed) ? parsed : [candidate];
            } catch (e) {
              return [candidate];
            }
          }
          const values = Object.values(raw).filter((v) => typeof v === 'string' && v.trim());
          return values.length ? values : [];
        }

        return [];
      };

      const ctx = req.itemContext || {};
      const licenseId =
        ctx.licenseId || this.model?.licenseId || req.user?.license || req.user?.license_id || null;
      const branchId = ctx.branchId || null;

      // "Select all N": the client sends { all: true } (with the active
      // category/search) instead of a page's worth of ids, so we export every
      // matching item, not just the ~100 rows the grid had loaded.
      const body = req.body;
      const wantsAll =
        body && typeof body === 'object' && !Array.isArray(body) && body.all === true;

      let result;
      if (wantsAll) {
        // The client sends the same `filters` object the item list uses, so the
        // export matches the filtered list exactly. It may arrive as an object
        // or a JSON string (the list stores it stringified).
        let filters = body.filters;
        if (typeof filters === 'string') {
          filters = safeJsonParse(filters, {});
        }
        if (!filters || typeof filters !== 'object' || Array.isArray(filters)) {
          filters = {};
        }

        result = await this.service.exportItems(
          {
            all: true,
            filters,
            categoryId: body.category_id || body.categoryId || null,
          },
          { licenseId, branchId }
        );
      } else {
        const ids = normalizeIds(body);
        if (!Array.isArray(ids) || ids.length === 0) {
          return this.error(res, ERROR_MESSAGES.NO_ITEM_IDS_PROVIDED, 400);
        }
        result = await this.service.exportItems(ids, { licenseId, branchId });
      }

      if (result && result.status === true) {
        return this.success(res, result.data, result.message || 'Item Data Exported');
      }

      return this.error(
        res,
        result?.message || ERROR_MESSAGES.ITEMS_EXPORTED_UNSUCCESSFULLY,
        404,
        result?.data || null
      );
    } catch (error) {
      console.error('Error in exportItems:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * Raise or lower prices across many items at once (all, or one category),
   * by a percentage or a flat amount, on one price field. Body:
   * { scope: 'all'|'category', category_id?, field, op: 'percent'|'amount',
   *   value, direction: 'increase'|'decrease' }.
   */
  async priceGrid(req, res) {
    try {
      if (!this.checkPermission('item', 'read', req.user))
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      await this.ensureContext(req);
      return this.success(
        res,
        await this.service.repository.priceGrid(
          req.query,
          await require('../services/price-scope').context(
            req.user,
            this.model.branchId,
            this.model.licenseId
          )
        )
      );
    } catch (error) {
      return this.error(res, error.message, 400);
    }
  }

  async priceSheet(req, res) {
    try {
      const action = req.body.action || req.query.action || 'list';
      if (
        !this.checkPermission(
          'item',
          ['list', 'status', 'download', 'branches', 'pricePreference'].includes(action)
            ? 'read'
            : 'write',
          req.user
        )
      )
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      await this.ensureContext(req);
      const c = await require('../services/price-scope').context(
        req.user,
        this.model.branchId,
        this.model.licenseId
      );
      const service = require('../services/price-sheet');
      const b = req.body;
      let data;
      switch (action) {
        case 'expand':
          data = await service.expandRows(c, b);
          break;
        case 'prepare':
          data = await service.prepare(c, b);
          break;
        case 'pricePreference':
          data = {
            allBranches:
              (
                await (await require('../models/base.model').getDb()).collection('users').findOne(
                  {
                    _id: new (require('mongodb').ObjectId)(c.userId),
                    license: new (require('mongodb').ObjectId)(c.licenseId),
                  },
                  { projection: { price_all_branches: 1 } }
                )
              )?.price_all_branches !== false,
          };
          break;
        case 'savePricePreference': {
          if (typeof b.allBranches !== 'boolean') throw new Error('Invalid branch preference');
          const db = await require('../models/base.model').getDb();
          const { ObjectId } = require('mongodb');
          await db
            .collection('users')
            .updateOne(
              { _id: new ObjectId(c.userId), license: new ObjectId(c.licenseId) },
              { $set: { price_all_branches: b.allBranches, updated_date: new Date() } }
            );
          data = { allBranches: b.allBranches };
          break;
        }
        case 'branches':
          data = c.branches;
          break;
        case 'branchCode':
          if (!this.checkPermission('branch', 'write', req.user))
            return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
          // branchId is reserved for the active tenant scope and is normalized by middleware.
          // Never fall back to it: an old client must fail instead of editing the active branch.
          if (!b.targetBranchId) throw new Error('Refresh the page and select the branch to edit');
          data = await require('../services/price-scope').setCode(c, b.targetBranchId, b.code);
          break;
        case 'configure':
          data = await service.configure(c, b.jobId, b);
          break;
        case 'cancel':
          data = await service.cancel(c, b.jobId, b);
          break;
        case 'create':
          data = await service.create(c, b);
          break;
        case 'append':
          data = await service.append(c, b.jobId, b);
          break;
        case 'finish':
          data = await service.finish(c, b.jobId, b.total);
          break;
        case 'status':
          data = await service.status(c, b.jobId, b.page, b.filter);
          break;
        case 'process':
          data = await service.processBatch(c, b.jobId, b.skipInvalid === true);
          break;
        case 'list':
          data = await service.list(c, b);
          break;
        case 'import':
          data = await service.importSheet(
            c,
            { ...b, allowZero: b.allowZero === 'true' },
            req.file
          );
          break;
        case 'download': {
          const wb = await service.sheet(c, b);
          const csv = b.format === 'csv';
          const buffer = csv ? await wb.csv.writeBuffer() : await wb.xlsx.writeBuffer();
          data = {
            filename: `${wb.priceFilename || 'Price-results-' + new Date().toISOString().slice(0, 10)}.${csv ? 'csv' : 'xlsx'}`,
            base64: Buffer.from(buffer).toString('base64'),
          };
          break;
        }
        default:
          throw new Error('Unknown price-sheet action');
      }
      return this.success(res, data);
    } catch (error) {
      return this.error(res, error.message, 400);
    }
  }

  async savePriceGrid(req, res) {
    try {
      if (!this.checkPermission('item', 'write', req.user))
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      await this.ensureContext(req);
      return this.success(
        res,
        await this.service.repository.savePriceGrid(
          req.body.rows,
          {
            branchId: this.model.branchId,
            licenseId: this.model.licenseId,
            userName: req.user.name || req.user.email || '',
            userId: req.user._id,
          },
          req.body.allowZero === true
        )
      );
    } catch (error) {
      return this.error(res, error.message, 400);
    }
  }

  async bulkUpdatePrices(req, res) {
    try {
      if (req.user?.access?.item?.write === false) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }
      await this.ensureContext(req);
      const ctx = req.itemContext || {};
      const { scope, category_id, field, op, value, direction, skipViolations } = req.body || {};
      const result = await this.service.bulkUpdatePrices(
        {
          scope,
          categoryId: category_id,
          field,
          op,
          value,
          direction,
          skipViolations: skipViolations === true || skipViolations === 'true',
        },
        { branchId: ctx.branchId, userName: ctx.loggedUserName, userId: ctx.loggedUserId }
      );
      if (result && result.status) return this.success(res, result.data, result.message);
      return this.error(res, result?.message || 'Bulk price update failed', 400);
    } catch (error) {
      console.error('Error in bulkUpdatePrices:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * Dry-run a bulk price change: what would change, and which items it would
   * push over MRP or under cost. The "check feasible" button before applying.
   */
  async bulkPricePreview(req, res) {
    try {
      if (req.user?.access?.item?.read === false) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }
      await this.ensureContext(req);
      const ctx = req.itemContext || {};
      const { scope, category_id, field, op, value, direction } = req.body || {};
      const result = await this.service.previewBulkUpdatePrices(
        { scope, categoryId: category_id, field, op, value, direction },
        { branchId: ctx.branchId }
      );
      if (result && result.status) return this.success(res, result.data, result.message);
      return this.error(res, result?.message || 'Could not check prices', 400);
    } catch (error) {
      console.error('Error in bulkPricePreview:', error);
      return this.error(res, error.message, 500);
    }
  }

  /** Set the selling price from a target margin across items or a category. */
  async bulkSetMargin(req, res) {
    try {
      if (req.user?.access?.item?.write === false) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }
      await this.ensureContext(req);
      const ctx = req.itemContext || {};
      const { scope, category_id, margin, mode, skipViolations } = req.body || {};
      const result = await this.service.bulkSetMargin(
        {
          scope,
          categoryId: category_id,
          margin,
          mode,
          skipViolations: skipViolations === true || skipViolations === 'true',
        },
        { branchId: ctx.branchId, userName: ctx.loggedUserName, userId: ctx.loggedUserId }
      );
      if (result && result.status) return this.success(res, result.data, result.message);
      return this.error(res, result?.message || 'Could not set margin', 400);
    } catch (error) {
      console.error('Error in bulkSetMargin:', error);
      return this.error(res, error.message, 500);
    }
  }

  /** Dry-run a margin change before applying it. */
  async marginPreview(req, res) {
    try {
      if (req.user?.access?.item?.read === false) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }
      await this.ensureContext(req);
      const ctx = req.itemContext || {};
      const { scope, category_id, margin, mode } = req.body || {};
      const result = await this.service.previewSetMargin(
        { scope, categoryId: category_id, margin, mode },
        { branchId: ctx.branchId }
      );
      if (result && result.status) return this.success(res, result.data, result.message);
      return this.error(res, result?.message || 'Could not check margin', 400);
    } catch (error) {
      console.error('Error in marginPreview:', error);
      return this.error(res, error.message, 500);
    }
  }

  /** Price-change history for one item, newest first. */
  async getPriceHistory(req, res) {
    try {
      if (req.user?.access?.item?.read === false) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }
      await this.ensureContext(req);
      const itemId = req.params.id || req.params.itemId;
      const result = await this.service.getPriceHistory(itemId, { limit: req.query.limit });
      return this.success(res, result.data || [], 'Price history');
    } catch (error) {
      console.error('Error in getPriceHistory:', error);
      return this.error(res, error.message, 500);
    }
  }

  async getBulkPriceUpdates(req, res) {
    try {
      if (req.user?.access?.item?.read === false) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }
      await this.ensureContext(req);
      const result = await this.service.getBulkPriceUpdates({
        limit: req.query.limit,
        skip: req.query.skip,
      });
      return this.success(
        res,
        { runs: result.data || [], total: result.total || 0 },
        'Bulk price history'
      );
    } catch (error) {
      console.error('Error in getBulkPriceUpdates:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * Add to or remove from stock across many items or a category at once. Every
   * changed, inventory-tracked item is written to the stock log with the note
   * the shopkeeper attached, so the movement is auditable.
   */
  async bulkUpdateStock(req, res) {
    try {
      if (
        req.user?.access?.item?.write === false ||
        !this.checkPermission('item', 'write', req.user)
      ) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }
      await this.ensureContext(req);
      const ctx = req.itemContext || {};
      const { scope, category_id, op, value, direction, note } = req.body || {};
      const result = await this.service.bulkUpdateStock(
        { scope, categoryId: category_id, op, value, direction, note },
        { branchId: ctx.branchId, userName: ctx.loggedUserName, userId: ctx.loggedUserId }
      );
      if (result && result.status) return this.success(res, result.data, result.message);
      return this.error(res, result?.message || 'Bulk stock update failed', 400);
    } catch (error) {
      console.error('Error in bulkUpdateStock:', error);
      return this.error(res, error.message, 500);
    }
  }

  /** Dry-run a bulk stock change: how many items it would change. */
  async bulkStockPreview(req, res) {
    try {
      if (req.user?.access?.item?.read === false) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }
      await this.ensureContext(req);
      const ctx = req.itemContext || {};
      const { scope, category_id, op, value, direction } = req.body || {};
      const result = await this.service.previewBulkUpdateStock(
        { scope, categoryId: category_id, op, value, direction },
        { branchId: ctx.branchId }
      );
      if (result && result.status) return this.success(res, result.data, result.message);
      return this.error(res, result?.message || 'Could not check stock', 400);
    } catch (error) {
      console.error('Error in bulkStockPreview:', error);
      return this.error(res, error.message, 500);
    }
  }

  /*
   * Say how long a whole section takes to cook.
   *
   * A write, so it wants item.write - the same gate the other catalogue tools
   * sit behind. See previewPrepMinutes for why a per-dish number needs a way
   * to be set in bulk.
   */
  async bulkPrepMinutes(req, res) {
    try {
      if (req.user?.access?.item?.write === false) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }
      await this.ensureContext(req);
      const ctx = req.itemContext || {};
      const { scope, category_id, minutes, only_empty } = req.body || {};
      const result = await this.service.setPrepMinutes(
        { scope, categoryId: category_id, minutes, onlyEmpty: only_empty },
        { branchId: ctx.branchId }
      );
      if (result && result.status) return this.success(res, result.data, result.message);
      return this.error(res, result?.message || 'Could not set the prep time', 400);
    } catch (error) {
      console.error('Error in bulkPrepMinutes:', error);
      return this.error(res, error.message, 500);
    }
  }

  /** Dry-run the above: how many dishes it would actually change. */
  async bulkPrepMinutesPreview(req, res) {
    try {
      if (req.user?.access?.item?.read === false) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }
      await this.ensureContext(req);
      const ctx = req.itemContext || {};
      const { scope, category_id, minutes, only_empty } = req.body || {};
      const result = await this.service.previewPrepMinutes(
        { scope, categoryId: category_id, minutes, onlyEmpty: only_empty },
        { branchId: ctx.branchId }
      );
      if (result && result.status) return this.success(res, result.data, result.message);
      return this.error(res, result?.message || 'Could not check the dishes', 400);
    } catch (error) {
      console.error('Error in bulkPrepMinutesPreview:', error);
      return this.error(res, error.message, 500);
    }
  }

  /*
   * Offer the spice choice across a scope, or take it back.
   *
   * A write, so it wants item.write - the same gate the bulk price and stock
   * tools sit behind. See previewSpiceChoice for why a per-dish setting needs
   * a way to be set in bulk.
   */
  async bulkSpiceChoice(req, res) {
    try {
      if (req.user?.access?.item?.write === false) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }
      await this.ensureContext(req);
      const ctx = req.itemContext || {};
      const { scope, category_id, offer } = req.body || {};
      const result = await this.service.setSpiceChoice(
        { scope, categoryId: category_id, offer },
        { branchId: ctx.branchId }
      );
      if (result && result.status) return this.success(res, result.data, result.message);
      return this.error(res, result?.message || 'Could not set the spice choice', 400);
    } catch (error) {
      console.error('Error in bulkSpiceChoice:', error);
      return this.error(res, error.message, 500);
    }
  }

  /** Dry-run the above: how many dishes it would actually change. */
  async bulkSpiceChoicePreview(req, res) {
    try {
      if (req.user?.access?.item?.read === false) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }
      await this.ensureContext(req);
      const ctx = req.itemContext || {};
      const { scope, category_id, offer } = req.body || {};
      const result = await this.service.previewSpiceChoice(
        { scope, categoryId: category_id, offer },
        { branchId: ctx.branchId }
      );
      if (result && result.status) return this.success(res, result.data, result.message);
      return this.error(res, result?.message || 'Could not check the dishes', 400);
    } catch (error) {
      console.error('Error in bulkSpiceChoicePreview:', error);
      return this.error(res, error.message, 500);
    }
  }

  async getBulkStockUpdates(req, res) {
    try {
      if (req.user?.access?.item?.read === false) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }
      await this.ensureContext(req);
      const result = await this.service.getBulkStockUpdates({
        limit: req.query.limit,
        skip: req.query.skip,
      });
      return this.success(
        res,
        { runs: result.data || [], total: result.total || 0 },
        'Bulk stock history'
      );
    } catch (error) {
      console.error('Error in getBulkStockUpdates:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: itemsImport() - Bulk import items from CSV/Excel
   * Frontend posts to `items/itemsImport` with body { result: [...] }.
   */
  async itemsImport(req, res) {
    try {
      const userAccess = req.user?.access?.item?.write;
      if (userAccess === false) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      const rows = req.body?.result || req.body?.items || [];

      if (!Array.isArray(rows) || rows.length === 0) {
        return this.error(res, ERROR_MESSAGES.NO_ITEMS_TO_IMPORT, 400);
      }

      await this.ensureContext(req);

      const branchId = this.model?.branchId || null;
      const licenseId = this.model?.licenseId || null;
      const user = req.user || {};

      const context = {
        branchId,
        licenseId,
        user,
        branchName:
          user.branch?.branch_name ||
          user.branch_name ||
          (user.branch && (user.branch.name || user.branch.store_name)) ||
          '',
        userName: user.name || user.username || user.email || 'System',
        userId: user._id || null,
      };

      const result = await this.service.importItems(rows, context);

      if (result && result.status === true) {
        // For CSV validation errors, repository returns message === 'CSV'
        // and data is an array of problematic rows; keep that shape
        // so PosnicPro.importTableFile can render the table correctly.
        return this.success(res, result.data, result.message || 'success');
      }

      return this.error(
        res,
        result?.message || ERROR_MESSAGES.NO_ITEMS_TO_IMPORT,
        400,
        result?.data || null
      );
    } catch (error) {
      console.error('Error in itemsImport:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: getJSONhsncode()
   * Get HSN codes from JSON file
   */
  async getJSONhsncode(req, res) {
    try {
      const result = await this.service.getHsnCodes();

      if (result.status === true) {
        // When file exists, legacy behaviour used an empty message string.
        // When not found, legacy message was "HSN file not found".
        return this.success(res, result.data, result.message || '');
      }

      return this.error(res, result.message, 500);
    } catch (error) {
      console.error('Error in getJSONhsncode:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: delete()
   * Delete items by IDs (bulk delete)
   * Expects: { data: [id1, id2, ...] } in request body
   */
  async delete(req, res) {
    try {
      await this.ensureContext(req);

      const ids = req.body?.data;

      if (!ids || !Array.isArray(ids) || ids.length === 0) {
        return this.error(res, 'Item Id is missing', 400);
      }

      // Check user access for item.delete
      const userAccess = req.user?.access?.item?.delete;
      if (userAccess !== true) {
        return this.error(res, 'Unauthorized', 403);
      }

      const licenseId = this.model?.licenseId || req.user?.license || req.user?.license_id || null;

      const branchId = this.model?.branchId || req.user?.branch_id || null;

      const result = await this.service.deleteItems({
        ids,
        licenseId,
        branchId,
        user: req.user,
      });

      if (result && result.status === true) {
        return this.success(res, result.data, 'Item deleted successfully', 200);
      }

      return this.error(res, 'Item Not deleted', 404, result?.data || null);
    } catch (error) {
      console.error('Error in delete:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * Get receiving items for autocomplete (mirrors PHP getReceivingItemsAjaxList)
   * @param {Object} req - Express request object
   * @param {Object} res - Express response object
   */
  /**
   * All of a supplier's items, or only the low-stock ones (Loyverse study
   * L2) - the receiving screen's autofill. Same row shape as the receiving
   * autocomplete so the client reuses its add-line path unchanged.
   */
  async getItemsBySupplier(req, res) {
    try {
      if (req.user?.access?.receiving?.read === false) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }
      await this.setRequestContext(req);
      const result = await this.service.getItemsBySupplier(
        {
          supplierId: req.query.supplier_id,
          lowStockOnly: req.query.low_stock === 'true',
          notificationRange: req.query.notificationrange,
        },
        {
          branchId: this.model?.branchId || null,
          licenseId: this.model?.licenseId || null,
        }
      );
      if (!result.status) {
        return this.error(res, result.message || 'Item Not Found', 400, null);
      }
      return this.success(res, result.data, 'success');
    } catch (error) {
      console.error('Error in getItemsBySupplier:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * Reasoned per-item stock adjustment (Loyverse study L2): Inventory count
   * sets, Loss/Damage subtract; every change lands in stocklogs with the
   * reason as its process.
   */
  async repairStockJournal(req, res) {
    if (req.user?.access?.item?.write === false || !this.checkPermission('item', 'write', req.user))
      return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
    try {
      await this.setRequestContext(req);
      const { branchId, licenseId } = req.tenantContext;
      const { recoverAdjustmentJournals } = require('../repositories/stock-adjustment-journal');
      const recovered = await recoverAdjustmentJournals(req.db, {
        branch_id: branchId,
        license: licenseId,
      });
      return this.success(res, { recovered }, 'Stock journal is up to date.');
    } catch {
      return this.error(
        res,
        'Stock journal repair could not finish. Retry the repair when the journal is available.',
        503
      );
    }
  }

  async stockAdjustment(req, res) {
    try {
      if (
        req.user?.access?.item?.write === false ||
        !this.checkPermission('item', 'write', req.user)
      ) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }
      await this.setRequestContext(req);
      const result = await this.service.stockAdjustment(
        {
          reason: req.body.reason,
          mode: req.body.mode,
          note: req.body.note,
          rows: req.body.rows,
        },
        {
          branchId: this.model?.branchId || null,
          licenseId: this.model?.licenseId || null,
          userId: req.user?._id || null,
          userName: req.user?.username || req.user?.email || '',
        }
      );
      if (!result.status)
        return this.error(res, result.message || 'Adjustment failed', result.statusCode || 400);
      return this.success(res, result.data, result.message);
    } catch (error) {
      console.error('Error in stockAdjustment:', error);
      return this.error(res, error.message, 500);
    }
  }

  async getReceivingItemsAjaxList(req, res) {
    try {
      const { query, type } = req.query;

      await this.setRequestContext(req);

      const result = await this.service.getReceivingItemsAjaxList(
        { type, query },
        {
          branchId: this.model?.branchId || null,
          license: this.model?.licenseId || null,
        }
      );

      if (!result.status) {
        return this.error(res, 'Item Not Found', 404, result.data || null);
      }

      // PHP returns: { query: query, suggestions: data }
      const response = {
        query: query,
        suggestions: result.data,
      };

      return res.json(response);
    } catch (error) {
      console.error('Error in getReceivingItemsAjaxList:', error);
      return this.error(res, error.message, 500);
    }
  }

  async uploadItemMultiImage(req, res) {
    try {
      const payload = req.body || {};
      const filesArray = Array.isArray(payload.items_image) ? payload.items_image : [];

      if (!filesArray.length) {
        return this.error(res, ERROR_MESSAGES.NO_FILES_UPLOADED, 400);
      }

      const protocol = req.protocol;
      const host = req.get('host');

      const result = await this.service.uploadItemImages(filesArray, {
        protocol,
        host,
      });

      if (!result || result.status !== true) {
        const statusCode = Number.isInteger(result?.code) ? result.code : 400;
        const message = result?.message || ERROR_MESSAGES.UPLOAD_FAILED;
        return this.error(res, message, statusCode, result?.data || null);
      }

      return this.success(res, result.data, result.message || SUCCESS_MESSAGES.IMAGE_UPLOADED);
    } catch (error) {
      console.error('Error in uploadItemMultiImage:', error);
      return this.error(res, ERROR_MESSAGES.UPLOAD_FAILED, 500, error);
    }
  }

  /**
   * PHP: categoryItemsReportTable() - Category items report
   * GET /items/categoryItemsReportTable
   */
  async categoryItemsReportTable(req, res) {
    try {
      await this.ensureContext(req);

      const userAccess = req.user?.access?.report?.read;
      if (userAccess !== true) {
        return this.error(res, 'Unauthorized', 403);
      }

      const limit =
        req.query.limit && parseInt(req.query.limit) > 0 ? parseInt(req.query.limit) : 5;
      const page = req.query.page && parseInt(req.query.page) > 0 ? parseInt(req.query.page) : 1;

      let starting_date = req.query.starting_date;
      let ending_date = req.query.ending_date;

      // Apply session filtering if user has permission and dates are provided
      if (
        (starting_date && starting_date.trim() !== '') ||
        (ending_date && ending_date.trim() !== '')
      ) {
        const startDate = starting_date ? new Date(starting_date) : null;
        const endDate = ending_date ? new Date(ending_date) : null;

        const originalDateRange = {
          start_date: startDate || new Date(0),
          end_date: endDate || new Date(),
        };

        const filteredDateRange = await sessionFilterUtil.applySessionFilter(
          req,
          originalDateRange
        );

        // Update dates with filtered values
        starting_date = filteredDateRange.start_date;
        ending_date = filteredDateRange.end_date;
      } else {
      }

      const params = {
        rawBranches: req.query.branch || req.query['branch[]'] || [],
        starting_date,
        ending_date,
        category_id: req.query.field_input || '',
        limit,
        page,
      };

      const result = await this.service.categoryItemsReportTable(params);

      if (result.status === true) {
        return res.status(200).json({
          type: 'success',
          message: 'Get Successfully',
          data: result.data,
        });
      } else {
        return res.status(404).json({
          type: 'error',
          message: 'Sales Details Not Found',
          data: result.data,
        });
      }
    } catch (error) {
      console.error('Error in categoryItemsReportTable:', error);
      return this.error(res, error.message || 'Error retrieving category items report', 500);
    }
  }

  /**
   * PHP: supplierItemsReportTable() - Supplier items report
   * GET /items/supplierItemsReportTable
   */
  async supplierItemsReportTable(req, res) {
    try {
      await this.ensureContext(req);

      const userAccess = req.user?.access?.report?.read;
      if (userAccess !== true) {
        return this.error(res, 'Unauthorized', 403);
      }

      const limit =
        req.query.limit && parseInt(req.query.limit) > 0 ? parseInt(req.query.limit) : 5;
      const page = req.query.page && parseInt(req.query.page) > 0 ? parseInt(req.query.page) : 1;

      let starting_date = req.query.starting_date;
      let ending_date = req.query.ending_date;

      // Apply session filtering if user has permission and dates are provided
      if (
        (starting_date && starting_date.trim() !== '') ||
        (ending_date && ending_date.trim() !== '')
      ) {
        const startDate = starting_date ? new Date(starting_date) : null;
        const endDate = ending_date ? new Date(ending_date) : null;

        const originalDateRange = {
          start_date: startDate || new Date(0),
          end_date: endDate || new Date(),
        };

        const filteredDateRange = await sessionFilterUtil.applySessionFilter(
          req,
          originalDateRange
        );

        // Update dates with filtered values
        starting_date = filteredDateRange.start_date;
        ending_date = filteredDateRange.end_date;
      } else {
      }

      const params = {
        rawBranches: req.query.branch || req.query['branch[]'] || [],
        starting_date,
        ending_date,
        supplier_id: req.query.field_input || '',
        limit,
        page,
      };

      const result = await this.service.supplierItemsReportTable(params);

      if (result.status === true) {
        return res.status(200).json({
          type: 'success',
          message: 'Get Successfully',
          data: result.data,
        });
      } else {
        return res.status(404).json({
          type: 'error',
          message: 'Sales Details Not Found',
          data: result.data,
        });
      }
    } catch (error) {
      console.error('Error in supplierItemsReportTable:', error);
      return this.error(res, error.message || 'Error retrieving supplier items report', 500);
    }
  }

  /**
   * PHP: itemReportTable() - Items report
   * GET /items/itemReportTable
   */
  async itemReportTable(req, res) {
    try {
      await this.ensureContext(req);

      const limit =
        req.query.limit && parseInt(req.query.limit) > 0 ? parseInt(req.query.limit) : 5;
      const page = req.query.page && parseInt(req.query.page) > 0 ? parseInt(req.query.page) : 1;

      const params = {
        rawBranches: req.query.branch || req.query['branch[]'] || [],
        starting_date: req.query.starting_date || '',
        ending_date: req.query.ending_date || '',
        limit,
        page,
      };

      const result = await this.service.itemReportTable(params);

      if (result.status === true) {
        return res.status(200).json({
          type: 'success',
          message: result.message || 'success',
          data: result.data,
        });
      } else {
        return res.status(404).json({
          type: 'error',
          message: result.message || 'Items not found',
          data: result.data,
        });
      }
    } catch (error) {
      console.error('Error in itemReportTable:', error);
      return this.error(res, error.message || 'Error retrieving items report', 500);
    }
  }

  /**
   * GET /api/items/search?q=&limit=&page=
   *
   * Find an item by what somebody would actually type: part of its name, its
   * SKU, or a barcode off the packet.
   *
   * The route has existed since the API was written and was bound to a method
   * that did not, so `bindController` substituted a stub answering 501 to every
   * caller. Nothing failed loudly - a 501 is a well-formed response - and the
   * only reason it surfaced is that a smoke test started asking.
   *
   * Deliberately not `itemSearchPage`, despite the name: that one's
   * `filterValue` is a sort mode ('new' | 'low' | 'high'), not a search term,
   * and reusing it would have quietly returned a price-sorted page for any
   * query at all.
   */
  async search(req, res) {
    try {
      await this.ensureContext(req);

      if (req.user?.access?.item?.read === false) {
        return this.sendError(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      const term = String(req.query.q ?? req.query.search ?? req.query.term ?? '').trim();
      if (!term) {
        return this.error(res, 'A search term is required', 400);
      }

      const limitParam = parseInt(req.query.limit, 10);
      const limit = Number.isFinite(limitParam) && limitParam > 0 ? Math.min(limitParam, 100) : 20;

      /* service.searchItems(query, context) already existed - this route was
         the only thing missing. Scoped to the branch and licence so a cashier
         is offered stock they can actually sell. */
      const result = await this.service.searchItems(term, {
        branchId: this.model?.branchId || null,
        licenseId: this.model?.licenseId || null,
        limit,
      });

      if (result.status === true) {
        const list = Array.isArray(result.data) ? result.data : [];
        return this.success(res, { total: list.length, per_page: limit, list }, 'Get Successfully');
      }
      return this.error(res, result.message || ERROR_MESSAGES.ITEM_DETAILS_NOT_FOUND, 404);
    } catch (error) {
      console.error('Error in ItemsController.search:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * GET /api/items/getDataChanges?from=
   *
   * The change feed the frontend polls for every module - see
   * `{module}/getDataChanges` in Frontend core/PosnicPro.js. Nine controllers
   * implement it; items did not, so the one module a till polls hardest
   * answered 501.
   */
  async getDataChanges(req, res) {
    try {
      await this.ensureContext(req);
      /* Required here rather than at module scope, matching the rest of this
         file - the class is constructed at import and pulling the model in at
         the top creates a cycle. */
      const BaseModel = require('../models/base.model');
      const from = req.query.from || '';
      const baseModel = new BaseModel('items');
      const result = await baseModel.getAllDataChanges('items', null, from);

      if (result.status === true) {
        return this.success(res, result.data, result.message);
      }
      return this.error(res, 'Not valid Input', 200, result.data);
    } catch (error) {
      console.error('Error in ItemsController.getDataChanges:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * Draft a description for the item being filled in. Writes nothing.
   *
   * The shop is spending its own money on this call - Posnic charges nothing
   * for AI and the key is theirs - so it is gated on item.write rather than
   * read: somebody who cannot edit an item has no reason to spend the shop's
   * balance drafting copy for one.
   */
  async aiTranslation(req, res) {
    try {
      if (req.user?.access?.item?.write === false)
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      await this.ensureContext(req);
      const context = { branchId: this.model?.branchId, licenseId: this.model?.licenseId };
      if (!context.branchId) return this.error(res, 'Branch context is required', 400);
      const result = await require('../services/ai-item-translation').draft(
        req.body || {},
        context
      );
      if (!result.status) return this.error(res, result.message, 400);
      return this.success(res, result.data, 'Translation ready for review');
    } catch (_) {
      return this.error(res, 'Could not suggest a translation. Try again.', 500);
    }
  }

  async pricePreview(req, res) {
    try {
      return this.success(res, require('../services/item-price-preview').preview(req.body || {}));
    } catch (error) {
      return this.error(res, error.message, 400);
    }
  }

  async aiDescription(req, res) {
    try {
      if (req.user?.access?.item?.write === false) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      await this.ensureContext(req);
      const context = {
        branchId: this.model?.branchId || req.body?.branch_id || null,
        licenseId: this.model?.licenseId || null,
      };
      if (!context.branchId) return this.error(res, 'Branch context is required', 400);

      const result = await itemDescription.draft(req.body || {}, context);
      if (!result.status) {
        /* ai.service answers one sentence for every kind of refusal, so
           there is nothing here to tell apart. 400 and the message it gave:
           a shop with no key, no provider or no budget left all need the
           words rather than the status code. */
        return this.error(res, result.message, 400);
      }
      return this.success(res, result.data, 'Description drafted');
    } catch (error) {
      console.error('Error in aiDescription:', error);
      return this.error(res, 'Could not draft a description', 500);
    }
  }

  /**
   * Estimate the nutrition of the dish being filled in. Writes nothing.
   *
   * Same gate as aiDescription - the shop is spending its own AI balance, so
   * somebody who cannot edit an item has no reason to spend it - and the same
   * contract: the answer lands in form fields a person reviews and saves.
   *
   * Nothing here can produce a health claim. The service asks only for
   * numbers and recipe facts, and cleans the reply through the same filter
   * the write path uses, so a model that volunteers "keto" has volunteered a
   * value with nowhere to land. See utils/dish-facts.js.
   */
  async aiDishFacts(req, res) {
    try {
      if (req.user?.access?.item?.write === false) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      await this.ensureContext(req);
      const context = {
        branchId: this.model?.branchId || req.body?.branch_id || null,
        licenseId: this.model?.licenseId || null,
      };
      if (!context.branchId) return this.error(res, 'Branch context is required', 400);

      const result = await dishFactsDraft.draft(req.body || {}, context);
      if (!result.status) return this.error(res, result.message, 400);
      return this.success(res, result.data, 'Nutrition estimated');
    } catch (error) {
      console.error('Error in aiDishFacts:', error);
      return this.error(res, 'Could not estimate the nutrition', 500);
    }
  }

  /**
   * The estimates waiting to be confirmed, with what each would publish.
   */
  async estimatedDishes(req, res) {
    try {
      if (req.user?.access?.item?.write === false) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }
      await this.ensureContext(req);
      const branchId = this.model?.branchId || req.query?.branch_id || null;
      const licenseId = this.model?.licenseId || null;
      if (!branchId) return this.error(res, 'Branch context is required', 400);

      const result = await this.service.repository.estimatedDishes(
        { branchId, categoryId: req.query?.category_id || null },
        { licenseId }
      );
      if (!result.status) return this.error(res, result.message, 400);
      return this.success(res, result.data, 'OK');
    } catch (error) {
      console.error('Error in estimatedDishes:', error);
      return this.error(res, 'Could not read the estimates', 500);
    }
  }

  /**
   * A person stands behind those numbers, so they may be published.
   *
   * Gated on item.write because it is a write - and because publishing a
   * health claim about food is exactly the decision that should belong to
   * somebody allowed to edit the catalogue.
   */
  async confirmNutrition(req, res) {
    try {
      if (req.user?.access?.item?.write === false) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }
      await this.ensureContext(req);
      const licenseId = this.model?.licenseId || null;

      const ids = (req.body && req.body.item_ids) || [];
      if (!Array.isArray(ids) || !ids.length) {
        return this.error(res, 'Which dishes?', 400);
      }
      /* A cap, because this is an updateMany driven by a list from a page.
         The review screen reads at most a thousand rows, so a request longer
         than that is not the screen asking. */
      if (ids.length > 1000) {
        return this.error(res, 'Too many dishes in one request', 400);
      }

      const result = await this.service.repository.confirmEstimatedNutrition(ids, { licenseId });
      if (!result.status) return this.error(res, result.message, 400);
      return this.success(res, result.data, result.message);
    } catch (error) {
      console.error('Error in confirmNutrition:', error);
      return this.error(res, 'Could not confirm the nutrition', 500);
    }
  }

  /**
   * Which dishes a nutrition pass would touch.
   *
   * Read before the pass so the screen can say "this will ask about 214
   * dishes" rather than starting and hoping. Gated on item.write like the
   * rest: it is the first step of a thing that spends the shop's money.
   */
  async dishesWantingNutrition(req, res) {
    try {
      if (req.user?.access?.item?.write === false) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }
      await this.ensureContext(req);
      const branchId = this.model?.branchId || req.query?.branch_id || null;
      const licenseId = this.model?.licenseId || null;
      if (!branchId) return this.error(res, 'Branch context is required', 400);

      const result = await this.service.repository.dishesWantingNutrition(
        { branchId, categoryId: req.query?.category_id || null },
        { licenseId }
      );
      if (!result.status) return this.error(res, result.message, 400);
      return this.success(res, result.data, 'OK');
    } catch (error) {
      console.error('Error in dishesWantingNutrition:', error);
      return this.error(res, 'Could not read the menu', 500);
    }
  }

  /**
   * Estimate ONE dish and store it as an estimate.
   *
   * One dish per call on purpose. A server-side job over three hundred dishes
   * is a thing that cannot be watched, cannot be stopped once it is spending,
   * and has to invent its own progress reporting; a client walking its own
   * list gets all three for free and stops the moment the screen is closed.
   *
   * The stored record says a machine said it, and that is set HERE rather
   * than taken from the caller - a guess must not be filable as the kitchen's
   * word. Nothing derived from it reaches a customer until somebody confirms.
   */
  async aiDishFactsFor(req, res) {
    try {
      if (req.user?.access?.item?.write === false) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }
      await this.ensureContext(req);
      const context = {
        branchId: this.model?.branchId || req.body?.branch_id || null,
        licenseId: this.model?.licenseId || null,
      };
      if (!context.branchId) return this.error(res, 'Branch context is required', 400);

      const itemId = String((req.body && req.body.item_id) || '').trim();
      if (!itemId) return this.error(res, 'Which dish?', 400);

      const drafted = await dishFactsDraft.draft(req.body || {}, context);
      if (!drafted.status) return this.error(res, drafted.message, 400);

      const stored = await this.service.repository.storeEstimatedDishFacts(
        itemId,
        drafted.data,
        context
      );
      if (!stored.status) return this.error(res, stored.message, 400);
      return this.success(res, { ...stored.data, claims: drafted.data.claims }, stored.message);
    } catch (error) {
      console.error('Error in aiDishFactsFor:', error);
      return this.error(res, 'Could not estimate the nutrition', 500);
    }
  }

  /**
   * Should the item screen offer an AI button at all?
   *
   * Answers a boolean and a reason, never a key and never a balance. A shop
   * with nothing configured gets `available: false` so the control is absent,
   * which is the difference between a feature this shop does not have and a
   * button that fails when pressed at a counter.
   */
  async aiAvailability(req, res) {
    try {
      await this.ensureContext(req);
      const context = {
        branchId: this.model?.branchId || req.query?.branch_id || null,
        licenseId: this.model?.licenseId || null,
      };
      if (!context.branchId) return this.success(res, { available: false, reason: 'no_branch' });

      /* available(), not availability(). It answers a boolean; the shape the
         screen reads is built here. */
      const available = await ai.available(context, undefined, 'item_description');
      return this.success(res, { available: available === true });
    } catch (error) {
      console.error('[ai] aiAvailability failed, so the button will stay hidden:', error);
      /* Absent, not broken: a screen that cannot ask should simply not offer
         the button rather than show an error nobody can act on. */
      return this.success(res, { available: false, reason: 'error' });
    }
  }

  /**
   * What AI has cost this shop this month, per feature.
   *
   * The shop is spending its own money with its own provider, so it is
   * entitled to see the meter without leaving the settings page. Figures are
   * ours, computed from the token counts each call reported at list prices,
   * in the shop's own currency at a rounded rate; the provider's own
   * dashboard is the final word on the bill, and the settings card says so.
   *
   * Beside each feature: how many calls, and for live voice how many seconds
   * of open line those calls held, because a minute is what the provider
   * bills and what a shopkeeper can picture. With it, the limit the shop set
   * and what a minute of live voice costs, so the switch can say its price.
   */
  /**
   * The last few live voice calls, with what was heard and said on each.
   *
   * Owner: "watch my conversation via server. why noise cancel not working?
   * why keep saying ah.. yes.. aha.. i want know what trascribed in the
   * chat."
   *
   * The audio never touches this server, so until now nobody here could see
   * a call at all - which is why "it keeps answering the room" has been
   * argued about from the outside instead of read off the transcript. The
   * page hands its lines over with the meter tick; this is where they are
   * read back. Behind the staff door, like the spend meter next to it, and
   * scoped to the caller's own branch.
   */
  async aiVoiceCalls(req, res) {
    try {
      await this.ensureContext(req);
      const context = {
        branchId: this.model?.branchId || req.query?.branch_id || null,
        licenseId: this.model?.licenseId || null,
      };
      if (!context.branchId) return this.success(res, { calls: [] });
      const calls = await voiceMeter.recent(context, Number(req.query?.calls) || 5);
      return this.success(res, { calls });
    } catch (error) {
      console.error('Error in aiVoiceCalls:', error);
      return this.success(res, { calls: [] });
    }
  }

  async aiSpend(req, res) {
    try {
      res.set('Cache-Control', 'private, no-store');
      const { branchId, licenseId } = await this.ensureContext(req);
      const context = { branchId, licenseId };

      const [snapshot, settings] = await Promise.all([
        budget.monthlySnapshot(context),
        ai.settingsFor(context, 'voice_order_live'),
      ]);
      const { spend, currency, month, pending, voice, used, requests } = snapshot;
      const limit = settings.cap ? Math.round(Number(settings.cap) * 100) : 0;
      const room = limit * 1e6 - Math.round(used * 1e8);
      const features = Object.entries(spend.byFeature || {})
        .sort((a, b) => b[1] - a[1])
        .map(([feature, minor]) => {
          const detail = (spend.details && spend.details[feature]) || {};
          return {
            feature,
            /* Whole currency units with two decimals: the caller is a person
               reading a number, not code doing arithmetic on it. */
            spent: (minor / 100).toFixed(2),
            calls: Number(detail.calls) || 0,
            seconds: Number(detail.seconds) || 0,
          };
        });
      return this.success(res, {
        features,
        total: (spend.total / 100).toFixed(2),
        budget: {
          ...(requests ? { unconfirmed_requests: requests } : {}),
          month,
          pending,
          unconfirmed_voice: voice,
          counted: used,
          recorded: Math.round(spend.total * 1e6) / 1e8,
          remaining: limit ? Math.max(0, room) / 1e8 : null,
          exhausted: Boolean(limit && room <= 0),
        },
        managed_calls: spend.managedCalls,
        legacy_calls: spend.legacyCalls,
        currency: { code: currency.code, symbol: currency.symbol },
        cap: settings.cap ? Number(settings.cap).toFixed(2) : null,
        voice: {
          unconfirmed: voice,
          per_minute: (budget.voiceMinuteMinor(settings.model, currency.rate) / 100).toFixed(2),
        },
        approximate: true,
      });
    } catch (error) {
      console.error('Error in aiSpend:', error);
      /* A meter that cannot be read is not a broken settings page. */
      return this.success(res, { unavailable: true, features: [] });
    }
  }
}

module.exports = new ItemsController();
