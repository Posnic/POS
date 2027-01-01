'use strict';
const accountAuthority = require('../utils/account-authority');

const { reportPermissionError, isShopAdmin } = require('../utils/access-resolver');
const { ObjectId } = require('mongodb');
const moment = require('moment-timezone');
const BaseModel = require('../models/base.model');
const { runWithTenant } = require('../db/tenant-context');
const { runWithRequestContext } = require('../utils/request-context');
const platform = require('./ask-posnic-platform.service');
const schedules = require('./ask-posnic-schedule.service');
const { reportRange, reportingInstant } = require('./assist-report-calendar');
const assistant = require('./ask-posnic.service');
const {
  salesSummary,
  profitSummary,
  paymentMetrics,
} = require('./ask-posnic-scheduled-financials');

const idMatch = (value) => ({
  $in: ObjectId.isValid(String(value))
    ? [String(value), new ObjectId(String(value))]
    : [String(value)],
});

async function customerReview(req, branch, at, report) {
  const timeZone = require('../utils/date-preference').branchTimezone(branch);
  const data = await require('./ai-assist-receivables').read(req, { timeZone }, report, '', {
    asOf: at,
  });
  if (!data.presentation) throw new Error(data.answer);
  return {
    branch,
    range: { starting_date: at, ending_date: at, timezone: timeZone, snapshot: true },
    source: 'Visible customer invoices',
    monitorTitle: schedules.monitors.get(report).label,
    answer: data.answer.replace('Nothing was sent.', 'No customers were contacted.'),
    metrics: [],
    tables: [data.presentation],
    customerIds: data.customer_ids.map(String).sort(),
  };
}

