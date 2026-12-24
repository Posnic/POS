'use strict';

const BaseController = require('./base.controller');
const MessagingService = require('../services/messaging.service');
const BaseModel = require('../models/base.model');
const { reportPermissionError } = require('../utils/access-resolver');
const messagingAccess = require('../utils/messaging-access');

class MessagingController extends BaseController {
  constructor() {
    super();
    this.service = new MessagingService();
  }

  _ctx(req) {
    const u = req.user || {};
    const t = req.tenantContext || {};
    return {
      branchId: t.branchId || u.branch_id || u.branchId || BaseModel.currentBranch || null,
      branchName: t.branchName || u.branch_name || BaseModel.currentBranchName || '',
      userName: u.name || u.username || u.email || '',
    };
  }

  // Provider credentials require the explicit settings grant; branch write
  // access alone must never expose or change them.
  _canManageSettings(req) {
    const u = req.user || {};
    return messagingAccess.allowed(u, 'manage_settings');
  }

  _denied(res) {
    return this.error(res, 'Messaging permission required.', 403);
  }

  _reportContext(req) {
    const ctx = this._ctx(req);
    return {
      branchId: ctx.branchId,
      licenseId: req.tenantContext?.licenseId || req.user?.license || req.user?.license_id,
      userId: req.user?._id,
      source: 'messaging',
    };
  }

