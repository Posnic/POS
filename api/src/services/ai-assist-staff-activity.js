'use strict';

const moment = require('moment-timezone');
const { AUDIT_EVENTS } = require('../constants/audit.constants');
const exceptions = require('./ai-assist-outlet-exceptions');
const titles = {
  staff_signals: 'Employee activity review',
  after_hours: 'After-hours sales',
  access_denials: 'Denied actions',
  staff_commission: 'Sales commissions',
  shift_performance: 'Sales by shift',
  staff_attendance: 'Staff attendance',
  staff_activity: 'Employee activity',
  sensitive_activity: 'Sensitive operations',
  override_activity: 'Repeated price overrides',
  operational_audit: 'Operational audit',
};
const supports = (intent) => Object.hasOwn(titles, intent);
const allowed = (req) =>
  req.user.access?.sales?.session_filter !== true &&
  require('./ai-assist-employees').canCompare(req);
function intentFrom(text) {
  if (require('./ai-assist-staff-signals').matches(text)) return 'staff_signals';
  const exception = exceptions.topic(text);
  if (exception) return exception;
  const sales = require('./ai-assist-staff-sales').topic(text);
  if (sales) return sales;
  if (
    /\b(?:how to|how do|can i|allow|add|enable|delete|edit|remove|record|approve|change|schedule|email|send|automatically|weekly|daily|every day|across branches|all outlets)\b/i.test(
      text
    )
  )
    return;
  if (
    /\b(?:attendance|timecards?|time cards?|clock(?:ed)?[ -](?:in|out)s?)\b/i.test(text) &&
    /\b(?:show|check|who|staff|team|list|employees?|report|view|display)\b/i.test(text)
  )
    return 'staff_attendance';
  if (
    /^(?:(?:show(?: me)?|list|find|identify|flag) (?:instances|cases|times) (?:where|when) )?prices (?:are|were|have been) (?:manually (?:changed|overridden)|(?:changed|overridden) (?:manually|by hand)) (?:too often|too frequently|repeatedly)(?: today| yesterday| (?:this|last) (?:week|month|year))?[?.!]*$/i.test(
      text.trim()
    )
  )
    return 'override_activity';
  if (
    /\b(?:excessive|frequent|repeated|unusual|too many)\b/i.test(text) &&
    /\bprice overrides?\b/i.test(text)
  )
    return 'override_activity';
  if (
    /\bsensitive (?:operations?|actions?|events?)\b/i.test(text) ||
    /^(?:(?:can|could|would) you )?(?:please )?(?:list|show|find|display)(?: me)? (?:the |all )?(?:secure|sensitive|restricted) (?:tasks|operations|actions|events) (?:(?:performed|carried out|done) by |(?:that )?)(?:employees?|staff(?: members?)?|cashiers?|operators?)(?: (?:carry out|carried out|perform|performed|do|did))?(?: today| yesterday| (?:this|last) (?:week|month|year))?[?.!]*$/i.test(
      text.trim().replace(/\s+/g, ' ')
    )
  )
    return 'sensitive_activity';
  if (/\boperational audit\b/i.test(text)) return 'operational_audit';
  if (
    /\b(?:employee|staff|team|cashier|operator)s? (?:activity|activities|action log)\b/i.test(
      text
    ) &&
    !/\b(?:unusual|suspicious|unauthori[sz]ed)\b/i.test(text)
  )
    return 'staff_activity';
}
// Only narrow a report request when both the action and frequency are explicit.
function overrideTopic(text) {
  return (
    /\b(?:frequent\w*|repeated\w*|keeps?|kept|often|excessive|too many|unusual\w*)\b/i.test(text) &&
    /\boverrid(?:e|es|ing|den)\b/i.test(text) &&
    /\bprices?\b/i.test(text) &&
    !/\b(?:set|enable|allow|apply|disable|block|permission|how to|edit|change)\b/i.test(text)
  );
}
async function read(req, model, range, period, intent, question, followup) {
  if (!supports(intent) || !allowed(req))
    throw Object.assign(new Error('Outlet staff report access is required.'), { statusCode: 403 });
  const { licenseId: license, branchId: branch_id } = req.tenantContext;
  const branch = await req.db.collection('branches').findOne(
    { _id: branch_id, license },
    {
      projection: {
        branch_name: 1,
        currency: 1,
        currencyCode: 1,
        currencyDigits: 1,
        'online_ordering.hours': 1,
      },
    }
  );
  if (!branch) throw new Error('Outlet unavailable.');
  const timezone = model.timeZone;
  const scope = {
    branch_id: String(branch_id),
    outlet: branch.branch_name,
    timezone,
    from: range.start_date,
    to: range.end_date,
  };
  if (intent === 'staff_signals')
    return require('./ai-assist-staff-signals').read(req, scope, period);
  if (intent === 'after_hours')
    return exceptions.read(req, scope, period, question, followup, branch);
  if (['staff_commission', 'shift_performance'].includes(intent))
    return require('./ai-assist-staff-sales').read(
      req,
      model,
      scope,
      intent,
      period,
      question,
      followup
    );
  const base = { scope, employee_ids: [], metrics: [] };
  const attendance = intent === 'staff_attendance',
    overrides = intent === 'override_activity';
  const field = attendance ? 'clock_in' : 'at';
  const filter = {
    license,
    branch_id,
    [field]: {
      ...(scope.from ? { $gte: new Date(scope.from) } : {}),
      $lte: new Date(Math.min(Date.now(), +new Date(scope.to))),
    },
  };
  if (intent === 'access_denials') filter.event = AUDIT_EVENTS.ACCESS_DENIED;
  if (overrides) filter.event = AUDIT_EVENTS.PRICE_OVERRIDE;
  if (intent === 'sensitive_activity')
    filter.event = {
      $in: Object.values(AUDIT_EVENTS).filter(
        (e) => !['login', 'logout', 'clock_in', 'clock_out', 'break_start', 'break_end'].includes(e)
      ),
    };
  const projection = attendance
    ? { user_id: 1, clock_in: 1, clock_out: 1, worked_minutes: 1, status: 1 }
    : {
        actor_user_id: 1,
        approved_by_user_id: 1,
        at: 1,
        event: 1,
        entity_id: 1,
        entity: 1,
        'details.method': 1,
      };
  let events, total;
  if (intent === 'access_denials') {
    // Count and display the same scoped set, even as new denials arrive.
    const [page] = await req.db
      .collection('audit_log')
      .aggregate([
        { $match: filter },
        { $project: { actor_user_id: 1, at: 1, entity: 1, 'details.method': 1 } },
        {
          $facet: {
            count: [{ $count: 'records' }],
            latest: [{ $sort: { at: -1, _id: -1 } }, { $limit: 500 }],
          },
        },
      ])
      .toArray();
    events = page.latest;
    total = page.count[0]?.records ?? 0;
  } else {
    events = await req.db
      .collection(attendance ? 'shifts' : 'audit_log')
      .find(filter, { projection })
      .sort({ [field]: -1, _id: 1 })
      .limit(501)
      .toArray();
    if (events.length > 500)
      return {
        ...base,
        answer: 'More than 500 records matched. Choose a shorter period for the complete list.',
      };
  }
  const truncated = total > events.length;
  const ids = new Set(
    events
      .flatMap((e) => [e.user_id, e.actor_user_id, e.approved_by_user_id])
      .filter(Boolean)
      .map(String)
  );
  const { ObjectId } = require('mongodb');
  const staff = await req.db
    .collection('users')
    .find(
      {
        license,
        'branch_access.branch_id': { $in: [branch_id, String(branch_id)] },
        _id: {
          $in: [...ids].filter((id) => /^[a-f0-9]{24}$/i.test(id)).map((id) => new ObjectId(id)),
        },
      },
      { projection: { username: 1 } }
    )
    .toArray();
  const names = new Map(staff.map((u) => [String(u._id), u.username || 'Unnamed']));
  const name = (id) => names.get(String(id)) || 'Unassigned';
  const local = (date) => moment(date).tz(timezone).format('YYYY-MM-DD HH:mm');
  const rows = [];
  let note, answer, columns;
  if (intent === 'access_denials') {
    columns = ['Local time', 'Employee', 'Module', 'Request'];
    for (const e of events)
      rows.push([
        local(e.at),
        name(e.actor_user_id),
        e.entity || 'Unknown',
        e.details?.method || '—',
      ]);
    answer = total + (total === 1 ? ' rejected request recorded' : ' rejected requests recorded');
    if (truncated) answer += ' · showing the latest ' + rows.length;
    note =
      (truncated
        ? 'Only the latest ' +
          rows.length +
          ' requests are listed. Choose a shorter period for earlier requests. '
        : '') +
      'Authenticated requests returning HTTP 403 after outlet validation. This log covers recorded attempts only. It cannot prove an unauthorised change succeeded or identify intent.';
  } else if (attendance) {
    columns = ['Employee', 'Clock in', 'Clock out', 'Worked'];
    let minutes = 0,
      open = 0,
      missing = 0;
    for (const e of events) {
      const active = e.status === 'open';
      const valid =
        !active &&
        e.clock_out instanceof Date &&
        e.clock_out >= e.clock_in &&
        Number.isFinite(e.worked_minutes) &&
        e.worked_minutes >= 0;
      if (active) open++;
      else if (valid) minutes += e.worked_minutes;
      else missing++;
      rows.push([
        name(e.user_id),
        local(e.clock_in),
        active ? 'Open' : e.clock_out ? local(e.clock_out) : 'Missing',
        valid ? e.worked_minutes + ' min' : '—',
      ]);
    }
    answer =
      events.length +
      (events.length === 1 ? ' shift started · ' : ' shifts started · ') +
      open +
      ' open · ' +
      minutes +
      (minutes === 1 ? ' completed minute' : ' completed minutes') +
      (missing
        ? ' · ' + missing + (missing === 1 ? ' incomplete record' : ' incomplete records')
        : '');
    note =
      'Shifts are included by clock-in date. Completed shifts include their full recorded time, even across midnight. Open and incomplete shifts are excluded from minutes.';
  } else if (overrides) {
    columns = ['Day', 'Employee', 'Overrides', 'Receipts'];
    const groups = new Map();
    for (const e of events) {
      const id = String(e.actor_user_id),
        day = local(e.at).slice(0, 10);
      if (!names.has(id)) continue;
      const key = day + id;
      if (!groups.has(key)) groups.set(key, { day, id, count: 0, refs: new Set() });
      const g = groups.get(key);
      g.count++;
      if (e.entity_id) g.refs.add(String(e.entity_id));
    }
    for (const g of groups.values())
      if (g.count >= 3) rows.push([g.day, name(g.id), String(g.count), String(g.refs.size)]);
    answer = !events.length
      ? 'No manual price changes were recorded for this period'
      : !groups.size
        ? 'No recorded price changes could be linked to an employee'
        : !rows.length
          ? 'No employee had three or more recorded price changes on the same day'
          : rows.length +
            ' employee-days flagged across ' +
            events.length +
            ' recorded price overrides';
    note =
      'Review threshold is three or more overrides per employee per local day. Receipts count distinct recorded references. Unassigned events are excluded from flags. A flag alone does not establish misconduct.';
  } else {
    columns = ['Local time', 'Employee', 'Event', 'Approver', 'Reference'];
    for (const e of events)
      rows.push([
        local(e.at),
        name(e.actor_user_id),
        String(e.event || 'unknown').replace(/_/g, ' '),
        e.approved_by_user_id ? name(e.approved_by_user_id) : '—',
        e.entity_id ? String(e.entity_id) : '—',
      ]);
    answer =
      rows.length +
      ' recorded events · ' +
      new Set(events.map((e) => String(e.event))).size +
      ' event types';
    note =
      (intent === 'sensitive_activity'
        ? 'Includes sale, cash drawer, access and shift changes. '
        : '') +
      'Only recorded audit events are shown. A missing approver does not prove an action was unauthorised. Unassigned includes former staff.';
  }
  return {
    ...base,
    employee_ids: [...names.keys()],
    answer: answer + ' at ' + branch.branch_name + '.',
    presentation: {
      version: 1,
      title:
        titles[intent] +
        ' · ' +
        String(period).replace(/_/g, ' ') +
        (truncated ? ' · Latest ' + rows.length + ' of ' + total : ''),
      layout: 'visitHistory',
      paginate: true,
      compactPages: true,
      rows,
      columns,
      note: note + ' Times use ' + timezone + '.',
    },
  };
}
module.exports = { overrideTopic, supports, allowed, intentFrom, read };