async function authorize(db, schedule, preparedReport) {
  if (!schedules.supportsReport(schedule.report, schedule.source))
    throw new Error('Unsupported scheduled report.');
  if (
    schedule.source !== 'messaging' &&
    !(await require('./ask-posnic-feature').enabled({
      licenseId: schedule.license,
      branchId: schedule.branch_id,
    }))
  )
    throw new Error('AI Assist is disabled for this outlet.');
  const user = await db.collection('users').findOne({
    _id: idMatch(schedule.user_id),
    license: idMatch(schedule.license),
    isActive: { $ne: false },
    status: { $in: ['active', null] },
  });
  if (
    !require('./ai-assist-operator').activeOperator(user) ||
    (schedule.source === 'messaging'
      ? !require('../utils/messaging-access').allowed(user, 'manage_reports') ||
        !require('../utils/messaging-access').allowed(
          user,
          require('../utils/messaging-access').channelAction(schedule.channel)
        )
      : !isShopAdmin(user)) ||
    !(user.branch_access || []).some((entry) => String(entry.branch_id) === schedule.branch_id)
  )
    throw new Error('Schedule owner no longer has access to this outlet.');
  const denied = reportPermissionError(user, schedule.report);
  if (denied) throw Object.assign(new Error(denied), { status: 403 });
  const branch = await db
    .collection('branches')
    .findOne({ _id: idMatch(schedule.branch_id), license: idMatch(schedule.license) });
  if (!branch) throw new Error('Scheduled outlet is unavailable.');
  if (
    (schedule.report === 'stockout_alert' || schedule.stock_target) &&
    branch.stock_management !== true
  )
    throw new Error('Enable inventory tracking for stock alerts.');
  const req = {
    user,
    tenantContext: {
      licenseId: schedule.license,
      branchId: schedule.branch_id,
      branchName: branch.branch_name || '',
    },
  };
  if (
    schedule.source !== 'messaging' &&
    !platform.capabilityAllowed(await platform.getPreferences(req), 'insights', user)
  )
    throw new Error('Insights are disabled for the schedule owner.');
  if (
    schedules.monitors.get(schedule.report)?.privateStaff ||
    schedules.monitors.get(schedule.report)?.privateFinancial ||
    schedules.monitors.get(schedule.report)?.assignedOutlets ||
    schedules.monitors.get(schedule.report)?.conditional ||
    schedules.monitors.get(schedule.report)?.inventory ||
    schedules.monitors.get(schedule.report)?.ownerOnly
  ) {
    req.assistAccess = await require('./ai-assist-beta').access();
    if (!req.assistAccess.cloud)
      throw new Error('Cloud access is required for scheduled monitoring.');
  }
  if (
    (schedules.monitors.get(schedule.report)?.privateReversals ||
      ['business_alerts', 'business_review', 'business_health', 'staff_signals'].includes(
        schedule.report
      )) &&
    (schedule.source === 'messaging' ||
      schedule.channel !== 'email' ||
      !user.email ||
      schedule.destination !== user.email.trim().toLowerCase())
  )
    throw new Error('Use the current account email for private reviews.');
  // authorize runs both when building the report and immediately before delivery.
  if (require('./ai-assist-reversal-review').needsInvoices(schedule.report)) {
    const settings = await new (require('../repositories/settings.repository'))().resolveGroup(
      'features',
      {
        branchId: schedule.branch_id,
        licenseId: schedule.license,
      }
    );
    req.assistFeatureValues = settings.data?.values;
    if (!settings.status || !require('./ai-assist-invoice-list').canReadInvoices(req))
      throw new Error('Invoice access is disabled for this outlet.');
  }
  if (preparedReport && schedules.monitors.get(schedule.report)?.privateReversals) {
    const fresh = await require('./ai-assist-reversal-review').prepare(
      db,
      user,
      branch,
      schedule,
      preparedReport.range,
      preparedReport.period,
      req.assistFeatureValues
    );
    if (
      fresh.answer !== preparedReport.answer ||
      JSON.stringify(fresh.tables) !== JSON.stringify(preparedReport.tables)
    )
      throw new Error('Return or cancellation records changed before delivery.');
  }
  if (schedule.report === 'replenishment') {
    const service = require('./ai-assist-replenishment');
    if (
      branch.stock_management !== true ||
      schedule.source === 'messaging' ||
      schedule.channel !== 'email' ||
      !service.allowed(req, await platform.getPreferences(req)) ||
      schedule.destination !== user.email.trim().toLowerCase()
    )
      throw new Error('Check inventory tracking, account email and purchase order permissions.');
    if (preparedReport) {
      const fresh = await runWithRequestContext(
        { currentBranch: schedule.branch_id, license: schedule.license, loggedUser: user._id },
        async () => {
          const model = new (require('../models/dashboard.model'))();
          Object.assign(model, {
            branchId: branch._id,
            licenseId: branch.license,
            timeZone: schedule.timezone,
          });
          return service.prepare(
            model,
            branch,
            preparedReport.range.starting_date,
            schedule.proposal_limit
          );
        }
      );
      if (
        JSON.stringify(fresh.proposalItems) !== JSON.stringify(preparedReport.proposalItems) ||
        JSON.stringify(fresh.tables) !== JSON.stringify(preparedReport.tables) ||
        fresh.answer !== preparedReport.answer
      )
        throw new Error(
          'Purchase proposals changed before delivery. Recalculate from current inventory.'
        );
    }
  }
  if (['business_alerts', 'purchase_increases'].includes(schedule.report)) {
    if (!require('./ai-assist-supplier-prices').canRead(req, await platform.getPreferences(req)))
      throw new Error('Supplier report permission is required.');
  }
  if (schedules.monitors.get(schedule.report)?.assignedOutlets) {
    if (
      schedule.source === 'messaging' ||
      schedule.channel !== 'email' ||
      !user.email ||
      schedule.destination !== user.email.trim().toLowerCase()
    )
      throw new Error('Branch reviews require the schedule owner’s current email.');
    if (preparedReport) {
      const range = preparedReport.range;
      const prior = reportRange(schedule, range.starting_date);
      const fresh = await require('./ask-posnic-outlet-insights.service').performance(
        req,
        prior,
        range,
        schedule.timezone
      );
      if (
        !fresh.branchIds.length ||
        JSON.stringify(preparedReport.branchIds) !== JSON.stringify(fresh.branchIds)
      )
        throw new Error('Assigned outlets changed before delivery.');
      if (JSON.stringify(preparedReport.tables) !== JSON.stringify(fresh.tables))
        throw new Error('Branch sales changed before delivery.');
    }
  }
  if (schedule.report === 'business_health' || schedules.monitors.get(schedule.report)?.ownerOnly) {
    const settings = await new (require('../repositories/settings.repository'))().resolveGroup(
      'features',
      {
        branchId: schedule.branch_id,
        licenseId: schedule.license,
      }
    );
    Object.assign(req, {
      db,
      assistFeatureValues: settings.data?.values,
      tenantContext: { branchId: branch._id, licenseId: branch.license },
    });
    if (
      !settings.status ||
      schedule.source === 'messaging' ||
      schedule.channel !== 'email' ||
      !user.email ||
      schedule.destination !== user.email.trim().toLowerCase() ||
      !require('./ai-assist-receivables').canRead(req)
    )
      throw new Error('Check owner email and customer invoice permissions.');
    if (schedule.report === 'business_health') {
      const health = require('./ai-assist-business-health');
      const prefs = await platform.getPreferences(req);
      if (!health.allowed(req, prefs))
        throw new Error('Check financial, inventory and account access.');
      if (preparedReport) {
        const model = Object.assign(new (require('../models/dashboard.model'))(), {
          branchId: branch._id,
          licenseId: branch.license,
          timeZone: schedule.timezone,
        });
        const fresh = await health.snapshot(req, model, prefs);
        if (fresh.fingerprint !== preparedReport.snapshotHash)
          throw new Error('Stock or open balances changed before delivery.');
      }
    } else if (preparedReport) {
      const current = await customerReview(
        req,
        branch,
        preparedReport.range.starting_date,
        schedule.report
      );
      if (
        JSON.stringify(current.tables) !== JSON.stringify(preparedReport.tables) ||
        JSON.stringify(current.customerIds) !== JSON.stringify(preparedReport.customerIds)
      )
        throw new Error('Customer balances changed before delivery.');
    }
  }
  let session;
  if (
    ['sales', 'profit'].includes(schedule.report) &&
    user.access?.sales?.session_filter === true
  ) {
    const { receiptSessionDates } = require('./ai-assist-recorded-sales');
    session = await receiptSessionDates(
      {
        user,
        tenantContext: { licenseId: branch.license, branchId: branch._id },
      },
      db
    );
    if (!session)
      throw Object.assign(new Error('An active outlet session is required for this report.'), {
        status: 403,
      });
    if (preparedReport) {
      const from = preparedReport.range?.starting_date,
        through = preparedReport.range?.ending_date;
      if (!(from >= session.$gte && through <= session.$lte && from <= through))
        throw Object.assign(new Error('The prepared report exceeds your current session.'), {
          status: 403,
        });
    }
  }
  return { req, branch, session };
}