  // Check on demand, then again at submission. Opening a receipt never sends it.
  async manualReceipt(req, res) {
    const { channel, id } = req.params;
    if (
      !['whatsapp', 'sms', 'email'].includes(channel) ||
      !messagingAccess.allowed(req.user, 'send_' + channel)
    )
      return this._denied(res);
    const { ObjectId } = require('mongodb');
    const scope = req.tenantContext;
    if (
      scope?.validated !== true ||
      !(scope.branchId instanceof ObjectId) ||
      !(scope.licenseId instanceof ObjectId) ||
      typeof id !== 'string' ||
      !/^[a-f0-9]{24}$/i.test(id)
    )
      return this.error(res, 'Receipt unavailable.', 404);
    const outlet = scope.branchId;
    const license = scope.licenseId;
    const preview = require('../config/demo-mode').isDemoMode();
    if (preview && req.method !== 'GET')
      return this.error(res, 'Demo receipts cannot be sent.', 403);
    try {
      const db = await BaseModel.getDb();
      const branch = await db
        .collection('branches')
        .findOne({ _id: { $eq: outlet }, license: { $eq: license } });
      if (!branch || (!preview && branch.module_messaging_enable === false))
        return this.error(res, 'Enable Messaging for this branch first.', 400);
      let mail;
      if (!preview && channel === 'email') {
        // sales_mail is for automatic mail only. A manual send needs a real sender.
        mail = await require('../utils/email').resolveConfiguredShopTransport(branch);
        if (!mail.from || !mail.transporter || mail.transporter.options?.jsonTransport)
          return this.error(res, 'Set up email in Messaging first.', 400);
      } else if (!preview) {
        const config = await this.service.getSettings(outlet);
        if (
          channel === 'sms' &&
          !(branch.sales_sms === true && config.sms_enabled && config.sms_provider)
        )
          return this.error(res, 'Enable SMS receipts and configure an SMS provider first.', 400);
        if (channel === 'whatsapp') {
          if (!config.whatsapp_enabled)
            return this.error(
              res,
              'Open Messaging → Connections, enable WhatsApp and connect a sender. No receipt was sent.',
              400
            );
          // Match the explicit on values accepted by the branch receipt switch.
          // This does not opt customers into automatic delivery.
          if (![true, 1, '1', 'true'].includes(branch.whatsapp_receipt))
            return this.error(
              res,
              'In Messaging → Automatic messages, turn on “Offer WhatsApp receipt after a sale”. Automatic sending can stay off.',
              400
            );
          if (config.whatsapp_mode !== 'cloud' && config.whatsapp_transport !== 'connector') {
            const device = config.whatsapp_device_id || branch.whatsapp_device_id;
            const linked = require('../services/whatsapp.service');
            if (
              !device ||
              (linked.getConnectionStatus(device, outlet) !== 'connected' &&
                !linked.canResume(device, outlet))
            )
              return this.error(res, 'Connect WhatsApp in Messaging first.', 400);
          }
        }
      }
      const sale = await db.collection('sales').findOne(
        {
          _id: { $eq: ObjectId.createFromHexString(id) },
          branch_id: { $eq: outlet },
          license: { $eq: license },
          is_deleted: { $ne: true },
        },
        {
          projection: {
            customer_id: 1,
            customer_phone: 1,
            customer_email: 1,
            customer_name: 1,
            sales_id: 1,
            country_sort: 1,
            ...(channel === 'whatsapp' && req.method === 'GET' && branch.print_savings === true
              ? {
                  items: 1,
                  items_return: 1,
                  transferred_bill: 1,
                  sale_process: 1,
                  sales_total: 1,
                  items_total: 1,
                  grand_total: 1,
                  currencyCode: 1,
                  currency_code: 1,
                  currency_type: 1,
                  currency: 1,
                  currency_text: 1,
                  currencyDigits: 1,
                  currency_digits: 1,
                }
              : {}),
          },
        }
      );
      if (!sale) return this.error(res, 'Receipt unavailable.', 404);
      const number = String(sale.sales_id || id);
      if (req.method === 'GET') {
        const email = channel === 'email';
        const field = email ? 'email' : 'phone';
        let to = '';
        if (sale.customer_id && String(sale.customer_id) !== String(branch.default_customer)) {
          const { withBranchScope } = require('../services/branch-scope');
          const customer = await db
            .collection('customers')
            .findOne(
              withBranchScope(
                { _id: sale.customer_id, license, is_deleted: { $ne: true } },
                outlet
              ),
              { projection: { [field]: 1 } }
            );
          if (customer) to = customer[field] || '';
        }
        res.set('Cache-Control', 'no-store');
        return this.success(res, {
          to,
          ...(preview ? { preview: true } : {}),
          number,
          country: sale.country_sort || branch.sortname || '',
          ...(channel === 'whatsapp' && branch.print_savings === true
            ? {
                savingsCaption: require('../services/receipt-document.service').savingsCaption(
                  sale,
                  branch
                ),
              }
            : {}),
        });
      }
      if (channel !== 'email') {
        const phone = channel === 'sms' ? req.body?.customer_sms_fullphone : req.body?.phone_number;
        if (typeof phone !== 'string' || !/^\+?[1-9]\d{7,14}$/.test(phone))
          return this.error(res, 'Enter a valid phone number with country code.', 400);
        if (channel === 'sms') {
          req.body.customer_sms_id = id;
          req.body.customer_sms_name = sale.customer_name || 'Customer';
          return require('./settings.controller').salesSmsReceipt(req, res);
        }
        req.body.sale_id = id;
        return require('./whatsapp.controller').sendMessage(req, res);
      }
      const to = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
      if (!require('validator').isEmail(to))
        return this.error(res, 'Enter a valid email address.', 400);
      const file = await require('../services/receipt-document.service').prepare(id, outlet, {
        publish: false,
      });
      const result = await mail.transporter.sendMail({
        from: mail.from,
        to,
        subject: 'Receipt ' + number,
        text: 'Your receipt is attached.',
        attachments: [
          { filename: file.filename, content: file.buffer, contentType: 'application/pdf' },
        ],
      });
      if (
        !result.messageId ||
        result.rejected?.length ||
        !result.accepted?.some((a) => String(a.address || a).toLowerCase() === to.toLowerCase())
      )
        return this.error(res, 'Email submission unconfirmed. Check before retrying.', 502);
      return this.success(res, null, 'Receipt accepted by the email service.');
    } catch (_) {
      return this.error(
        res,
        req.method === 'GET'
          ? 'Could not load receipt. Check Messaging settings.'
          : 'Receipt submission unconfirmed. Check before retrying.',
        500
      );
    }
  }

