const { isDemoMode } = require('../config/demo-mode');
const uploadsRoot = require('../utils/uploads-path');
// src/controllers/customers-refactored.controller.js
const asyncHandler = require('express-async-handler');
const CustomerService = require('../services/customer.service');
const { checkoutCustomerFields, matchesCheckoutForm } = require('../helpers/sales-search-fields');
const { validationResult } = require('express-validator');
const BaseController = require('./base.controller');
const Branch = require('../models/branch.model');
const { ObjectId } = require('mongodb');
const { ERROR_MESSAGES, DEFAULTS } = require('../constants/customers.constants');
const { normalizeBoolean } = require('../helpers/customers.helper');
const sessionFilterUtil = require('../utils/session-filter.util');

const BaseModel = require('../models/base.model');

const {
  walletSnapshot,
  walletMismatch,
  walletCurrency,
  walletUnitDifference,
  walletUnitConflict,
  withWalletWrite,
} = require('../helpers/customer-wallet');

function walletHandler(customerField, write) {
  return asyncHandler((req, res) =>
    withWalletWrite(
      req.tenantContext?.licenseId || req.user?.license || BaseModel.license,
      req.body?.[customerField],
      () => write(req, res)
    )
  );
}

// Expose only a permission-checked review, never the raw approval record.
function contactView(row) {
  if (!row || typeof row !== 'object') return row;
  const visible = { ...row };
  for (const key of ['creditLimitUnit', 'creditLimit', 'limitReview', 'savedLimit'])
    delete visible[key];
  return visible;
}

// The customer partial_balance flag grants credit. Only receipts and
// outstanding ledger entries establish a debt. Query one visible page at a time.
async function withDues(req, rows) {
  if (req.query?.includeDues !== '1' || !rows.length) return rows;
  const { canSeeCustomerDues } = require('../utils/access-resolver');
  if (!canSeeCustomerDues(req.user)) return rows;
  const branchId =
    req.tenantContext?.branchId ||
    req.session?.selectedBranchId ||
    req.session?.branch_id ||
    req.user?.branch_id ||
    req.user?.branch?._id;
  const customerIds = rows.map((row) => row._id).filter(Boolean);
  if (!branchId || !customerIds.length) return rows;
  const Credit = require('../services/credit.service');
  const balances = await new Credit().balanceRows({ branchId, customerIds });
  const due = new Map(balances.map((row) => [String(row._id), row]));
  return rows.map((row) => {
    const balance = due.get(String(row._id));
    if (balance?.currencyReview) return { ...row, credit_due: null, credit_currency_review: true };
    return {
      ...row,
      credit_due: balance?.due ?? 0,
      ...(balance?.currencyCode && {
        credit_currency: balance.currencyCode,
        credit_digits: balance.currencyDigits,
      }),
    };
  });
}

function currencyConflict(res, difference) {
  return res.status(409).json({
    type: 'error',
    code: 'WALLET_UNIT_CONFLICT',
    message: 'Check the currency of the wallet and the outlet before continuing.',
    data: difference?.entry ? { walletCurrencyConflict: difference } : null,
  });
}

function walletConflict(res) {
  return res.status(409).json({
    type: 'error',
    code: 'WALLET_HISTORY_MISMATCH',
    message: 'Wallet history differs between tills. Check the original till before trying again.',
    data: null,
  });
}

/**
 * Customer Controller (Refactored)
 * Follows layered architecture: Route → Controller → Service → Repository → Model
 *
 * Responsibilities:
 * - Handle HTTP requests/responses
 * - Validate input
 * - Call service layer for business logic
 * - Format responses
 */
class CustomerController extends BaseController {
  constructor() {
    super();
    this.service = new CustomerService();
  }

  /**
   * Set request context (user, branch, license)
   */
  setRequestContext(req) {
    this.user = req.user;
    this.branch = req.branch;
    this.license = req.license;

    // Set BaseModel context for repositories
    if (req.user) {
      BaseModel.loggedUser = req.user._id;
      BaseModel.loggedUserName = req.user.username || req.user.name;
      BaseModel.license = req.tenantContext?.licenseId || req.license || req.user.license;

      // Checkout follows the signed-in till even when the lookup supplies a filter.
      const filterBranch =
        req.query?.picker === '1'
          ? undefined
          : req.query?.branch_id || req.query?.branch || req.body?.branch_id;
      const branchId =
        req.tenantContext?.branchId ||
        filterBranch ||
        req.session?.selectedBranchId ||
        req.user.branch_id ||
        req.user.branch?._id ||
        (Array.isArray(req.user.branch_access) && req.user.branch_access[0]?.branch_id);

      BaseModel.currentBranch = branchId;
    }
  }