async function lowStockReport(schedule, branch, at) {
  const ItemService = require('./item.service');
  const watch = schedule.stock_target;
  let result;
  if (watch) {
    if (schedule.stock_alert !== true || !watch.id)
      throw new Error('Review the selected product alert.');
    const { target, quantity } = await require('./ai-assist-product-watch').read(
      { licenseId: schedule.license, branchId: schedule.branch_id },
      watch
    );
    result = {
      status: true,
      data:
        quantity < target.below || (target.inclusive && quantity === target.below)
          ? [
              {
                _id: target.id,
                name: target.name,
                itemid: target.sku,
                unit: target.unit,
                available_quantity: quantity,
                threshold: target.below,
              },
            ]
          : [],
    };
  } else
    result = await new ItemService().getLowStockItems(
      {},
      {
        licenseId: schedule.license,
        branchId: schedule.branch_id,
        watchlistCursor: true,
      }
    );
  if (!result.status) throw new Error('Unable to read outlet stock.');
  const hash = require('node:crypto').createHash('sha256');
  const rows = [],
    items = [];
  let count = 0,
    empty = 0;
  for await (const item of result.data) {
    const quantity = item.available_quantity,
      level = item.threshold;
    if (!Number.isFinite(quantity) || !Number.isFinite(level))
      throw new Error('Invalid stock or reorder level.');
    const name = String(item.name || item.itemid || item._id),
      sku = String(item.itemid || '');
    const unit = String(item.unit || '');
    const row = [unit ? name + ' (' + unit + ')' : name, sku, quantity, level];
    hash.update(JSON.stringify([String(item._id), ...row]));
    count++;
    if (quantity <= 0) empty++;
    if (items.length < 5) items.push({ name, qty: quantity, unit });
    if (rows.length < 5000) rows.push(row);
  }
  const overview = assistant.answerOverview('low_stock', { lowStock: { count, items } });
  const answer = watch
    ? require('./ai-assist-product-watch').label(watch) +
      (count ? ' · On hand ' + rows[0][2] : ' · Alert condition not met.')
    : count
      ? count +
        ' low-stock ' +
        (count === 1 ? 'product' : 'products') +
        ', ' +
        empty +
        ' at zero or below. Check incoming orders before reordering.'
      : overview.answer;
  return {
    ...overview,
    branch,
    answer,
    monitorTitle: watch ? 'Product stock alert' : 'Low stock',
    stockDigest: hash.digest('hex'),
    stockCount: count,
    range: {
      snapshot: true,
      starting_date: at,
      ending_date: at,
      timezone: schedule.timezone || branch.time_zone || 'UTC',
    },
    tables: [
      {
        title: watch ? 'Product stock alert' : 'Products at or below reorder level',
        columns: [
          'Product',
          'SKU',
          'On hand',
          watch ? (watch.inclusive ? 'At or below' : 'Alert below') : 'Reorder level',
        ],
        rows,
        note: watch
          ? 'The product reorder level is unchanged.'
          : (count > rows.length
              ? 'Showing the lowest ' +
                rows.length +
                ' of ' +
                count +
                '. Open Low Stock for the complete list. '
              : '') + 'Uses the outlet threshold when an item has no reorder level.',
      },
    ],
  };
}