  async testEmail(req, res) {
    if (!messagingAccess.allowed(req.user, 'send_email')) return this._denied(res);
    if (!this._canManageSettings(req)) return this._denied(res);
    const to = String(req.body?.to || '').trim();
    if (to.length > 254 || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(to))
      return this.error(res, 'Enter one valid test email address.', 400);
    try {
      const { ObjectId } = require('mongodb');
      const db = await BaseModel.getDb();
      const branch = await db.collection('branches').findOne({
        _id: new ObjectId(String(this._ctx(req).branchId)),
        license: { $eq: BaseModel.license },
      });
      if (!branch) return this.error(res, 'Branch not found.', 404);
      const { transporter, from } =
        await require('../utils/email').resolveConfiguredShopTransport(branch);
      if (transporter.options?.jsonTransport) throw new Error('Email sending is not configured.');
      const result = await transporter.sendMail({
        from,
        to,
        subject: 'Posnic email delivery test',
        text: 'This is a test from your Posnic email settings. No payment or action is required.',
      });
      if (
        !result.messageId ||
        result.rejected?.length ||
        !result.accepted?.some((a) => String(a.address || a).toLowerCase() === to.toLowerCase())
      )
        throw new Error('Submission not confirmed.');
      return this.success(
        res,
        { messageId: result.messageId },
        'Accepted by your email service. Check the inbox, spam folder and provider delivery logs.'
      );
    } catch (_) {
      return this.error(
        res,
        'Could not confirm email submission. Check saved credentials, sender verification, allowed server IPs and provider logs before retrying.',
        400
      );
    }
  }

  async emailSettings(req, res) {
    if (!this._canManageSettings(req)) return this._denied(res);
    try {
      const { ObjectId } = require('mongodb');
      const db = await BaseModel.getDb();
      const branch = await db.collection('branches').findOne({
        _id: new ObjectId(String(this._ctx(req).branchId)),
        license: { $eq: BaseModel.license },
      });
      if (!branch) return this.error(res, 'Branch not found.', 404);
      const service = require('../services/shop-email');
      const config =
        req.method === 'GET'
          ? service.publicConfig(await service.read(branch))
          : await service.save(branch, req.body || {});
      return this.success(res, config, 'Email settings saved.');
    } catch (error) {
      return this.error(res, error.message, 400);
    }
  }

  async reportSchedules(req, res) {
    if (!messagingAccess.allowed(req.user, 'manage_reports')) return this._denied(res);
    try {
      const rows = await require('../services/ask-posnic-schedule.service').list(
        this._reportContext(req)
      );
      return this.success(
        res,
        rows.filter((row) => row.source === 'messaging'),
        'Your report deliveries'
      );
    } catch (error) {
      return this.error(res, error.message, 400);
    }
  }

  async saveReportSchedule(req, res) {
    if (!messagingAccess.allowed(req.user, 'manage_reports')) return this._denied(res);
    try {
      const context = this._reportContext(req);
      const schedules = require('../services/ask-posnic-schedule.service');
      const input = req.body || {};
      if (input.id) {
        const row = (await schedules.list(context)).find(
          (row) => String(row._id) === String(input.id) && row.source === 'messaging'
        );
        if (!row) return this.error(res, 'Report delivery not found.', 404);
      }
      if (!['email', 'whatsapp', 'sms'].includes(input.channel))
        return this.error(res, 'Choose Email, WhatsApp or SMS.', 400);
      if (!messagingAccess.allowed(req.user, messagingAccess.channelAction(input.channel)))
        return this._denied(res);
      const denied = reportPermissionError(req.user, input.report);
      if (denied) return this.error(res, denied, 403);
      const moment = require('moment-timezone');
      if (!moment.tz.zone(input.timezone)) return this.error(res, 'Choose a valid time zone.', 400);
      const result = await schedules.save(context, { ...input, enabled: input.enabled === true });
      return this.success(
        res,
        result,
        input.enabled === true ? 'Report delivery enabled.' : 'Report delivery saved, switched off.'
      );
    } catch (error) {
      return this.error(res, error.message, error.status === 409 ? 409 : 400);
    }
  }