  /**
   * Get all customers with pagination and filters
   * GET /api/customers
   */
  getCustomers = asyncHandler(async (req, res) => {
    this.setRequestContext(req);

    // Validate request
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return this.sendError(res, 'Validation failed', 400, errors.array());
    }

    // Parse query parameters
    const pageParam = parseInt(req.query.page);
    const page = pageParam && pageParam > 0 ? pageParam : 1;
    const limit = parseInt(req.query.limit) || 10;
    const search = req.query.search || '';
    const tier = req.query.tier || null;

    // Get branch_id - prioritize session selectedBranchId
    let branch_id =
      req.tenantContext?.branchId ||
      req.session?.selectedBranchId ||
      req.session?.branch_id ||
      req.query.branch_id ||
      req.query.branch;

    if (!branch_id && this.user) {
      // Use user's current branch if no branch specified
      branch_id =
        this.user.branch_id ||
        this.user.branch?._id ||
        this.user.default_branch_id ||
        (Array.isArray(this.user.branch_access) && this.user.branch_access[0]?.branch_id);
    }

    // Build filters - parse complex filters from query string
    let filters = {};

    // Parse filters JSON if provided
    if (req.query.filters) {
      try {
        const parsedFilters =
          typeof req.query.filters === 'string' ? JSON.parse(req.query.filters) : req.query.filters;
        filters = { ...parsedFilters };
      } catch (e) {
        console.error('Error parsing filters:', e);
      }
    }

    // Add basic filters
    if (search) filters.search = search;
    if (branch_id) filters.branch_id = branch_id;
    if (tier) filters.tier = tier;

    // Build options
    const options = {
      page,
      limit,
      sort: { created_date: -1 },
    };

    // Call service
    const result = await this.service.getAllCustomers(filters, options);

    if (result.status) {
      // Format response to match frontend expectations
      const responseData = {
        list: (await withDues(req, result.data.data || [])).map(contactView),
        total: result.data.total || 0,
        per_page: result.data.limit || limit,
        current_page: result.data.page || page,
        total_pages: result.data.totalPages || 0,
      };
      return this.sendResponse(res, responseData, result.message, 200);
    } else {
      return this.sendError(res, result.message, 400, null);
    }
  });

  /**
   * Get customer by ID
   * GET /api/customers/:id
   * GET /api/customers/getCustomerDetails?id=xxx (legacy)
   */
  getCustomer = asyncHandler(async (req, res) => {
    this.setRequestContext(req);

    // Support both params and query for legacy compatibility
    const id = req.params.id || req.query.id;

    if (!id) {
      return this.sendError(res, ERROR_MESSAGES.CUSTOMER_NOT_FOUND, 400, null);
    }

    // Call service
    const result = await this.service.getCustomerById(id);

    if (result.status) {
      const [customer] = await withDues(req, [result.data]);
      if (req.query?.includeDues === '1') {
        const Credit = require('../services/credit.service');
        const branch =
          req.tenantContext?.branchId ||
          req.session?.selectedBranchId ||
          req.session?.branch_id ||
          req.user?.branch_id ||
          req.user?.branch?._id;
        const limit = await new Credit().customerLimitReview(customer, branch, req.user, {
          includeSaved: true,
        });
        return this.sendResponse(
          res,
          {
            ...contactView(customer),
            limitReview: limit?.saved ? null : limit,
            savedLimit: limit?.saved ? limit : null,
            can_view_sales_report: this.checkPermission('report', 'read', req.user),
            can_view_recent_sales: this.checkPermission('sales', 'read', req.user),
          },
          result.message,
          200
        );
      }
      return this.sendResponse(res, contactView(customer), result.message, 200);
    } else {
      return this.sendError(res, result.message, 404, null);
    }
  });

  /**
   * Create new customer
   * POST /api/customers
   */
  createCustomer = asyncHandler(async (req, res) => {
    if (isDemoMode() && !this.checkPermission('customer', 'write', req.user))
      return res.sendStatus(403);
    this.setRequestContext(req);

    // Validate request
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return this.sendError(res, 'Validation failed', 400, errors.array());
    }

    // Extract customer data from request body (matching old structure)
    // Extract category information (matching PHP logic)
    const categoryId = req.body.customer_category || req.body.category_id;
    const referrerId = req.body.customer_referrer_id || req.body.referrer_id;

    // Determine GST status based on type and number (matching PHP logic)
    const gstType = req.body.gst_type || '';
    const gstNumber = req.body.gstin_number || req.body.gst_number || '';
    const gstStatus =
      (gstType && gstType !== 'consumer') || gstNumber ? 'enable' : req.body.gst || DEFAULTS.GST;

    const customerData = {
      name: req.body.name,
      email: req.body.email || '',
      date_of_birth: req.body.date_of_birth || '',
      phone: req.body.phone || '',
      allow_shared_phone: normalizeBoolean(req.body.allow_shared_phone),
      alternatePhone: req.body.alternatePhone,
      address: req.body.address || '',
      city: req.body.city || '',
      state: req.body.state || '',
      country: req.body.country || DEFAULTS.COUNTRY,
      pincode: req.body.pincode,
      // Category fields - always set (empty string if not provided, matching PHP)
      category_id: categoryId ? new ObjectId(categoryId) : '',
      category_name: req.body.category_name || '',
      // Referrer fields - always set (empty string if not provided, matching PHP)
      referrer_id: referrerId ? new ObjectId(referrerId) : '',
      referrer_name: req.body.customer_referrer_name || req.body.referrer_name || '',
      // GST fields - auto-enable when gst_type is set or gst_number provided
      gst: gstStatus,
      gst_type: gstType,
      gst_number: gstNumber,
      /*
       * The registered business the invoice is made out to, when that is not
       * the customer's own name. A GSTIN belongs to an entity and the name
       * above it has to be that entity, or the invoice is not one the customer
       * can claim against.
       */
      company_name: req.body.company_name || '',
      notes: req.body.notes,
      tags: req.body.tags || [],
      balance: req.body.balance || DEFAULTS.BALANCE,
      partial_balance: normalizeBoolean(req.body.partial_balance),
    };

    // Add loyalty if requested (old structure has loyalty field)
    if (req.body.enableLoyalty || req.body.loyalty) {
      customerData.loyalty = req.body.loyalty || {
        points: DEFAULTS.LOYALTY_POINTS,
        pointsEarned: 0,
        pointsRedeemed: 0,
        tier: DEFAULTS.LOYALTY_TIER,
        lastUpdated: new Date(),
      };
    }

    // Add branch information with ObjectId conversion
    const branchId =
      req.body?.branch_id ||
      req.session?.selectedBranchId ||
      req.session?.branch_id ||
      this.user?.branch_id ||
      this.user?.branch?._id;

    let branchName =
      req.body?.branch_name ||
      this.user?.branch_name ||
      this.user?.branch?.name ||
      this.branch?.name ||
      '';

    // The form snapshot is only a precondition. Scope comes from authentication.
    const checkout = req.body.checkout_form;
    if (checkout !== undefined) {
      if (
        !isDemoMode() ||
        !req.tenantContext?.validated ||
        !this.checkPermission('customer', 'read', req.user) ||
        !this.checkPermission('sales', 'write', req.user) ||
        checkout?.branch !== String(req.tenantContext.branchId) ||
        String(branchId) !== String(req.tenantContext.branchId)
      )
        return res.sendStatus(403);
    }

    // Use branch defaults only for details the operator left blank.
    if (branchId && (checkout || !branchName || !req.body.country)) {
      try {
        const BaseModel = require('../models/base.model');
        const branchesCollection = await new BaseModel('branches').getCollection('branches');
        const branchDoc = await branchesCollection.findOne({
          _id: new ObjectId(branchId),
          license: req.tenantContext?.licenseId,
        });
        if (checkout) {
          if (!branchDoc) return res.sendStatus(403);
          const fields = checkoutCustomerFields(branchDoc);
          if (!matchesCheckoutForm(fields, checkout.fields, customerData)) {
            return res.status(409).json({ code: 'CHECKOUT_FIELDS_CHANGED', fields });
          }
        }
        if (branchDoc) {
          branchName ||= branchDoc.name || branchDoc.branch_name || '';
          if (!req.body.country && branchDoc.country) customerData.country = branchDoc.country;
        }
      } catch (error) {
        if (checkout) return res.status(409).json({ code: 'CHECKOUT_FIELDS_UNAVAILABLE' });
        console.error('Error fetching branch name:', error);
      }
    }

    if (branchId) {
      customerData.branch_id = new ObjectId(branchId);
      customerData.branch_name = branchName;
    }

    // Add created by and updated by information with ObjectId conversion
    if (this.user) {
      const userIdentifier = this.user.username || this.user.email;
      customerData.created_by = userIdentifier;
      customerData.updated_by = userIdentifier;

      if (this.user._id) {
        const userObjectId = new ObjectId(this.user._id);
        customerData.created_by_id = userObjectId;
        customerData.updated_by_id = userObjectId;
      }
    }

    // Add date field (same as created_date for compatibility)
    customerData.date = new Date();

    // Call service
    const result = await this.service.createCustomer(customerData);

    if (result.status) {
      return this.sendResponse(res, result.data, result.message, 201);
    } else {
      return this.sendError(res, result.message, 400, null);
    }
  });

  /**
   * Update customer
   * PUT /api/customers/:id
   */
  updateCustomer = asyncHandler(async (req, res) => {
    this.setRequestContext(req);

    // Validate request
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return this.sendError(res, 'Validation failed', 400, errors.array());
    }

    const { id } = req.params;

    // Extract update data
    const updateData = { ...req.body };
    if (req.body.allow_shared_phone !== undefined) {
      updateData.allow_shared_phone = normalizeBoolean(req.body.allow_shared_phone);
    }

    // Convert branch_id to ObjectId if present
    if (updateData.branch_id) {
      updateData.branch_id = new ObjectId(updateData.branch_id);
    }

    // Convert category_id to ObjectId if present (matching PHP logic)
    if (updateData.customer_category !== undefined || updateData.category_id !== undefined) {
      const categoryId = updateData.customer_category || updateData.category_id;
      updateData.category_id = categoryId ? new ObjectId(categoryId) : '';
      delete updateData.customer_category;
    }

    // Convert referrer_id to ObjectId if present (matching PHP logic)
    if (updateData.customer_referrer_id !== undefined || updateData.referrer_id !== undefined) {
      const referrerId = updateData.customer_referrer_id || updateData.referrer_id;
      updateData.referrer_id = referrerId ? new ObjectId(referrerId) : '';
      updateData.referrer_name =
        updateData.customer_referrer_name || updateData.referrer_name || '';
      delete updateData.customer_referrer_id;
      delete updateData.customer_referrer_name;
    }

    // Map gstin_number to gst_number if present
    if (updateData.gstin_number) {
      updateData.gst_number = updateData.gstin_number;
      delete updateData.gstin_number;
    }

    // PHP: 'partial_balance' => isset($data['partial_balance'])
    // Frontend checkbox sends "on" when checked, field absent when unchecked.
    // PHP always sets this as boolean; mirror that here.
    updateData.partial_balance = normalizeBoolean(req.body.partial_balance);

    // Add updated by information with ObjectId conversion
    if (this.user) {
      updateData.updated_by = this.user.username;
      if (this.user._id) {
        updateData.updated_by_id = new ObjectId(this.user._id);
      }
    }

    // Remove fields that shouldn't be updated directly
    delete updateData._id;
    delete updateData.license;
    delete updateData.created_date;
    delete updateData.created_by;
    delete updateData.created_by_id;

    // Call service
    const result = await this.service.updateCustomer(id, updateData);

    if (result.status) {
      return this.sendResponse(res, contactView(result.data), result.message, 200);
    } else {
      return this.sendError(res, result.message, 400, null);
    }
  });

  /**
   * Delete customer (soft delete)
   * DELETE /api/customers/:id
   */
  deleteCustomer = asyncHandler(async (req, res) => {
    this.setRequestContext(req);

    const { id } = req.params;

    // Call service
    const result = await this.service.deleteCustomer(id);

    if (result.status) {
      return this.sendResponse(res, result.data, result.message, 200);
    } else {
      return this.sendError(res, result.message, 404, null);
    }
  });

  /**
   * Bulk delete customers
   * POST /api/customers/bulk-delete
   */
  bulkDelete = asyncHandler(async (req, res) => {
    this.setRequestContext(req);

    const ids = req.body?.data || req.body?.ids;

    if (!ids || !Array.isArray(ids) || ids.length === 0) {
      return this.sendError(res, 'No customer IDs provided', 400, null);
    }

    // Call service
    const result = await this.service.bulkDeleteCustomers(ids);

    if (result.status) {
      return this.sendResponse(res, result.data, result.message, 200);
    } else {
      return this.sendError(res, result.message, 400, null);
    }
  });

  /**
   * Search customers
   * GET /api/customers/search
   */
  searchCustomers = asyncHandler(async (req, res) => {
    this.setRequestContext(req);

    const searchTerm = req.query.q || req.query.search;
    const pageParam = parseInt(req.query.page);
    const page = pageParam && pageParam > 0 ? pageParam : 1;
    const limit = parseInt(req.query.limit) || 10;
    const branchId = req.query.branch_id || null;

    if (!searchTerm) {
      return this.sendError(res, 'Search term is required', 400, null);
    }

    await require('../services/sale-customer').recover(
      await BaseModel.getDb(),
      {
        branchId: new ObjectId(branchId),
        license: new ObjectId(BaseModel.license),
      },
      searchTerm
    );
    const options = { page, limit, branchId };

    // Call service
    const result = await this.service.searchCustomers(searchTerm, options);

    if (result.status) {
      // Format response to match frontend expectations
      const responseData = {
        list: result.data.data || [],
        total: result.data.total || 0,
      };
      return this.sendResponse(res, responseData, result.message, 200);
    } else {
      return this.sendError(res, result.message, 400, null);
    }
  });

  /**
   * Legacy AJAX search endpoint
   * GET /api/customers/getCustomersAjaxList
   * PHP: getCustomersAjaxList()
   */
  getCustomersAjaxList = asyncHandler(async (req, res) => {
    if (isDemoMode() && !this.checkPermission('customer', 'read', req.user))
      return res.sendStatus(403);
    this.setRequestContext(req);

    const searchTerm = req.query.query || req.query.q || req.query.search;
    const pageParam2 = parseInt(req.query.page);
    const page = pageParam2 && pageParam2 > 0 ? pageParam2 : 1;
    const limit = parseInt(req.query.limit) || 100; // Increase limit for autocomplete

    // Get branch_id from current user context (not from query to prevent cross-branch access)
    const branchId = BaseModel.currentBranch || this.user?.branch_id || this.user?.branch?._id;

    // Checkout browsing needs only the fields used to choose a customer.
    if (req.query.picker === '1') {
      if (!this.checkPermission('customer', 'read', req.user)) return res.sendStatus(403);
      if (req.query.expectedBranch !== String(branchId)) return res.sendStatus(409);
      const term = searchTerm ?? '';
      if (typeof term !== 'string' || !Number.isSafeInteger(page) || !branchId)
        return this.sendError(res, 'Invalid customer lookup', 400, null);
      const result = await this.service.searchCustomers(term.trim(), {
        page,
        limit: 12,
        branchId,
        picker: true,
      });
      if (!result.status) return this.sendError(res, result.message, 400, null);
      return res.json({
        suggestions: result.data.data.map(({ _id, name, phone, nameMatch }) => ({
          id: String(_id),
          name: name || '',
          phone: phone || '',
          ...(['check', 'phone'].includes(nameMatch) ? { nameMatch } : {}),
        })),
        more: result.data.more,
      });
    }

    if (!searchTerm) {
      return this.sendError(res, 'Search term is required', 400, null);
    }

    const options = { page, limit, branchId };

    // Call service
    const result = await this.service.searchCustomers(searchTerm, options);

    if (result.status) {
      // Format response to match legacy frontend expectations
      // Return suggestions array with query including all required fields
      const formattedList = (result.data.data || []).map((customer) => ({
        id: customer._id?.toString() || customer.id,
        name: customer.name || '',
        email: customer.email || '',
        phone: customer.phone || '',
        country: customer.country || '',
        state: customer.state || '',
        gst_type: customer.gst_type || '',
        gst_number: customer.gst_number || '',
        address: customer.address || '',
        balance: customer.balance || 0,
        partial_balance: customer.partial_balance || false,
        // Price lists (V4): the category rides the suggestion so the sale
        // screen resolves pricing at select time - no async fallback race
        // between selecting a customer and scanning the first item.
        category_id: customer.category_id?.toString() || '',
      }));

      // Return in the format expected by autocomplete: { query, suggestions }
      return res.json({
        query: searchTerm,
        suggestions: formattedList,
      });
    } else {
      return this.sendError(res, result.message, 400, null);
    }
  });

  /**
   * Get customer summary with sales statistics
   * GET /api/customers/:id/summary
   */
  getCustomerSummary = asyncHandler(async (req, res) => {
    this.setRequestContext(req);

    const { id } = req.params;

    // Call service
    const result = await this.service.getCustomerSummary(id);

    if (result.status) {
      return this.sendResponse(res, result.data, result.message, 200);
    } else {
      return this.sendError(res, result.message, 404, null);
    }
  });

  /**
   * Get customers by loyalty tier
   * GET /api/customers/tier/:tier
   */
  getCustomersByTier = asyncHandler(async (req, res) => {
    this.setRequestContext(req);

    const { tier } = req.params;
    const pageParam3 = parseInt(req.query.page);
    const page = pageParam3 && pageParam3 > 0 ? pageParam3 : 1;
    const limit = parseInt(req.query.limit) || 10;

    const options = { page, limit };

    // Call service
    const result = await this.service.getCustomersByTier(tier, options);

    if (result.status) {
      // Format response to match frontend expectations
      const responseData = {
        list: result.data.data || [],
        total: result.data.total || 0,
      };
      return this.sendResponse(res, responseData, result.message, 200);
    } else {
      return this.sendError(res, result.message, 400, null);
    }
  });

  /**
   * Add loyalty points
   * POST /api/customers/:id/loyalty/add
   */
  addLoyaltyPoints = asyncHandler(async (req, res) => {
    this.setRequestContext(req);

    const { id } = req.params;
    const { points, reason } = req.body;

    // Call service
    const result = await this.service.addLoyaltyPoints(id, points, reason);

    if (result.status) {
      return this.sendResponse(res, result.data, result.message, 200);
    } else {
      return this.sendError(res, result.message, 400, null);
    }
  });

  /**
   * Redeem loyalty points
   * POST /api/customers/:id/loyalty/redeem
   */
  redeemPoints = asyncHandler(async (req, res) => {
    this.setRequestContext(req);

    const { id } = req.params;
    const { points } = req.body;

    // Call service
    const result = await this.service.redeemLoyaltyPoints(id, points);

    if (result.status) {
      return this.sendResponse(res, result.data, result.message, 200);
    } else {
      return this.sendError(res, result.message, 400, null);
    }
  });

  /**
   * Get customer outstanding report
   * GET /api/customers/reports/outstanding
   */
  customerOutstandingReport = asyncHandler(async (req, res) => {
    this.setRequestContext(req);

    const pageParam4 = parseInt(req.query.page);
    const page = pageParam4 && pageParam4 > 0 ? pageParam4 : 1;
    const limit = parseInt(req.query.limit) || 10;
    const branchIds = req.query.branch_ids ? JSON.parse(req.query.branch_ids) : [];

    const filters = {};
    const options = { page, limit, branchIds };

    // Call service
    const result = await this.service.getOutstandingReport(filters, options);

    if (result.status) {
      return this.sendResponse(res, result.data, result.message, 200);
    } else {
      return this.sendError(res, result.message, 400, null);
    }
  });

  /**
   * Get data changes for synchronization
   * GET /api/customers/sync/changes
   */
  getDataChanges = asyncHandler(async (req, res) => {
    this.setRequestContext(req);

    const fromDate = req.query.from || new Date(0).toISOString();

    // Call service
    const result = await this.service.getDataChanges(fromDate);

    if (result.status) {
      return this.sendResponse(res, result.data, result.message, 200);
    } else {
      return this.sendError(res, result.message, 400, null);
    }
  });

  /**
   * Import customers from CSV/Excel
   * POST /api/customers/import
   * POST /api/customers/customersImport (legacy)
   */
  importCustomers = asyncHandler(async (req, res) => {
    this.setRequestContext(req);

    // Handle multiple request body formats from frontend
    const customersData = req.body.result || req.body.customers || req.body.data || [];

    if (!Array.isArray(customersData) || customersData.length === 0) {
      return this.sendError(res, 'No customers to import', 400);
    }

    // Add branch context to each customer
    const branchId =
      req.user?.branch_id ||
      req.user?.branch?._id ||
      req.user?.default_branch_id ||
      (Array.isArray(req.user?.branch_access) && req.user.branch_access[0]?.branch_id);

    const branchName =
      req.user?.branch_name || req.user?.branch?.branch_name || req.user?.branch?.name || '';

    // Fetch branch details for country/state/city (matching PHP implementation)
    let branchCountry = 'India';
    let branchState = '';
    let branchCity = '';

    try {
      const branchesCollection = await new BaseModel('branches').getCollection('branches');
      const branchDoc = await branchesCollection.findOne({
        _id: new ObjectId(branchId),
        license: req.tenantContext?.licenseId,
      });
      if (branchDoc) {
        branchCountry = branchDoc.country || 'India';
        branchState = branchDoc.state || '';
        branchCity = branchDoc.city || '';
      }
    } catch (error) {
      console.error('Error fetching branch details for import:', error);
    }

    const customersWithContext = customersData.map((customer) => ({
      ...customer,
      branch_id: new ObjectId(branchId),
      branch_name: branchName,
      country: customer.country || branchCountry,
      state: customer.state || branchState,
      city: customer.city || branchCity,
      gst: customer.gst || 'disable',
      gst_type: customer.gst_type || 'consumer',
      gst_number: customer.gst_number || '',
      partial_balance: customer.partial_balance || false,
      balance: customer.balance || 0.0,
      created_by: req.user?.name || req.user?.username || req.user?.email || '',
      created_by_id: req.user?._id ? new ObjectId(req.user._id) : undefined,
    }));

    // Call service with branch_id for duplicate checking
    const result = await this.service.importCustomers(customersWithContext, branchId);

    if (result.status) {
      return this.sendResponse(res, result.data, result.message, 200);
    } else {
      return this.sendError(res, result.message, 400, result.data);
    }
  });

  /**
   * Legacy alias for customersImport route
   */
  customersImport = asyncHandler(async (req, res) => {
    return this.importCustomers(req, res);
  });

  /**
   * Normalize export ID payloads from legacy frontend
   */
  normalizeExportIds(raw) {
    if (!raw) return [];

    if (Array.isArray(raw)) {
      return raw;
    }

    if (typeof raw === 'object') {
      const candidate = raw.data !== undefined ? raw.data : raw.ids;
      if (candidate !== undefined) {
        return this.normalizeExportIds(candidate);
      }

      const keys = Object.keys(raw || {});
      if (keys.length === 1) {
        const onlyKey = keys[0];
        try {
          const parsed = JSON.parse(onlyKey);
          if (Array.isArray(parsed)) {
            return parsed;
          }
        } catch (e) {
          // fall through
        }
      }

      const values = Object.values(raw);
      if (values.length > 0 && values.every((v) => typeof v === 'string')) {
        return values;
      }
    }

    if (typeof raw === 'string') {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          return parsed;
        }
        return [parsed];
      } catch (e) {
        return [raw];
      }
    }

    return [raw];
  }

  /**
   * Export customers data
   * POST /api/customers/export
   * POST /api/customers/exportCustomers (legacy)
   * POST /api/customers/exportcustomers (legacy lowercase)
   */
  exportCustomers = asyncHandler(async (req, res) => {
    this.setRequestContext(req);

    // Normalize various legacy payload formats
    const idsArray = this.normalizeExportIds(req.body);

    // Build filters for export
    const filters = req.body.filters || {};

    // If IDs are provided, add them to filters
    if (idsArray && idsArray.length > 0) {
      filters.ids = idsArray;
    }

    // Call service
    const result = await this.service.exportCustomers(filters);

    if (result.status) {
      return this.sendResponse(res, result.data, result.message, 200);
    } else {
      return this.sendError(res, result.message, 400, null);
    }
  });

  /**
   * Get customer payment details
   * GET /api/customers/:id/payment-details
   */
  getPaymentDetails = asyncHandler(async (req, res) => {
    this.setRequestContext(req);

    const { id } = req.params;

    // Call service
    const result = await this.service.getPaymentDetails(id);

    if (result.status) {
      return this.sendResponse(res, result.data, result.message, 200);
    } else {
      return this.sendError(res, result.message, 404, null);
    }
  });

  /**
   * Get customer transactions
   * GET /api/customers/:id/transactions
   */
  getTransactions = asyncHandler(async (req, res) => {
    this.setRequestContext(req);

    const { id } = req.params;
    const pageParam5 = parseInt(req.query.page);
    const page = pageParam5 && pageParam5 > 0 ? pageParam5 : 1;
    const limit = parseInt(req.query.limit) || 10;

    const options = { page, limit };

    // Call service
    const result = await this.service.getTransactions(id, options);

    if (result.status) {
      return this.sendResponse(res, result.data, result.message, 200);
    } else {
      return this.sendError(res, result.message, 404, null);
    }
  });

  /**
   * Update customer preferences
   * PUT /api/customers/:id/preferences
   */
  updatePreferences = asyncHandler(async (req, res) => {
    this.setRequestContext(req);

    const { id } = req.params;
    const { preferences } = req.body;

    // Call service
    const result = await this.service.updatePreferences(id, preferences);

    if (result.status) {
      return this.sendResponse(res, result.data, result.message, 200);
    } else {
      return this.sendError(res, result.message, 404, null);
    }
  });

  /**
   * Alias for backward compatibility
   */
  getAll = asyncHandler(async (req, res) => {
    return this.getCustomers(req, res);
  });

  /**
   * Legacy delete endpoint for PosnicPro compatibility
   */
  delete = asyncHandler(async (req, res) => {
    return this.bulkDelete(req, res);
  });

  /**
   * PHP: customerPaymentDetails()
   * Get customer balance and sales payment details
   * GET /customers/customerPaymentDetails?customer_id=xxx
   */
  customerPaymentDetails = asyncHandler(async (req, res) => {
    this.setRequestContext(req);

    const { customer_id } = req.query;

    if (!customer_id) {
      return this.sendError(res, 'Customer ID is required', 400);
    }

    let result;
    if (req.query.browse === '1') {
      const { canSeeFinancials, moduleAccessAllowed } = require('../utils/access-resolver');
      const { assignedBranches, includesBranch } = require('../utils/assigned-branches');
      const { branch_id } = require('../utils/record-scope').requestScope(req);
      const allowed = assignedBranches(req.user, { validated: true, branchId: branch_id });
      if (
        !canSeeFinancials(req.user) ||
        !moduleAccessAllowed(req.user, 'customer', 'read') ||
        !includesBranch(allowed, branch_id)
      )
        return this.sendError(res, 'History unavailable', 403);
      const { search = '', after = '' } = req.query;
      if (
        !ObjectId.isValid(customer_id) ||
        typeof search !== 'string' ||
        search.length > 128 ||
        typeof after !== 'string' ||
        (after && !ObjectId.isValid(after))
      ) {
        return this.sendError(res, 'Invalid bill search', 400);
      }
      result = await this.service.getPaymentDetails(customer_id, {
        browse: true,
        search: search.trim(),
        after,
        branchId: branch_id,
      });
    } else {
      result = await this.service.getPaymentDetails(customer_id);
    }

    if (result.status) {
      return this.sendResponse(res, result.data, result.message, 200);
    } else {
      return this.sendError(res, result.message, 404, null);
    }
  });

  /**
   * PHP: transactionDetails()
   * Get customer transaction details
   */
  transactionDetails = asyncHandler(async (req, res) => {
    this.setRequestContext(req);

    const limit = parseInt(req.query.limit) > 0 ? parseInt(req.query.limit) : 5;
    const page = parseInt(req.query.page) > 0 ? parseInt(req.query.page) : 1;
    const options = { limit, page, sort: { _id: -1 } };

    // Handle branch[] array parameter
    let branchid = req.query.branch;
    if (!branchid && req.query['branch[]']) {
      branchid = req.query['branch[]'];
    }

    const data = {
      customer_id: req.query.customer_id,
      branchid: branchid,
    };

    try {
      // Set BaseModel context
      const BaseModel = require('../models/base.model');
      if (req.user && req.user.license) {
        BaseModel.license = req.user.license;
      }

      // Get transaction collection
      const transactionCollection = await new BaseModel('transaction').getCollection('transaction');

      if (req.query.attachmentId !== undefined) {
        if (!this.checkPermission('customer', 'read', req.user)) return res.sendStatus(403);
        const { attachmentId, customer_id } = req.query;
        if (!ObjectId.isValid(attachmentId) || !ObjectId.isValid(customer_id)) {
          return res.sendStatus(400);
        }
        const { requestScope } = require('../utils/record-scope');
        const record = await transactionCollection.findOne(
          {
            ...requestScope(req),
            _id: new ObjectId(attachmentId),
            customer_id: new ObjectId(customer_id),
            is_deleted: { $ne: true },
          },
          { projection: { wallet_attachment: 1 } }
        );
        if (!record?.wallet_attachment) return res.sendStatus(404);
        res.set('Cache-Control', 'private, no-store');
        return res.json({ type: 'success', data: record.wallet_attachment });
      }

      // History is a report, separate from the one-row checkout balance lookup.
      // Recheck the snapshot on export in case another till has posted since opening it.
      const history = req.query.history;
      const checkout = history === 'checkout';
      let invoiceScope, invoicePage;
      let reportBranch, reviewScope, checkoutScope, checkoutBalance, checkoutUnit;
      const access = {};
      if (history) {
        const {
          canSeeFinancials,
          moduleAccessAllowed,
          isShopAdmin,
        } = require('../utils/access-resolver');
        const { assignedBranches, includesBranch } = require('../utils/assigned-branches');
        const { requestScope } = require('../utils/record-scope');
        const forbidden = () =>
          res.status(403).json({ type: 'error', message: 'History unavailable' });
        if (!moduleAccessAllowed(req.user, 'customer', 'read') || !canSeeFinancials(req.user))
          return forbidden();
        const report = moduleAccessAllowed(req.user, 'report', 'read');
        if (history === 'csv' && !report) return forbidden();
        const { branch_id, license } = requestScope(req);
        const allowed = assignedBranches(req.user, { validated: true, branchId: branch_id });
        const selected = [branchid].flat().filter(Boolean);
        if (selected.some((id) => !ObjectId.isValid(id) || !includesBranch(allowed, id)))
          return forbidden();
        // Inspect only the active outlet. A multi-outlet report can include
        // historical rows that have no known branch or currency.
        if (
          report &&
          isShopAdmin(req.user) &&
          selected.length === 1 &&
          String(selected[0]) === String(branch_id)
        ) {
          reviewScope = {
            license: { $in: [license, String(license)] },
            branch_id,
            customer_id: new ObjectId(data.customer_id),
          };
        }
        if (report && ['view', 'csv'].includes(history) && req.query.invoices === '1') {
          const outlets = selected.length ? selected : allowed;
          invoiceScope = {
            license: { $in: [license, String(license)] },
            branch_id: outlets
              ? { $in: outlets.flatMap((id) => [new ObjectId(id), String(id)]) }
              : { $exists: true, $ne: null },
            customer_id: new ObjectId(data.customer_id),
          };
        }
        if (['review', 'reference'].includes(history) && !reviewScope) return forbidden();
        if (checkout) {
          if (selected.length !== 1 || String(selected[0]) !== String(branch_id))
            return forbidden();
          checkoutScope = { license, branch_id, customer_id: new ObjectId(data.customer_id) };
          res.set('Cache-Control', 'private, no-store');
        }
        data.branchid = selected.length ? selected : allowed;
        if (allowed && !allowed.length) return forbidden();
        const CustomerRepository = require('../repositories/customer.repository');
        const customer = await new CustomerRepository().findById(data.customer_id);
        if (!customer) return forbidden();
        reportBranch = branch_id;
        access.wallet_mismatch = await walletMismatch(customer, transactionCollection, license);
        if (checkout) checkoutBalance = customer.balance;
        if (['csv', 'review', 'checkout', 'reference'].includes(history) && access.wallet_mismatch)
          return walletConflict(res);
        access.can_export = report && !access.wallet_mismatch;
      }

      // Build filter
      const filters = {
        customer_id: new ObjectId(data.customer_id),
      };

      // Add license filter - handle both string and ObjectId formats
      if (BaseModel.license) {
        const licenseId = BaseModel.license.toString();
        filters.$or = [{ license: licenseId }, { license: new ObjectId(licenseId) }];
      }

      // Add branch filter only if branchid is provided
      // Include records with null branch_id or matching branch_id
      if (data.branchid && data.branchid.length > 0) {
        const branchIds = Array.isArray(data.branchid)
          ? data.branchid.map((id) => new ObjectId(id))
          : [new ObjectId(data.branchid)];
        filters.$and = [
          {
            $or: [{ branch_id: null }, { branch_id: { $in: branchIds } }],
          },
        ];
      }

      if (history && !access.wallet_mismatch && reportBranch) {
        const outlet = await walletCurrency(
          await new BaseModel('branches').getCollection('branches'),
          reportBranch,
          BaseModel.license
        );
        const difference = await walletUnitDifference(
          transactionCollection,
          data.customer_id,
          BaseModel.license,
          reportBranch,
          outlet,
          checkoutScope || filters
        );
        if (checkout) {
          if (difference || !(outlet?.currencyCode || outlet?.currencySymbol))
            return currencyConflict(res);
          checkoutUnit = outlet;
        }
        const from = difference?.entry?.code;
        const to = difference?.outlet?.code;
        const compare = reviewScope && from && to && from !== to && !difference.unverified;
        if (history === 'reference') {
          res.set('Cache-Control', 'private, no-store');
          if (!compare || req.query.from !== from || req.query.to !== to)
            return currencyConflict(res);
          const reference = await require('../helpers/currency-reference').compare(from, to);
          return res.status(200).json({ type: 'success', data: { reference } });
        }
        if (history === 'view' && compare) difference.canCompare = true;
        if (history === 'review') {
          // Recheck on each page. Never fall through to the ordinary report,
          // including if the original conflict was resolved on another till.
          res.set('Cache-Control', 'private, no-store');
          if (!difference?.unverified || !reviewScope) return currencyConflict(res, difference);
          const size = 5;
          if (!Number.isSafeInteger(page * size)) return res.sendStatus(400);
          const rows = await transactionCollection
            .find(
              {
                ...reviewScope,
                wallet_unit_v1: { $ne: true },
                amount: { $ne: 0 },
                is_deleted: { $ne: true },
              },
              { projection: { _id: 0, date: 1, created_date: 1, type: 1, amount: 1 } }
            )
            .sort({ _id: -1 })
            .skip((page - 1) * size)
            .limit(size + 1)
            .toArray();
          const entries = rows.slice(0, size).map((row) => ({
            date:
              row.date instanceof Date
                ? row.date
                : row.created_date instanceof Date
                  ? row.created_date
                  : null,
            type: ['in', 'out'].includes(row.type) ? row.type : null,
            amount: Number.isFinite(row.amount) ? row.amount : null,
          }));
          return res
            .status(200)
            .json({ type: 'success', data: { entries, page, more: rows.length > size } });
        }
        if (difference) {
          if (history === 'view' && difference.unverified && reviewScope)
            difference.canReview = true;
          return currencyConflict(res, difference);
        }
        if (checkout) {
          const outstanding = require('../helpers/outstanding-customers');
          const totals = await transactionCollection
            .aggregate(
              outstanding(checkoutScope, outlet, {
                totalsOnly: true,
                saleMatch: {
                  ...checkoutScope,
                  license: { $in: [checkoutScope.license, String(checkoutScope.license)] },
                  branch_id: { $in: [checkoutScope.branch_id, String(checkoutScope.branch_id)] },
                },
              })
            )
            .toArray();
          if (totals.some((row) => row.dueReview)) return currencyConflict(res);
          invoicePage = { totals, rows: [] };
        } else if (invoiceScope) {
          const outstanding = require('../helpers/outstanding-customers');
          const exportAll = history === 'csv';
          const result = await transactionCollection
            .aggregate(
              outstanding(
                invoiceScope.branch_id.$in
                  ? { ...invoiceScope, branch_id: { $in: [...invoiceScope.branch_id.$in, null] } }
                  : filters,
                outlet,
                { saleMatch: invoiceScope, skip: (page - 1) * limit, limit, exportAll }
              )
            )
            .toArray();
          const snapshot = exportAll
            ? {
                totals: result.length ? [result[0].totals] : [],
                rows: result.map((entry) => entry.row),
              }
            : result[0];
          if (!snapshot || snapshot.totals.some((row) => row.dueReview))
            return currencyConflict(res);
          invoicePage = snapshot;
        }
      }

      // Get paginated transactions
      const skip = (page - 1) * limit;

      const transactions = invoicePage
        ? invoicePage.rows
        : checkout
          ? []
          : await transactionCollection
              .find(filters, {
                projection: { 'wallet_attachment.content': 0, wallet_parent_v1: 0 },
              })
              .sort({ _id: -1 })
              .skip(skip)
              .limit(limit)
              .toArray();

      // Format transactions with string_date for frontend
      const formattedTransactions = transactions.map((txn) => {
        const date = txn.updated_date || txn.date || new Date();
        const dateObj = date instanceof Date ? date : new Date(date);

        // Format as MM/DD/YYYY HH:mm am/pm
        const month = String(dateObj.getMonth() + 1).padStart(2, '0');
        const day = String(dateObj.getDate()).padStart(2, '0');
        const year = dateObj.getFullYear();
        let hours = dateObj.getHours();
        const minutes = String(dateObj.getMinutes()).padStart(2, '0');
        const ampm = hours >= 12 ? 'pm' : 'am';
        hours = hours % 12 || 12;

        const string_date = `${month}/${day}/${year} ${String(hours).padStart(2, '0')}:${minutes} ${ampm}`;

        const { wallet_attachment, ...details } = txn;
        return {
          ...details,
          ...(wallet_attachment &&
          String(txn.branch_id) === String(req.user?.branch_id) &&
          this.checkPermission('customer', 'read', req.user)
            ? { has_wallet_image: true }
            : {}),
          string_date: txn.invoiceOnly && !txn.date ? null : string_date,
        };
      });

      const total = invoicePage
        ? invoicePage.totals[0]?.count || 0
        : checkout
          ? 0
          : await transactionCollection.countDocuments(filters);

      // Aggregate amounts
      const aggregateResult = invoicePage
        ? invoicePage.totals
        : await transactionCollection
            .aggregate([
              { $match: filters },
              {
                $group: {
                  _id: null,
                  totalInAmount: {
                    $sum: { $cond: [{ $eq: ['$type', 'in'] }, '$amount', 0] },
                  },
                  totalOutAmount: {
                    $sum: { $cond: [{ $eq: ['$type', 'out'] }, '$amount', 0] },
                  },
                  totalPendingAmount: { $sum: '$pending' },
                },
              },
              {
                $addFields: {
                  totalAmountDue: { $subtract: ['$totalInAmount', '$totalOutAmount'] },
                },
              },
            ])
            .toArray();

      const totals =
        aggregateResult.length > 0
          ? aggregateResult[0]
          : {
              totalInAmount: 0,
              totalOutAmount: 0,
              totalAmountDue: 0,
              totalPendingAmount: 0,
            };

      // A till needs the verified numbers only, never a history row or an attachment.
      if (checkout) {
        const wallet = totals.totalAmountDue;
        const pending = totals.totalPendingAmount;
        const money = require('../utils/currency');
        if (
          !Number.isFinite(wallet) ||
          !Number.isFinite(pending) ||
          (wallet > 0 &&
            (!Number.isFinite(checkoutBalance) ||
              money.toMinor(wallet, checkoutUnit) !== money.toMinor(checkoutBalance, checkoutUnit)))
        ) {
          return walletConflict(res);
        }
        return res.status(200).json({
          type: 'success',
          data: {
            wallet,
            pending,
            currencyDigits: checkoutUnit.currencyDigits,
            currencyCode: checkoutUnit.currencyCode,
            currencySymbol: checkoutUnit.currencySymbol,
          },
        });
      }

      const responseData = {
        ...access,
        pending: totals.totalPendingAmount || 0,
        wallet: totals.totalAmountDue || 0,
        in: totals.totalInAmount || 0,
        out: totals.totalOutAmount || 0,
        table: {
          status: true,
          data: {
            total,
            current_page: invoicePage && history === 'csv' ? 1 : page,
            total_pages:
              invoicePage && history === 'csv' ? Number(total > 0) : Math.ceil(total / limit),
            per_page: invoicePage && history === 'csv' ? total : limit,
            list: formattedTransactions,
          },
          message: 'success',
        },
      };

      return res.status(200).json({
        type: 'success',
        message: 'get detail successfully',
        data: responseData,
      });
    } catch (error) {
      return res.status(500).json({
        type: 'error',
        message: error.message,
        data: null,
      });
    }
  });

  /**
   * PHP: transaction()
   * Create customer transaction (wallet transaction)
   * POST /customers/transaction
   */
  transaction = walletHandler('id', async (req, res) => {
    this.setRequestContext(req);

    try {
      const { id, amount, date, description, type, sale_id, transaction_image } = req.body;

      if (!id || !amount) {
        return res.status(400).json({
          type: 'error',
          message: 'Customer ID and amount are required',
          data: null,
        });
      }

      // Set BaseModel context
      const BaseModel = require('../models/base.model');
      if (req.user && req.user.license) {
        BaseModel.license = req.user.license;
      }

      if (
        req.file &&
        (!this.checkPermission('customer', 'write', req.user) || !req.user?.branch_id)
      ) {
        return res.sendStatus(403);
      }
      const customerCollection = await new BaseModel('customers').getCollection('customers');
      const CustomerRepository = require('../repositories/customer.repository');
      const customer = req.file
        ? await new CustomerRepository().findById(id)
        : await customerCollection.findOne({ _id: new ObjectId(id), license: BaseModel.license });

      if (!customer) {
        return res.status(404).json({
          type: 'error',
          message: 'Customer not found',
          data: null,
        });
      }

      // Get transaction collection
      const transactionCollection = await new BaseModel('transaction').getCollection('transaction');

      if (await walletMismatch(customer, transactionCollection, BaseModel.license))
        return walletConflict(res);

      // Create transaction document
      const transactionDate = date ? new Date(date) : new Date();

      // Fetch branch_name from DB if empty
      let branch_name = req.user?.branch_name || '';
      const userBranchId = req.user?.branch_id;
      if (userBranchId && !branch_name) {
        try {
          const branch = await (
            req.tenantContext
              ? Branch.findOne({ _id: userBranchId, license: req.tenantContext.licenseId })
              : Branch.findById(userBranchId)
          )
            .select('branch_name')
            .lean();
          if (branch?.branch_name) {
            branch_name = branch.branch_name.trim();
          }
        } catch (error) {
          console.error('Error fetching branch name:', error);
        }
      }

      // Keep evidence on the local ledger entry, like expense attachments.
      // It must not become a public upload or outlive a rejected insert.
      let attachment;
      if (req.file) {
        const bytes = req.file.buffer;
        let type;
        if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) type = 'image/png';
        if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) type = 'image/jpeg';
        if (!type || type !== req.file.mimetype.replace('image/jpg', 'image/jpeg')) {
          return res.status(400).json({ type: 'error', message: 'Choose a JPEG or PNG image.' });
        }
        attachment = { type, content: bytes.toString('base64') };
      }

      if (!userBranchId) return res.sendStatus(403);
      const outlet = await walletCurrency(
        await new BaseModel('branches').getCollection('branches'),
        userBranchId,
        BaseModel.license
      );
      if (
        !outlet ||
        !(outlet.currencyCode || outlet.currencySymbol) ||
        (await walletUnitConflict(
          transactionCollection,
          id,
          BaseModel.license,
          userBranchId,
          outlet
        ))
      ) {
        return currencyConflict(res);
      }

      const transactionDoc = {
        ...outlet,
        wallet_unit_v1: true,
        sale_id: sale_id || '',
        customer_id: new ObjectId(id),
        customer_name: customer.name || '',
        customer_phone: customer.phone || '',
        branch_id: req.user?.branch_id ? new ObjectId(req.user.branch_id) : null,
        branch_name: branch_name,
        amount: parseFloat(amount),
        type: type || 'in',
        pending: 0,
        description: description || 'Add transaction',
        transaction_image: attachment ? '' : transaction_image || '',
        ...(attachment ? { wallet_attachment: attachment } : {}),
        date: transactionDate,
        created_date: new Date(),
        updated_date: new Date(),
        license: BaseModel.license,
      };

      // Two offline tills can post different deposits from the same snapshot.
      // The reference is derived from the stored customer, never the request.
      // A missing or legacy history provides no evidence for reconciliation.
      const parent = customer.wallet_history?.manual_v1;
      if (
        !transactionDoc.sale_id &&
        transactionDoc.type === 'in' &&
        transactionDoc.amount > 0 &&
        transactionDoc.branch_id &&
        String(transactionDoc.branch_id) === String(customer.branch_id) &&
        typeof parent === 'string' &&
        /^[a-f0-9]{64}$/.test(parent)
      ) {
        transactionDoc.wallet_parent_v1 = parent;
      }

      // Insert transaction
      await transactionCollection.insertOne(transactionDoc);

      const snapshot = await walletSnapshot(transactionCollection, id, BaseModel.license);

      // Update customer balance
      await customerCollection.updateOne(
        { _id: new ObjectId(id), license: BaseModel.license },
        { $set: { ...snapshot, updated_date: new Date() } }
      );

      return res.status(200).json({
        type: 'success',
        message: 'Add transaction successfully',
        data: snapshot.balance,
      });
    } catch (error) {
      console.error('Error in transaction:', error);
      return res.status(500).json({
        type: 'error',
        message: error.message,
        data: null,
      });
    }
  });

  /**
   * DELETE /customers/deleteTransaction
   *
   * The route for this has been live and calling a method that was never
   * written, so the trash icon on a customer's transaction list returned 500
   * every time. Express did not catch it at startup because the route wraps
   * the call in an arrow function - the wrapper IS a function, so the server
   * boots clean and the TypeError waits for someone to press delete.
   *
   * WHY THIS IS SAFE TO WRITE, when reversing a money record usually is not:
   * the balance here is DERIVED, not maintained. `transaction` above computes
   * it as sum(in) - sum(out) over every transaction for the customer and $sets
   * the result. So a delete does not need bespoke reversal arithmetic that
   * could drift from the original - it removes the row and re-runs the exact
   * same derivation. Both paths use walletSnapshot.
   *
   * A transaction that belongs to a SALE is refused. The UI already shows a
   * link icon rather than a trash for those, but the server must not trust
   * that: deleting one would leave the sale believing it had been paid while
   * the customer's ledger says otherwise, and nothing would flag the gap.
   */
  deleteTransaction = walletHandler('customer_id', async (req, res) => {
    try {
      const { id, customer_id } = req.body || {};
      if (!id || !customer_id) {
        return res.status(400).json({
          type: 'error',
          message: 'Transaction id and customer id are required',
          data: null,
        });
      }

      if (!this.checkPermission('customer', 'delete', req.user)) {
        return this.sendError(res, 'Permission denied', 403);
      }
      const { license, branch_id } = require('../utils/record-scope').requestScope(req);
      const scope = {
        _id: new ObjectId(id),
        customer_id: new ObjectId(customer_id),
        license,
        branch_id,
      };
      const transactionCollection = await new BaseModel('transaction').getCollection('transaction');
      const existing = await transactionCollection.findOne(scope);
      if (existing?.sale_id) {
        return res.status(400).json({
          type: 'error',
          message: 'This transaction belongs to a sale. Cancel the sale instead.',
          data: null,
        });
      }

      const customerCollection = await new BaseModel('customers').getCollection('customers');
      const removals = await new BaseModel('recycle_bin').getCollection('recycle_bin');
      // An unfinished local removal has no target collection. It cannot
      // command a deletion on a peer or carry a copy of the customer's data.
      const pending = {
        ...scope,
        wallet_removal_pending: true,
        document_name: { $exists: false },
        '_syncMeta.src': { $exists: false },
      };
      if (!existing && !(await removals.findOne(pending))) {
        return res
          .status(404)
          .json({ type: 'error', message: 'Transaction not found', data: null });
      }
      const owner = { _id: scope.customer_id, license };
      const customer = await customerCollection.findOne(owner, {
        projection: { balance: 1, wallet_history: 1, '_syncMeta.src': 1 },
      });
      if (!customer)
        return res.status(404).json({ type: 'error', message: 'Customer not found', data: null });
      if (await walletMismatch(customer, transactionCollection, license))
        return walletConflict(res);

      const writeTogether = require('../utils/write-stock-movement');
      const snapshot = await writeTogether(async (options) => {
        if (existing) {
          const now = new Date();
          if (existing.updated_date instanceof Date && existing.updated_date > now)
            throw Error('order_changed');
          await removals.updateOne(
            pending,
            {
              $setOnInsert: {
                ...scope,
                body_discarded: true,
                wallet_removal_pending: true,
                updated_date: now,
              },
            },
            { ...options, upsert: true }
          );
          const deleted = await transactionCollection.deleteOne(
            {
              ...scope,
              sale_id: { $in: ['', null] },
              updated_date: existing.updated_date ?? null,
            },
            options
          );
          if (deleted.deletedCount !== 1) throw Error('order_changed');
        }
        const fresh = await walletSnapshot(
          transactionCollection,
          customer_id,
          license,
          null,
          options
        );
        const updated = await customerCollection.updateOne(
          owner,
          {
            $set: { ...fresh, updated_date: new Date() },
          },
          options
        );
        if (!updated.matchedCount) throw Error('order_changed');
        // Advance the incremental cursor even when both writes share a millisecond.
        const final = await removals.updateOne(
          pending,
          [
            {
              $set: {
                document_name: 'transaction',
                document_backup_date: '$$NOW',
                updated_date: { $max: ['$$NOW', { $add: ['$updated_date', 1] }] },
              },
            },
            { $unset: 'wallet_removal_pending' },
          ],
          options
        );
        if (!final.matchedCount) throw Error('order_changed');
        return fresh;
      });

      return res.status(200).json({
        type: 'success',
        message: 'Transaction deleted successfully',
        data: snapshot.balance,
      });
    } catch (error) {
      const changed = error.message === 'order_changed';
      if (!changed) console.error('Error in deleteTransaction:', error.name);
      return res.status(changed ? 409 : 500).json({
        type: 'error',
        code: changed ? 'WALLET_CHANGED' : 'WALLET_REMOVAL_FAILED',
        message: changed ? 'Refresh balance' : 'Unavailable',
        data: null,
      });
    }
  });

  /**
   * PHP: uploadTransactionImage()
   * Upload transaction image
   * POST /customers/uploadTransactionImage
   */
  uploadTransactionImage = asyncHandler(async (req, res) => {
    try {
      const path = require('path');
      const fs = require('fs');

      // If no file uploaded, return error
      if (!req.file || !req.file.originalname) {
        return res.status(400).json({
          type: 'error',
          message: 'No file uploaded',
          data: null,
        });
      }

      // Get file extension
      const fileExtension = path.extname(req.file.originalname);
      const allowedExtensions = ['.jpg', '.jpeg', '.png', '.gif', '.pdf'];

      if (!allowedExtensions.includes(fileExtension.toLowerCase())) {
        // Delete uploaded file
        fs.unlinkSync(req.file.path);
        return res.status(400).json({
          type: 'error',
          message: 'Invalid file type. Only JPG, PNG, GIF, and PDF are allowed.',
          data: null,
        });
      }

      // Generate unique filename matching PHP format
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, -5);
      const uniqueId = Math.random().toString(36).substring(2, 15);
      const fileName = `${timestamp}-posnic_category-${uniqueId}${fileExtension}`;

      // Use transaction_images folder as requested (without public folder)
      const uploadDir = path.join(uploadsRoot, 'transaction_images');

      // Ensure directory exists
      if (!fs.existsSync(uploadDir)) {
        fs.mkdirSync(uploadDir, { recursive: true });
      }

      // Move file to destination
      const oldPath = req.file.path;
      const newPath = path.join(uploadDir, fileName);
      fs.renameSync(oldPath, newPath);

      // Construct full URL dynamically based on request
      const protocol = req.protocol; // http or https
      const host = req.get('host'); // localhost:5000 or domain
      const imageUrl = `${protocol}://${host}/uploads/transaction_images/${fileName}`;

      console.log('[TRANSACTION IMAGE] Uploaded:', {
        fileName,
        uploadDir,
        fullPath: newPath,
        imageUrl,
      });

      // Return the full URL so it can be saved in database
      return res.status(200).json({
        type: 'success',
        message: 'Image uploaded successfully',
        data: imageUrl,
      });
    } catch (error) {
      console.error('Error in uploadTransactionImage:', error);
      return res.status(500).json({
        type: 'error',
        message: error.message,
        data: null,
      });
    }
  });

  /**
   * GET /customers/customerGraphicalReports
   * Get customer graphical reports (sales by day of week)
   * PHP: customers.php -> customerGraphicalReports()
   */
  async customerGraphicalReports(req, res) {
    try {
      this.setRequestContext(req);

      let startingDate = req.query.starting_date;
      let endingDate = req.query.ending_date;
      const branchIds = req.query.branch || req.query['branch[]'] || [];
      const customerId = req.query.field_input || '';

      // Apply session filtering if user has permission and dates are provided
      if (startingDate || endingDate) {
        const startDate = startingDate ? new Date(startingDate) : null;
        const endDate = endingDate ? new Date(endingDate) : null;

        const originalDateRange = {
          start_date: startDate || new Date(0),
          end_date: endDate || new Date(),
        };

        const filteredDateRange = await sessionFilterUtil.applySessionFilter(
          req,
          originalDateRange
        );

        // Update dates with filtered values
        startingDate = filteredDateRange.start_date;
        endingDate = filteredDateRange.end_date;
      } else {
      }

      // Check user access
      const userAccess = this.user?.access?.report?.read ?? false;
      if (!userAccess) {
        return res.status(403).json({
          type: 'error',
          message: 'Unauthorized',
          data: null,
        });
      }

      const result = await this.service.getCustomerGraphicalReports({
        branchIds: Array.isArray(branchIds) ? branchIds : [branchIds],
        startingDate,
        endingDate,
        customerId,
      });

      if (result.status) {
        return res.status(200).json({
          type: 'success',
          message: result.message,
          data: result.data,
        });
      } else {
        return res.status(404).json({
          type: 'error',
          message: result.message,
          data: result.data,
        });
      }
    } catch (error) {
      console.error('Error in customerGraphicalReports:', error);
      return res.status(500).json({
        type: 'error',
        message: error.message,
        data: null,
      });
    }
  }

  /**
   * GET /customers/customerOutstandingReportTable
   * Get customer outstanding report with pagination
   * PHP: customers.php -> customerOutstandingReportTable()
   */
  async customerOutstandingReportTable(req, res) {
    try {
      this.setRequestContext(req);

      const limit = parseInt(req.query.limit, 10) || 5;
      const page = parseInt(req.query.page, 10) || 1;
      // Tenant middleware reserves branch for the active session. Report filters
      // may narrow the user's assigned outlets without changing that session.
      // One scalar keeps the full selection through duplicate-parameter filtering.
      const outlets =
        typeof req.query.outlets === 'string' ? req.query.outlets.split(',') : req.query.outlets;
      const branchIds = outlets ?? req.query.branch ?? req.query['branch[]'] ?? [];
      const startingDate = req.query.starting_date;
      const endingDate = req.query.ending_date;
      const customerId = req.query.field_input || '';

      const { canViewOutstandingReport } = require('../utils/access-resolver');
      const selected = require('../helpers/customer-report-outlets').selectedOutlets(
        req,
        branchIds
      );
      if (
        !canViewOutstandingReport(req.user) ||
        !selected ||
        (outlets !== undefined && !selected.length)
      ) {
        return res.status(403).json({
          type: 'error',
          message: 'Unauthorized',
          data: null,
        });
      }

      const result = await this.service.getCustomerOutstandingReport({
        branchIds: selected,
        reportLicense: require('../utils/record-scope').requestScope(req, false).license,
        startingDate,
        endingDate,
        customerId,
        page,
        limit,
      });

      if (result.unitConflict) {
        return res.status(409).json({
          type: 'error',
          code: 'outlet_currency',
          message: 'Choose outlets with the same verified currency and decimal places.',
        });
      }
      if (result.status) {
        return res.status(200).json({
          type: 'success',
          message: 'Get Successfully',
          data: result.data,
        });
      } else {
        return res.status(404).json({
          type: 'error',
          message: 'Customer Details Not Found',
          data: result.data,
        });
      }
    } catch (error) {
      console.error('Error in customerOutstandingReportTable:', error);
      return res.status(500).json({
        type: 'error',
        message: error.message,
        data: null,
      });
    }
  }
}

module.exports = new CustomerController();