async function buildReport(schedule, at, db) {
  const { req, branch, session } = await authorize(db, schedule);
  return runWithRequestContext(
    { currentBranch: schedule.branch_id, license: schedule.license, loggedUser: req.user._id },
    async () => {
      if (schedule.report === 'low_stock') return lowStockReport(schedule, branch, at);
      if (schedule.report === 'stock_expiry') {
        const days = schedule.expiry_days;
        if (!Number.isInteger(days) || days < 0 || days > 365)
          throw new Error('Invalid expiry window.');
        const service = require('./item-expiry-reminders');
        const query = { period: 'window', status: 'upcoming', days };
        const first = await service.scheduledReport({ ...req, db, query }, at);
        const { rows } = first;
        return {
          branch,
          source: 'Stock by expiry date',
          expiryRows: rows,
          range: {
            starting_date: moment.tz(first.today, first.timezone).toDate(),
            ending_date: moment.tz(first.through, first.timezone).endOf('day').toDate(),
            timezone: first.timezone,
          },
          answer:
            first.total +
            ' in-stock ' +
            (first.total === 1 ? 'item expires' : 'items expire') +
            ' from ' +
            first.today +
            ' through ' +
            first.through +
            '.',
          metrics: [
            {
              label: 'Expiring today',
              value: rows.filter((row) => row.daysRemaining === 0).length,
            },
          ],
        };
      }
      const DashboardModel = require('../models/dashboard.model');
      const model = new DashboardModel();
      model.branchId = schedule.branch_id;
      model.licenseId = schedule.license;
      model.timeZone = schedule.timezone;
      const anchor = reportingInstant(schedule, at);
      const range = reportRange(schedule, anchor);
      const currency = require('../utils/currency').policy(branch);
      let period =
        schedule.frequency === 'monthly'
          ? 'the previous complete month'
          : schedule.frequency === 'weekly'
            ? 'the previous seven complete days'
            : 'yesterday';
      if (+anchor !== +at && +range.starting_date !== +reportRange(schedule, at).starting_date) {
        const label = (date) => moment.tz(date, schedule.timezone || 'UTC').format('D MMM YYYY');
        const start = label(range.starting_date),
          end = label(range.ending_date);
        period = start === end ? start : start + ' through ' + end;
      }
      if (session) {
        range.starting_date = new Date(Math.max(+range.starting_date, +session.$gte));
        range.ending_date = new Date(Math.min(+range.ending_date, +session.$lte));
        if (range.starting_date > range.ending_date)
          throw Object.assign(
            new Error('Your current session does not include this report period.'),
            { status: 403 }
          );
        period += ' within your current outlet session';
      }
      const monitor = schedules.monitors.get(schedule.report);
      if (monitor?.ownerOnly) return customerReview(req, branch, at, schedule.report);
      if (monitor) {
        const bounds = { start_date: range.starting_date, end_date: range.ending_date };
        // Report services query persisted ObjectIds. Schedule records store strings.
        model.branchId = branch._id;
        model.licenseId = branch.license;
        const context = {
          ...req,
          db,
          tenantContext: { branchId: branch._id, licenseId: branch.license },
        };
        if (schedule.report === 'business_alerts') {
          const previous = reportRange(schedule, range.starting_date);
          const data = await require('./ai-assist-business-alerts').prepare(
            context,
            model,
            branch,
            range,
            previous,
            period,
            currency,
            await platform.getPreferences(req)
          );
          return { ...data, monitorTitle: monitor.label };
        }
        if (monitor.privateReversals) {
          const review = await require('./ai-assist-reversal-review').prepare(
            db,
            req.user,
            branch,
            schedule,
            range,
            period,
            req.assistFeatureValues
          );
          return { ...review, monitorTitle: monitor.label };
        }
        if (schedule.report === 'staff_signals') {
          const result = await require('./ai-assist-staff-activity').read(
            context,
            model,
            bounds,
            period,
            schedule.report
          );
          return {
            answer: result.answer + ' ' + monitor.summary,
            source: 'Outlet audit log',
            tables: [result.presentation],
            branch,
            range,
            monitorTitle: monitor.label,
          };
        }
        if (['business_review', 'business_health'].includes(schedule.report)) {
          const service = require('./ai-assist-business-review');
          const ranges = service.windows(
            range.starting_date,
            range.ending_date,
            { daily: 'day', weekly: 'week', monthly: 'month' }[schedule.frequency],
            model.timeZone,
            true
          );
          const { answer, dates, source, tables, snapshotHash, complete } =
            schedule.report === 'business_health'
              ? await require('./ai-assist-business-health').review(
                  context,
                  model,
                  branch,
                  ranges,
                  await platform.getPreferences(req)
                )
              : await service.review(model, branch, ranges);
          return {
            complete,
            answer:
              (complete ? '' : 'Partial report · Some figures could not be verified.\n') +
              dates +
              '\n' +
              answer,
            branch,
            source,
            range,
            tables,
            snapshotHash,
            monitorTitle: monitor.label,
          };
        }
        if (schedule.report === 'replenishment')
          return require('./ai-assist-replenishment').prepare(
            model,
            branch,
            at,
            schedule.proposal_limit
          );
        if (schedule.report === 'slow_items') {
          const insights = require('./ask-posnic-commerce-insights.service');
          const data = await insights.read(model, bounds, schedule.report);
          const report = insights.answer(data, schedule.report, period);
          return {
            // The table already contains every product. Omit the chat metric list.
            answer: report.answer,
            source: report.source,
            branch,
            range,
            monitorTitle: monitor.label,
            tables: [report.presentation],
          };
        }
        if (monitor.inventory) {
          const demand = require('./ask-posnic-reorder.service');
          const calendarMonth =
            schedule.report === 'dormant_stock' && schedule.frequency === 'monthly';
          const cutoff = calendarMonth ? new Date(+range.ending_date + 1) : at;
          const lookback_days = calendarMonth
            ? moment
                .tz(cutoff, model.timeZone)
                .diff(moment.tz(range.starting_date, model.timeZone), 'days')
            : schedule.report === 'dormant_stock' && schedule.frequency === 'weekly'
              ? 7
              : 30;
          const plan = await demand.read(
            model,
            { lookback_days, coverage_days: 30 },
            cutoff,
            schedule.report
          );
          const report = demand.answer(plan, schedule.report);
          return {
            ...report,
            branch,
            range: { starting_date: new Date(plan.plan.from), ending_date: new Date(plan.plan.to) },
            monitorTitle: monitor.label,
            tables: [report.presentation],
          };
        }
        if (schedule.report === 'stockout_alert') {
          return require('./ai-assist-stockout-monitor').stockoutReport(
            model,
            schedule,
            at,
            branch
          );
        }
        if (monitor.assignedOutlets) {
          const previous = reportRange(schedule, range.starting_date);
          const comparison = await require('./ask-posnic-outlet-insights.service').performance(
            context,
            previous,
            range,
            model.timeZone
          );
          return { ...comparison, branch, range, monitorTitle: monitor.label };
        }
        if (schedule.report === 'sales_drop') {
          const previous = reportRange(schedule, range.starting_date);
          const alert = await require('./ask-posnic-scheduled-financials').salesDecline(
            model,
            previous,
            range,
            currency,
            schedule.decline_percent
          );
          const day = (value) => moment.tz(value, model.timeZone).format('D MMM YYYY');
          return {
            ...alert,
            branch,
            range,
            monitorTitle: monitor.label,
            answer:
              alert.answer +
              ' Baseline from ' +
              day(previous.starting_date) +
              ' through ' +
              day(previous.ending_date) +
              '.',
          };
        }
        if (schedule.report === 'purchase_increases') {
          const alerts = await require('./ai-assist-supplier-prices').priceAlerts(
            context,
            await platform.getPreferences(req),
            bounds
          );
          return { ...alerts, branch, range, monitorTitle: monitor.label };
        }
        if (schedule.report === 'stale_registers' || schedule.report === 'register_variance') {
          const registers = require('./ai-assist-registers');
          const open = await registers.openReview(
            context,
            model,
            at,
            schedule.report === 'stale_registers' ? schedule.stale_hours : 24
          );
          const tables = open.presentation ? [open.presentation] : [];
          const stamp = moment(at).tz(model.timeZone).format('DD MMM YYYY HH:mm Z');
          const snapshot = 'Open tills at ' + stamp + '. ' + open.answer;
          if (schedule.report === 'stale_registers')
            return {
              ...open,
              branch,
              monitorTitle: monitor.label,
              tables,
              range: {
                starting_date: at,
                ending_date: at,
                timezone: model.timeZone,
                snapshot: true,
              },
              answer: snapshot,
            };
          const closed = await registers.read(context, model, schedule.report, period, bounds);
          if (closed.presentation) tables.unshift(closed.presentation);
          return {
            ...closed,
            branch,
            range,
            tables,
            monitorTitle: monitor.label,
            needsAttention: closed.needsAttention || open.needsAttention,
            answer: closed.answer + ' ' + snapshot,
          };
        }
        const report =
          schedule.report === 'product_loss'
            ? await require('./ask-posnic-product-profit').productProfit(
                model,
                bounds,
                period,
                schedule.report
              )
            : await require('./ai-assist-registers').read(
                context,
                model,
                schedule.report,
                period,
                bounds
              );
        return {
          ...report,
          branch,
          range,
          monitorTitle: monitor.label,
          tables: report.presentations || (report.presentation ? [report.presentation] : []),
        };
      }
      if (schedule.report === 'sales') {
        return { ...(await salesSummary(model, range, period, currency)), branch, range };
      }
      if (schedule.report === 'profit') {
        const summary = await profitSummary(
          model,
          range,
          period,
          currency,
          branch.pl_include_cashbook !== false
        );
        return { ...summary, branch, range };
      }
      throw new Error('Unsupported scheduled report.');
    }
  );
}