  async testReport(req, res) {
    if (!messagingAccess.allowed(req.user, 'manage_reports')) return this._denied(res);
    try {
      const schedules = require('../services/ask-posnic-schedule.service');
      const context = this._reportContext(req);
      const rows = await schedules.list(context);
      const row = rows.find(
        (r) => String(r._id) === String(req.params.id) && r.source === 'messaging'
      );
      if (!row) return this.error(res, 'Report delivery not found.', 404);
      if (!messagingAccess.allowed(req.user, messagingAccess.channelAction(row.channel)))
        return this._denied(res);
      const runner = require('../services/ask-posnic-runner.service');
      const denied = reportPermissionError(req.user, row.report);
      if (denied) return this.error(res, denied, 403);
      // The screen may predate a change made by another operator. Never use
      // client fields for delivery, only to match what the operator reviewed.
      const shown = req.body;
      if (
        !shown ||
        !(row.updated_at instanceof Date) ||
        !Number.isFinite(+row.updated_at) ||
        shown.revision !== row.updated_at.toISOString() ||
        ['destination', 'channel', 'report'].some((field) => shown[field] !== row[field])
      )
        return this.error(
          res,
          'Report delivery changed. Refresh and check the recipient before testing again.',
          409
        );
      const db = await BaseModel.getDb();
      const report = await runner.buildReport(row, new Date(), db);
      await runner.authorize(db, row, report);
      if (String(row.user_id) !== String(req.user._id))
        await runner.authorize(db, { ...row, user_id: String(req.user._id) }, report);
      // Preparation may outlive an edit or deletion. Never retarget a prepared report.
      const current = await db.collection(schedules.COLLECTION).findOne(
        {
          _id: row._id,
          license: String(context.licenseId),
          branch_id: String(context.branchId),
          source: 'messaging',
        },
        {
          projection: {
            updated_at: 1,
            destination: 1,
            user_id: 1,
            channel: 1,
            report: 1,
            enabled: 1,
          },
        }
      );
      if (
        !current ||
        !(row.updated_at instanceof Date && current.updated_at instanceof Date) ||
        +current.updated_at !== +row.updated_at ||
        ['destination', 'channel', 'report', 'user_id', 'enabled'].some(
          (field) => current[field] !== row[field]
        )
      )
        return this.error(
          res,
          'Report delivery changed. Refresh and check the recipient before testing again.',
          409
        );
      report.answer = 'POSNIC TEST - report delivery check.\n' + report.answer;
      const result = await runner.deliver({ ...row, test: true }, report);
      return this.success(
        res,
        result,
        'Test accepted by sender. Check the recipient before sending again.'
      );
    } catch (error) {
      return this.error(res, error.message, error.status === 403 ? 403 : 400);
    }
  }

  /** GET /messaging/providers - the provider dropdown (metadata, no secrets). */
  async providers(req, res) {
    try {
      if (!this._canManageSettings(req)) return this._denied(res);
      return this.success(res, this.service.providers(), 'SMS providers');
    } catch (e) {
      console.error('Error in messaging.providers:', e);
      return this.error(res, e.message, 500);
    }
  }

  /** GET /messaging/settings - the branch's messaging config (secrets blanked). */
  async getSettings(req, res) {
    try {
      if (!this._canManageSettings(req)) return this._denied(res);
      const ctx = this._ctx(req);
      const data = await this.service.getSettings(ctx.branchId);
      return this.success(res, data, 'Messaging settings');
    } catch (e) {
      console.error('Error in messaging.getSettings:', e);
      return this.error(res, e.message, 500);
    }
  }

  /** PUT /messaging/settings - save the branch's messaging config. */
  async saveSettings(req, res) {
    try {
      if (!this._canManageSettings(req)) return this._denied(res);
      const ctx = this._ctx(req);
      const data = await this.service.saveSettings(ctx.branchId, req.body || {}, ctx);
      return this.success(res, data, 'Messaging settings saved');
    } catch (e) {
      console.error('Error in messaging.saveSettings:', e);
      return this.error(res, e.message, 500);
    }
  }

  /** POST /messaging/test - send one real test message (sms|whatsapp) to confirm. */
  async history(req, res) {
    try {
      if (!messagingAccess.allowed(req.user, 'view_history')) return this._denied(res);
      return this.success(
        res,
        await this.service.history(this._ctx(req).branchId),
        'Message history'
      );
    } catch (e) {
      return this.error(res, e.message, 500);
    }
  }

  async test(req, res) {
    try {
      if (!this._canManageSettings(req)) return this._denied(res);
      const ctx = this._ctx(req);
      const body = req.body || {};
      if (!messagingAccess.allowed(req.user, messagingAccess.channelAction(body.channel || 'sms')))
        return this._denied(res);
      const r = await this.service.test(ctx.branchId, body.phone, body.channel || 'sms', ctx);
      if (!r.status) return this.error(res, r.message, 400, r.data);
      return this.success(res, r.data, r.message);
    } catch (e) {
      console.error('Error in messaging.test:', e);
      return this.error(res, e.message, 500);
    }
  }
}

module.exports = new MessagingController();
