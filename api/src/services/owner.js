'use strict';
const { ObjectId } = require('mongodb');
const { readBusinessOverview } = require('./business-reports');
const { dayRanges } = require('./business-cloud-reports');
const { activeCatalog } = require('./ask-posnic-catalog');
const oid = (id) => new ObjectId(id);
const valid = (id) => typeof id === 'string' && /^[a-f0-9]{24}$/.test(id);
function check(ok, status = 403, code = 'forbidden') {
  if (!ok) throw Object.assign(new Error(code), { status, code });
}
const input = (ok) => check(ok, 422, 'unsupported');
const integer = (q) => Number.isSafeInteger(q) && q >= 0;
async function owner(db, identity, context, action, body = {}) {
  const user = identity.user,
    license = user.license;
  const read = identity.session?.ownerRead;
  check(read);
  check(
    require('../utils/account-authority').installationOwnerType(user.usertype) &&
      read.expiresAt > new Date() &&
      ['summary', 'stock', 'movements', 'report', 'statement'].includes(action)
  );
  check(read.branchIds.every((id) => context.branches.some((b) => b.id === id)));
  context = {
    ...context,
    branches: context.branches.filter((b) => read.branchIds.includes(b.id)),
  };
  const rights = context.branches.map((b) => ({
    branchId: b.id,
    companyId: 'Shop',
    currency: b.currency,
    actions: ['summary', 'cash', 'report', 'stock', 'export'],
  }));
  check(rights.length && rights.length === new Set(rights.map((g) => g.branchId)).size);
  const branch = (id) => context.branches.find((b) => b.id === id);
  const grant = (id, cap) =>
    rights.find(
      (g) =>
        g.branchId === id &&
        typeof g.companyId === 'string' &&
        g.companyId &&
        g.currency === branch(id)?.currency &&
        Array.isArray(g.actions) &&
        g.actions.includes(cap)
    );
  check(
    rights.every(
      (g) =>
        typeof g.companyId === 'string' &&
        g.companyId.trim() &&
        branch(g.branchId)?.currency === g.currency &&
        Array.isArray(g.actions)
    )
  );
  const financial = context.capabilities.includes('overview.read');
  const tenders = context.capabilities.includes('tenders.read');
  if (action === 'report') {
    const id = body.branchId,
      b = branch(id);
    check(financial && grant(id, 'report') && grant(id, 'summary'));
    const day = body.businessDate;
    input(typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day));
    const report = await require('./business-insights').readBusinessInsights(db, context, {
      branchId: id,
      from: day,
      to: day,
    });
    return {
      branchId: id,
      companyId: grant(id, 'report').companyId,
      currency: b.currency,
      day,
      details: report.details,
      discounts: report.discounts,
      ...(tenders && grant(id, 'cash') ? { payments: report.payments } : {}),
      coverage: 'partial',
    };
  }
  if (action === 'statement') {
    const id = body.branchId,
      b = branch(id);
    check(financial && grant(id, 'summary') && grant(id, 'export') && grant(id, 'report'));
    const day = body.businessDate;
    input(typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day));
    const s = await readBusinessOverview(
      db,
      context,
      { branchId: id, businessDate: day },
      { cloud: true }
    );
    const range = dayRanges(day, b.timezone)[0];
    return {
      version: 1,
      basis: 'management only',
      coverage: 'partial',
      companyId: grant(id, 'export').companyId,
      branchId: id,
      name: b.name,
      day,
      zone: b.timezone,
      start: range.$gte,
      end: range.$lt,
      currency: b.currency,
      precision: b.currencyDigits,
      billedMinor: s.billedSalesMinor,
      refundsMinor: s.refundsMinor,
      netMinor: s.salesAfterReturnsMinor,
      observedAt: s.preparedAt,
    };
  }
  const stock = context.capabilities.includes('stock.read');
  if (action === 'summary') {
    check(context.capabilities.includes('overview.read'));
    const queue = context.branches.filter((b) => grant(b.id, 'summary'));
    check(queue.length);
    const rows = [];
    async function worker() {
      while (queue.length) {
        const b = queue.shift(),
          g = grant(b.id, 'summary');
        const day =
          body.businessDate ??
          new Intl.DateTimeFormat('sv-SE', { timeZone: b.timezone }).format(new Date());
        input(typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day));
        const range = dayRanges(day, b.timezone)[0];
        const row = {
          branchId: b.id,
          name: b.name,
          companyId: g.companyId,
          currency: b.currency,
          precision: b.currencyDigits,
          zone: b.timezone,
          businessDate: day,
          start: range.$gte,
          end: range.$lt,
          coverage: 'missing',
          netMinor: null,
          observedAt: null,
          actions: g.actions.filter(
            (a) =>
              ['summary', 'report'].includes(a) ||
              (a === 'export' && g.actions.includes('report')) ||
              (a === 'cash' && tenders) ||
              (a === 'approvals' && context.capabilities.includes('approvals.read')) ||
              (stock &&
                [
                  'stock',
                  'cost',
                  'transfers',
                  'request',
                  'approve',
                  'dispatch',
                  'receive',
                  'cancel',
                  'hold',
                  'writeoff',
                ].includes(a))
          ),
        };
        try {
          const s = await readBusinessOverview(
            db,
            context,
            { branchId: b.id, businessDate: day },
            { cloud: true }
          );
          Object.assign(row, {
            coverage: 'partial',
            netMinor: s.salesAfterReturnsMinor,
            billedMinor: s.billedSalesMinor,
            refundsMinor: s.refundsMinor,
            completedSales: s.completedSales,
            observedAt: s.preparedAt,
            lastRecordAt: s.freshness.sourceUpdatedAt,
          });
        } catch (e) {
          if (e.status !== 503) throw e;
        }
        if (row.actions.includes('cash')) {
          const closed = await db
            .collection('cashregister')
            .find(
              {
                license,
                branch_id: oid(b.id),
                register_status: 'Closed',
                register_closedate: range,
              },
              {
                projection: {
                  closing_expected: 1,
                  closing_counted: 1,
                  register_name: 1,
                  register_closedate: 1,
                },
              }
            )
            .limit(101)
            .maxTimeMS(400)
            .toArray();
          const { minorUnits } = require('./business-metrics');
          row.closes = closed.slice(0, 100).map((c) => {
            const close = { id: String(c._id), name: c.register_name, at: c.register_closedate };
            try {
              const expected = minorUnits(c.closing_expected, b.currencyDigits),
                counted = minorUnits(c.closing_counted, b.currencyDigits);
              return { ...close, expected, counted, variance: counted - expected };
            } catch {
              return close;
            }
          });
          row.cashVarianceMinor =
            closed.length &&
            closed.length <= 100 &&
            row.closes.every((c) => Number.isSafeInteger(c.variance))
              ? row.closes.reduce((sum, c) => sum + c.variance, 0)
              : null;
          if (!Number.isSafeInteger(row.cashVarianceMinor)) row.cashVarianceMinor = null;
        }
        if (!body.businessDate && row.actions.includes('approvals')) {
          const decisions = await require('./business-decisions').listDecisions(
            db,
            identity.session._id,
            { branchId: b.id }
          );
          row.approvals = decisions.entries
            .filter((e) => e.state === 'pending')
            .map(({ id, expiresAt }) => ({ id, expiresAt }));
        }
        if (!body.businessDate && row.actions.includes('stock')) {
          try {
            const snapshot = await require('./business-stock-reports').readStockSummary(
              db,
              context,
              { branchId: b.id }
            );
            row.lowStock = {
              count: snapshot.lowItemCount,
              at: snapshot.preparedAt,
              state: snapshot.freshness.state,
              items: snapshot.lowItems.map(({ name, unit, availableMilli, thresholdMilli }) => ({
                name,
                unit,
                availableMilli,
                thresholdMilli,
              })),
            };
          } catch (e) {
            if (e.status !== 503) throw e;
            row.lowStock = null;
          }
        }
        rows.push(row);
      }
    }
    await Promise.all(Array.from({ length: Math.min(queue.length, 4) }, worker));
    return {
      version: 1,
      capabilities: ['summary'],
      rows: rows.sort((a, b) => a.name.localeCompare(b.name)),
    };
  }
  check(stock);
  const orders = db.collection('owner_transfers');
  if (action === 'stock' || action === 'movements') {
    input(valid(body.branchId));
    const permittedBranch = grant(body.branchId, 'stock');
    check(permittedBranch);
    const id = String(permittedBranch.branchId);
    const base = { license, branch_id: oid(id) };
    const filter = {
      ...base,
      ...activeCatalog(true),
      'branch_access.1': { $exists: false },
      $or: [{ 'branch_access.branch_id': oid(id) }, { 'branch_access.0': { $exists: false } }],
    };
    if (action === 'movements') {
      input(valid(body.itemId));
      check(await db.collection('items').findOne({ ...filter, _id: oid(body.itemId) }));
      const movements = await db
        .collection('stocklogs')
        .find(
          { ...base, view_item_id: oid(body.itemId), stocklog: true },
          { projection: { count: 1, opening_balance: 1, closing_balance: 1, created_date: 1 } }
        )
        .sort({ _id: -1 })
        .limit(50)
        .toArray();
      return {
        movements: movements.map((m) => ({
          id: String(m._id),
          at: m.created_date,
          delta: m.count,
          before: m.opening_balance,
          after: m.closing_balance,
        })),
      };
    }
    input(typeof body.q === 'string' && body.q.trim() && body.q.length <= 80);
    const q = String(body.q).trim(),
      items = await db
        .collection('items')
        .find({ $and: [filter, { $or: [{ itemid: q }, { barcode_id: q }, { name: q }] }] })
        .limit(51)
        .maxTimeMS(900)
        .toArray();
    const permitted = rights
      .filter(
        (g) =>
          g.companyId === grant(id, 'stock').companyId &&
          g.currency === branch(id).currency &&
          g.actions.includes('transfers')
      )
      .map((g) => g.branchId);
    const open = permitted.includes(id)
      ? await orders
          .find(
            {
              license,
              companyId: grant(id, 'stock').companyId,
              currency: branch(id).currency,
              from: { $in: permitted },
              to: { $eq: id },
              status: { $in: ['transit', 'held'] },
              'lines.destinationItem': { $in: items.map((p) => String(p._id)) },
            },
            { projection: { lines: 1 } }
          )
          .limit(501)
          .maxTimeMS(500)
          .toArray()
      : null;
    const mappings = await db
      .collection('owner_variants')
      .find({
        license,
        companyId: grant(id, 'stock').companyId,
        currency: branch(id).currency,
        simple: true,
        items: { $in: items.map((p) => p._id) },
      })
      .limit(101)
      .toArray();
    return {
      truncated: items.length > 50,
      items: items.slice(0, 50).map((p) => {
        const matches = mappings.filter(
          (v) => v.items.some((k) => k.equals(p._id)) && v.unit === p.unit && v.sku === p.itemid
        );
        const v = matches.length === 1 ? matches[0] : null;
        const incoming =
          open && open.length <= 500
            ? open
                .flatMap((t) => t.lines)
                .filter(
                  (l) => l.destinationItem === String(p._id) && l.variantId === String(v?._id)
                )
                .reduce((sum, l) => sum + l.quantity - l.received - l.damaged, 0)
            : null;
        const onHand =
          integer(p.available_quantity) && !p.pending_stock_journals?.length
            ? p.available_quantity
            : null;
        const cost =
          grant(id, 'cost') &&
          integer(v?.costMinor) &&
          onHand !== null &&
          integer(onHand * v.costMinor);
        return {
          itemId: String(p._id),
          variantId: v ? String(v._id) : null,
          sku: p.itemid,
          name: p.name,
          barcode: p.barcode_id,
          unit: p.unit,
          onHand,
          incoming: v && integer(incoming) ? incoming : null,
          observedAt: p.updated_date ?? null,
          ...(cost
            ? {
                basis: 'approved standard',
                unitCostMinor: v.costMinor,
                valueMinor: onHand * v.costMinor,
              }
            : {}),
          ...(integer(p.reorder_point) && onHand !== null
            ? { threshold: p.reorder_point, low: onHand <= p.reorder_point }
            : {}),
        };
      }),
    };
  }
  check(false);
}
module.exports = { owner };