async function deliver(schedule, report) {
  // Timer callbacks have a tenant database, but no HTTP request context.
  // Messaging settings and audit records must use the schedule's own license.
  return runWithRequestContext(
    {
      license: ObjectId.isValid(String(schedule.license))
        ? new ObjectId(String(schedule.license))
        : schedule.license,
      currentBranch: schedule.branch_id,
      loggedUser: schedule.user_id,
    },
    () => deliverScoped(schedule, report)
  );
}

async function deliverScoped(schedule, report) {
  const documents = require('./report-document.service');
  const document = await documents.prepare(schedule, report, {
    share: schedule.channel === 'sms' || schedule.channel === 'whatsapp',
  });
  const metrics = (report.metrics || [])
    .map((metric) => `${metric.label}: ${metric.value}`)
    .join('\n');
  const text = `${report.answer}\n\n${metrics}\n\nOutlet: ${report.branch.branch_name || schedule.branch_id}\nPeriod: ${documents.periodLabel(schedule, report)}${document.url ? `\nView PDF report: ${document.url}` : ''}`;
  if (schedule.channel === 'sms') {
    const MessagingService = require('./messaging.service');
    const sent = await new MessagingService().sendSms(
      schedule.branch_id,
      schedule.destination,
      text,
      { purpose: schedule.test ? 'Report test' : 'Scheduled report' }
    );
    if (!sent.ok) throw new Error(sent.error || 'SMS submission was not acknowledged.');
    return {
      status: 'sent',
      provider: 'sms',
      reference: String(sent.messageId || require('node:crypto').randomUUID()),
    };
  }
  if (schedule.channel === 'whatsapp') {
    const MessagingService = require('./messaging.service');
    const sent = await new MessagingService().sendWhatsapp(
      schedule.branch_id,
      schedule.destination,
      text,
      {
        purpose: schedule.test ? 'Report test' : 'Scheduled report',
        document,
        ...(schedule.test
          ? {}
          : {
              scheduled: {
                id: String(schedule._id),
                license: schedule.license,
                branch_id: schedule.branch_id,
                user_id: schedule.user_id,
                claim: schedule.running_claim,
              },
            }),
      }
    );
    if (!sent.ok || typeof sent.messageId !== 'string' || !sent.messageId.trim())
      throw new Error('WhatsApp delivery was not acknowledged.');
    return {
      status: sent.queued ? 'queued' : 'sent',
      provider: sent.provider,
      reference: sent.messageId,
    };
  }
  const { resolveConfiguredShopTransport } = require('../utils/email');
  const { transporter, from } = await resolveConfiguredShopTransport(report.branch, {
    scheduledReport: true,
  });
  if (transporter.options?.jsonTransport)
    throw new Error('Configure email delivery before enabling scheduled summaries.');
  const info = await transporter.sendMail({
    from,
    to: schedule.destination,
    subject: report.monitorTitle
      ? 'Posnic ' + report.monitorTitle
      : `Posnic ${schedule.report.replace('_', ' ')} summary`,
    text,
    scheduledReport: true,
    attachments: [
      { filename: document.filename, content: document.buffer, contentType: 'application/pdf' },
    ],
  });
  if (
    info.rejected?.length ||
    !Array.isArray(info.accepted) ||
    !info.accepted.some(
      (address) =>
        String(address?.address || address).toLowerCase() === schedule.destination.toLowerCase()
    ) ||
    !info.messageId
  )
    throw new Error('The email provider did not acknowledge the destination.');
  return {
    status: 'sent',
    provider: transporter.options?.emailApi || (transporter.options?.brevo ? 'brevo' : 'smtp'),
    reference: String(info.messageId),
  };
}

