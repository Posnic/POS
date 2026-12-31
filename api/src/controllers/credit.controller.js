'use strict';

const BaseController = require('./base.controller');
const CreditService = require('../services/credit.service');
const BaseModel = require('../models/base.model');
const acl = require('../utils/messaging-access');

class CreditController extends BaseController {
  constructor() {
    super();
    this.service = new CreditService();
  }

  _ctx(req) {
    const u = req.user || {};
    const t = req.tenantContext || {};
    return {
      branchId: t.branchId || u.branch_id || u.branchId || BaseModel.currentBranch || null,
      branchName: t.branchName || u.branch_name || BaseModel.currentBranchName || '',
      userName: u.name || u.username || u.email || '',
      currency: t.currency || u.currency_type || '',
    };
  }

  _canWrite(req) {
    return req.user?.access?.branch?.write !== false;
  }

  async replaceCustomerLimit(req, res) {
    if (!CreditService.canReviewLimit(req.user)) return this.error(res, 'Unauthorized', 403);
    try {
      const result = await this.service.replaceCustomerLimit(
        req.params.customerId,
        this._ctx(req).branchId,
        req.user,
        req.body
      );
      return this.success(res, result, 'Customer credit limit saved');
    } catch (error) {
      if (['CREDIT_POLICY_REVIEW', 'CUSTOMER_LIMIT_REVIEW'].includes(error.code))
        return this.error(res, 'Review the customer and outlet again.', 409);
      return this.error(res, 'Customer credit limit could not be verified.', 503);
    }
  }

  /** GET /credit/settings - this branch's credit + reminder rules. */
  async getSettings(req, res) {
    try {
      const ctx = this._ctx(req);
      const data = await this.service.getSettings(ctx.branchId, { review: true });
      return this.success(res, data, 'Credit settings');
    } catch (e) {
      console.error('Error in credit.getSettings:', e);
      return this.error(res, e.message, 500);
    }
  }

  /** PUT /credit/settings - save the credit + reminder rules. */
  async saveSettings(req, res) {
    try {
      if (!acl.allowed(req.user, 'manage_automation'))
        return this.error(res, 'Messaging permission required.', 403);
      if (
        [true, 'true'].includes(req.body?.reminder_enabled) &&
        !acl.allowed(req.user, acl.channelAction(req.body?.reminder_channel || 'sms'))
      )
        return this.error(res, 'Messaging permission required.', 403);
      if (!this._canWrite(req)) return this.error(res, 'Unauthorized', 403);
      const ctx = this._ctx(req);
      const data = await this.service.saveSettings(ctx.branchId, req.body || {}, ctx);
      return this.success(res, data, 'Credit settings saved');
    } catch (e) {
      if (e.code === 'CREDIT_POLICY_REVIEW')
        return this.error(res, e.message, 409, { code: e.code });
      console.error('Error in credit.saveSettings:', e);
      return this.error(res, e.message, 500);
    }
  }

  /** GET /credit/outstanding - customers who owe money (khata), most first. */
  async outstanding(req, res) {
    try {
      const ctx = this._ctx(req);
      const minDue = Number(req.query.minDue) || 0;
      const r = await this.service.outstanding(ctx.branchId, { minDue });
      return this.success(res, r.data, r.message);
    } catch (e) {
      console.error('Error in credit.outstanding:', e);
      return this.error(res, e.message, 500);
    }
  }

  /** GET /credit/check-limit?customerId=&amount= - would this credit sale fit? */
  async checkLimit(req, res) {
    try {
      const ctx = this._ctx(req);
      const { customerId, amount } = req.query || {};
      const r = await this.service.checkCreditLimit(customerId, Number(amount) || 0, ctx.branchId);
      return this.success(res, r, 'Credit limit check');
    } catch (e) {
      console.error('Error in credit.checkLimit:', e);
      return this.error(res, e.message, 500);
    }
  }

  /** POST /credit/reminder/:customerId - send one customer their reminder now. */
  async sendReminder(req, res) {
    try {
      if (!this._canWrite(req)) return this.error(res, 'Unauthorized', 403);
      const ctx = this._ctx(req);
      const settings = await this.service.getSettings(ctx.branchId);
      if (!acl.allowed(req.user, acl.channelAction(settings.reminder_channel || 'sms')))
        return this.error(res, 'Messaging permission required.', 403);
      const dryRun = (req.body || {}).dryRun === true || (req.body || {}).dryRun === 'true';
      const r = await this.service.sendReminder(req.params.customerId, {
        branchId: ctx.branchId,
        ctx,
        dryRun,
      });
      if (!r.status) return this.error(res, r.message, 400, r.data);
      return this.success(res, r.data, r.message);
    } catch (e) {
      console.error('Error in credit.sendReminder:', e);
      return this.error(res, e.message, 500);
    }
  }

  /** POST /credit/run-reminders - remind every outstanding customer (cron/manual). */
  async runReminders(req, res) {
    try {
      if (!this._canWrite(req)) return this.error(res, 'Unauthorized', 403);
      const ctx = this._ctx(req);
      const settings = await this.service.getSettings(ctx.branchId);
      if (
        !acl.allowed(req.user, acl.channelAction(settings.reminder_channel || 'sms')) ||
        !acl.allowed(req.user, 'send_bulk')
      )
        return this.error(res, 'Messaging permission required.', 403);
      const dryRun = (req.body || {}).dryRun === true || (req.body || {}).dryRun === 'true';
      const r = await this.service.runReminders(ctx.branchId, {
        ctx,
        dryRun,
        reviewed: req.body?.reviewed_outlet ?? null,
      });
      if (r.status === false) return this.error(res, r.message, 409, r.data);
      return this.success(res, r.data, r.message);
    } catch (e) {
      console.error('Error in credit.runReminders:', e);
      return this.error(res, e.message, 500);
    }
  }
}

module.exports = new CreditController();