// Called inside the database scope of exactly one tenant by both server modes.
async function sweep({ db, at = new Date(), context, build = buildReport, send = deliver } = {}) {
  db = db || (await BaseModel.getDb());
  try {
    await require('./ask-posnic-retention.service').sweep(db, {
      licenseId: context?.licenseId,
      at,
    });
  } catch (_error) {
    console.warn('[ask-posnic] retention cleanup failed');
  }
  try {
    await require('./ai-assist-review-audit').sweep(db, context);
  } catch {
    console.warn('[AI Assist] Pending completion audits could not be checked.');
  }
  try {
    await require('./checkout-audit').sweep(db, context);
  } catch {
    console.warn('[AI Assist] Pending checkout audits could not be checked.');
  }
  await schedules.reconcileQueued(db, { context, at });
  const filter = {
    enabled: true,
    next_run_at: { $lte: at },
    ...(context ? { license: String(context.licenseId), branch_id: String(context.branchId) } : {}),
  };
  // A busy outlet or a connector backlog must not consume the discovery
  // window. Keep expired workers visible so runDue can suspend them.
  const scopes = await db
    .collection(schedules.COLLECTION)
    .aggregate([
      {
        $match: {
          ...filter,
          last_status: { $nin: ['queued', 'needs_review'] },
          $or: [
            { running_at: { $exists: false } },
            { running_at: { $lte: schedules.expiredClaim(at) } },
          ],
        },
      },
      {
        $group: {
          _id: { licenseId: '$license', branchId: '$branch_id' },
          oldest: { $min: '$next_run_at' },
        },
      },
      { $sort: { oldest: 1, _id: 1 } },
      { $limit: 500 },
    ])
    .toArray();
  const outcomes = [];
  for (const { _id: scope } of scopes)
    outcomes.push(
      ...(await schedules.runDue(
        scope,
        (row) => build(row, at, db),
        send,
        at,
        async (row, report) => {
          if (row.report === 'stockout_alert') {
            // A quiet page also advances the cursor. Check it again before committing.
            const current = await buildReport(row, at, db);
            if (
              +current.stockCheckedUntil !== +report.stockCheckedUntil ||
              String(current.stockAfterId) !== String(report.stockAfterId) ||
              current.quiet !== report.quiet ||
              JSON.stringify(current.tables) !== JSON.stringify(report.tables)
            )
              throw new Error('Stock movements changed before delivery.');
            return;
          }
          if (row.report === 'low_stock') {
            const current = await buildReport(row, at, db);
            if (current.stockDigest !== report.stockDigest)
              throw new Error('Low stock changed before delivery.');
            return;
          }
          if (
            ['stale_registers', 'register_variance', 'register_outliers', 'product_loss'].includes(
              row.report
            )
          ) {
            // A close, count or receipt correction can change the alert decision in either
            // direction. Rebuild at the same instant with current permissions.
            const current = await buildReport(row, at, db);
            if (
              current.needsAttention !== report.needsAttention ||
              current.answer !== report.answer ||
              JSON.stringify(current.tables) !== JSON.stringify(report.tables) ||
              JSON.stringify(current.range) !== JSON.stringify(report.range)
            )
              throw Object.assign(new Error('Report figures changed before delivery.'), {
                code:
                  row.report === 'product_loss'
                    ? 'PRODUCT_REPORT_CHANGED'
                    : 'REGISTER_REPORT_CHANGED',
              });
            return;
          }
          if (row.report !== 'stock_expiry') return authorize(db, row, report);
          // Re-read with current owner permissions before advancing even a quiet check.
          const current = await buildReport(row, at, db);
          if (
            JSON.stringify(current.expiryRows) !== JSON.stringify(report.expiryRows) ||
            JSON.stringify(current.range) !== JSON.stringify(report.range)
          )
            throw new Error('Expiry stock changed before delivery.');
        }
      ))
    );
  return outcomes;
}

function start({ tenants, everyMs = 60000 } = {}) {
  const stopIndexing = require('./ask-posnic-semantic.service').start({ tenants, everyMs });
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      if (tenants) {
        const seen = new Set();
        for (const tenant of tenants()) {
          if (tenant.suspended || seen.has(tenant.tenantDb)) continue;
          seen.add(tenant.tenantDb);
          try {
            await runWithTenant(tenant, () => sweep({ db: tenant.db }));
          } catch (_error) {
            console.warn('[ask-posnic] tenant schedule sweep failed');
          }
        }
      } else await sweep();
    } catch (_error) {
      console.warn('[ask-posnic] schedule sweep failed');
    } finally {
      running = false;
    }
  }, everyMs);
  timer.unref?.();
  return () => {
    clearInterval(timer);
    stopIndexing();
  };
}

module.exports = { start, sweep, authorize, reportRange, buildReport, deliver, paymentMetrics };
