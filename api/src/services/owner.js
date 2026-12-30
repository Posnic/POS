'use strict';
const { ObjectId } = require('mongodb');
const { isDeepStrictEqual } = require('node:util');
const { readBusinessOverview } = require('./business-reports');
const { dayRanges } = require('./business-cloud-reports');
const { activeCatalog } = require('./ask-posnic-catalog');
const { quantity } = require('./business-stock-facts');

const ItemRepository = require('../repositories/item.repository');
const { scope } = require('./stock-transfer');
const oid = (id) => new ObjectId(id);
const valid = (id) => typeof id === 'string' && /^[a-f0-9]{24}$/.test(id);
function check(ok, status = 403, code = 'forbidden') {
  if (!ok) throw Object.assign(new Error(code), { status, code });
}
const conflict = (ok) => check(ok, 409, 'conflict');
const input = (ok) => check(ok, 422, 'unsupported');
const integer = (q) => Number.isSafeInteger(q) && q >= 0;

function measuredUnits(value, signed = false) {
  try {
    return quantity(value, signed);
  } catch {
    return null;
  }
}

// Never round a fraction of a minor currency unit into a book value.
function measuredValue(milli, cost) {
  if (!integer(milli) || !integer(cost)) return null;
  const product = BigInt(milli) * BigInt(cost);
  if (product % 1000n !== 0n) return null;
  const amount = Number(product / 1000n);
  return integer(amount) ? amount : null;
}
async function owner(db, identity, context, action, body = {}, verify = async () => {}) {
  const user = identity.user,
    license = user.license,
    userId = user._id;
  const grants = async () =>
    db
      .collection('owner_grants')
      .find({
        license,
        userId,
        verified: true,
        expiresAt: { $gt: new Date() },
        branchId: { $in: context.branches.map((b) => b.id) },
      })
      .limit(101)
      .toArray();
  const read = identity.session?.ownerRead;
  if (read) {
    check(
      require('../utils/account-authority').installationOwnerType(user.usertype) &&
        read.expiresAt > new Date() &&
        ['summary', 'stock', 'movements', 'report', 'statement', 'compareRecovery'].includes(action)
    );
    check(read.branchIds.every((id) => context.branches.some((b) => b.id === id)));
    context = {
      ...context,
      branches: context.branches.filter((b) => read.branchIds.includes(b.id)),
    };
  }
  const rights = read
    ? context.branches.map((b) => ({
        branchId: b.id,
        companyId: 'Shop',
        currency: b.currency,
        actions: ['summary', 'cash', 'report', 'stock', 'export'],
      }))
    : await grants();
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
  if (action === 'compareRecovery') {
    const id = body.branchId;
    check(
      read &&
        financial &&
        tenders &&
        context.capabilities.includes('stock.read') &&
        grant(id, 'report') &&
        grant(id, 'stock') &&
        grant(id, 'cash') &&
        String(license) === context.businessId
    );
    const result = await require('./recovered-sale').compareRecoveredSale(
      db,
      context.businessId,
      branch(id),
      body.copy
        ? require('./recovered-sale').recoveryFacts(context.businessId, branch(id), body.copy)
        : body
    );
    await verify();
    check(read.expiresAt > new Date());
    return result;
  }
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
            const { verifiedItems: verified, unavailableItems: unavailable } = snapshot.coverage;
            row.stockCoverage = { verified, unavailable };
            // No measured quantity means there is no count when all candidates were unknown.
            row.lowStock =
              !verified && unavailable
                ? null
                : {
                    count: snapshot.lowItemCount,
                    at: snapshot.preparedAt,
                    state: snapshot.freshness.state,
                    items: snapshot.lowItems.map(
                      ({ name, unit, availableMilli, thresholdMilli }) => ({
                        name,
                        unit,
                        availableMilli,
                        thresholdMilli,
                      })
                    ),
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
      input(valid(body.itemId) && (body.cursor === undefined || valid(body.cursor)));
      check(await db.collection('items').findOne({ ...filter, _id: oid(body.itemId) }));
      const movements = await db
        .collection('stocklogs')
        .find(
          {
            ...base,
            view_item_id: oid(body.itemId),
            stocklog: true,
            ...(body.cursor ? { _id: { $lt: oid(body.cursor) } } : {}),
          },
          { projection: { count: 1, opening_balance: 1, closing_balance: 1, created_date: 1 } }
        )
        .sort({ _id: -1 })
        .limit(51)
        .toArray();
      return {
        nextCursor: movements.length > 50 ? String(movements[49]._id) : null,
        movements: movements.slice(0, 50).map((m) => ({
          id: String(m._id),
          at: m.created_date,
          delta: m.count,
          before: m.opening_balance,
          after: m.closing_balance,
        })),
      };
    }
    input(typeof body.q === 'string' && body.q.trim() && body.q.length <= 80);
    input(body.quantityScale === undefined || body.quantityScale === '1000');
    const measured = body.quantityScale === '1000';
    const q = String(body.q).trim(),
      items = await db
        .collection('items')
        .find({ $and: [filter, { $or: [{ itemid: q }, { barcode_id: q }, { name: q }] }] })
        .limit(51)
        .maxTimeMS(900)
        .toArray();
    const defaults =
      measured && items.some((item) => item.reorder_point == null)
        ? await db
            .collection('branches')
            .findOne(
              { _id: oid(id), license },
              { projection: { notification_range: 1 }, maxTimeMS: 250 }
            )
        : null;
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
        const availableMilli =
          measured &&
          (p.pending_stock_journals == null ||
            (Array.isArray(p.pending_stock_journals) && p.pending_stock_journals.length === 0))
            ? measuredUnits(p.available_quantity, true)
            : null;
        const thresholdMilli = measured
          ? measuredUnits(p.reorder_point ?? defaults?.notification_range)
          : null;
        const valueMinor =
          !grant(id, 'cost') || !integer(v?.costMinor)
            ? null
            : measured
              ? measuredValue(availableMilli, v.costMinor)
              : onHand !== null && integer(onHand * v.costMinor)
                ? onHand * v.costMinor
                : null;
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
          ...(valueMinor !== null
            ? { basis: 'approved standard', unitCostMinor: v.costMinor, valueMinor }
            : {}),
          ...(measured
            ? {
                availableMilli,
                thresholdMilli,
                ...(availableMilli !== null && thresholdMilli !== null
                  ? { low: availableMilli <= thresholdMilli }
                  : {}),
              }
            : integer(p.reorder_point) && onHand !== null
              ? { threshold: p.reorder_point, low: onHand <= p.reorder_point }
              : {}),
        };
      }),
    };
  }
  const allowed = (t, a) =>
    [t.from, t.to].every(
      (id) =>
        grant(id, 'transfers')?.companyId === t.companyId &&
        grant(id, a)?.companyId === t.companyId &&
        branch(id)?.currency === t.currency
    );
  const canAct = (t, action) =>
    allowed(t, action) && !(action === 'approve' && t.requester === String(userId));
  const stages = {
    requested: ['approve', 'cancel'],
    approved: ['dispatch', 'cancel'],
    transit: ['receive', 'hold'],
    held: ['receive'],
    disputed: ['writeoff'],
  };
  const view = (t) => {
    check(t && allowed(t, 'transfers'));
    return {
      id: String(t._id),
      from: t.from,
      to: t.to,
      status: t.status,
      reason: t.reason,
      version: t.version,
      lines: t.lines.map(({ cost, ...line }) => ({
        ...line,
        ...(allowed(t, 'cost') ? { unitCostMinor: cost } : {}),
        inTransit: ['transit', 'held'].includes(t.status)
          ? line.quantity - line.received - line.damaged
          : 0,
      })),
      timeline: t.timeline,
      actions: (stages[t.status] || []).filter((a) => canAct(t, a)),
    };
  };
  const ops = db.collection('owner_operations');
  const key = { license, userId, operationId: body.operationId };
  if (action === 'list') {
    const paged = body.scope !== undefined;
    input(!paged || ['all', 'open'].includes(body.scope));
    input(body.before === undefined || (paged && valid(body.before)));
    // Apply both endpoints' company and currency grants before the page limit.
    // Otherwise obsolete routes can crowd visible transfers out of the directory.
    const groups = [];
    for (const { branchId, companyId, currency } of rights) {
      if (!grant(branchId, 'transfers')) continue;
      let group = groups.find((r) => r.companyId === companyId && r.currency === currency);
      if (!group) {
        group = { companyId, currency, ids: [] };
        groups.push(group);
      }
      group.ids.push(branchId);
    }
    check(groups.length);
    const size = paged ? 25 : 100;
    const result = await orders
      .find({
        license,
        $or: groups.map(({ companyId, currency, ids }) => ({
          companyId,
          currency,
          from: { $in: ids },
          to: { $in: ids },
        })),
        ...(body.scope === 'open' ? { status: { $in: Object.keys(stages) } } : {}),
        ...(body.before ? { _id: { $lt: oid(body.before) } } : {}),
      })
      .sort({ _id: -1 })
      .limit(paged ? size + 1 : size)
      .toArray();
    const transfers = result.slice(0, size).map(view);
    return paged
      ? {
          transfers,
          scope: body.scope,
          nextBefore: result.length > size ? transfers[size - 1].id : null,
        }
      : { transfers };
  }
  if (action === 'history') {
    input(valid(body.id));
    view(await orders.findOne({ _id: oid(body.id), license }));
    const events = await ops
      .find(
        {
          license,
          order: oid(body.id),
          ...(body.before ? { version: { $lt: Number(body.before) } } : {}),
        },
        { projection: { version: 1, event: 1, _id: 0 } }
      )
      .sort({ version: -1 })
      .limit(50)
      .toArray();
    return { events };
  }
  if (action === 'detail') {
    input(valid(body.id));
    return view(await orders.findOne({ _id: oid(body.id), license }));
  }
  input(
    typeof body.operationId === 'string' &&
      /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(body.operationId)
  );
  if (action === 'operation') {
    const op = await ops.findOne({ _id: key });
    check(op, 404, 'unavailable');
    return view(await orders.findOne({ _id: op.order, license }));
  }
  input(
    Object.keys(body).every((k) =>
      ['id', 'version', 'operationId', 'from', 'to', 'reason', 'lines'].includes(k)
    )
  );
  if (body.lines !== undefined)
    input(
      ['request', 'receive'].includes(action) &&
        Array.isArray(body.lines) &&
        body.lines.every(
          (l) => l && Object.keys(l).every((k) => ['sku', 'quantity', 'damaged'].includes(k))
        )
    );
  const age = Date.now() - new Date(identity.session.authenticatedAt).getTime();
  check(age >= 0 && age < 600000, 401, 'step_up');
  try {
    return await db.client.withSession((session) =>
      session.withTransaction(
        async () => {
          const options = { session };
          const prior = await ops.findOne({ _id: key }, options);
          if (prior) {
            conflict(prior.action === action && isDeepStrictEqual(prior.body, body));
            return view(await orders.findOne({ _id: prior.order, license }, options));
          }
          let t;
          if (action === 'request') {
            input(
              valid(body.from) &&
                valid(body.to) &&
                body.from !== body.to &&
                typeof body.reason === 'string' &&
                body.reason.trim() &&
                body.reason.length <= 200
            );
            t = {
              _id: new ObjectId(),
              license,
              from: body.from,
              to: body.to,
              companyId: grant(body.from, 'request')?.companyId,
              currency: branch(body.from)?.currency,
              reason: body.reason,
              requester: String(userId),
              version: 0,
              status: 'requested',
              lines: [],
              timeline: [],
            };
          } else {
            input(valid(body.id));
            t = await orders.findOne({ _id: oid(body.id), license }, options);
            check(t);
          }
          check(
            t.companyId &&
              canAct(t, action) &&
              [t.from, t.to].every((id) => grant(id, action).singleWriter === true)
          );
          // Check branch access before distinguishing a stale version from an invalid stage.
          const ctx = { license, userId, branch: oid(t.from), userName: user.username };
          const assigned = await scope(db, ctx, options);
          check(
            [t.from, t.to].every((id) =>
              assigned.some((b) => String(b._id) === id && b.stock_management_log === true)
            )
          );
          conflict(t.version === body.version);
          if (action !== 'request') check(stages[t.status]?.includes(action));
          if (action === 'request' || action === 'receive') {
            input(
              Array.isArray(body.lines) &&
                body.lines.length > 0 &&
                body.lines.length <= 30 &&
                new Set(body.lines.map((l) => l?.sku)).size === body.lines.length
            );
            for (const l of body.lines) {
              input(
                typeof l?.sku === 'string' &&
                  l.sku.length &&
                  l.sku.length <= 80 &&
                  integer(l.quantity)
              );
              if (action === 'request') {
                input(l.quantity > 0 && l.damaged === undefined);
                t.lines.push({ sku: l.sku, quantity: l.quantity, received: 0, damaged: 0 });
              } else
                input(
                  t.lines.some((x) => x.sku === l.sku) &&
                    integer(l.damaged ?? 0) &&
                    l.quantity + (l.damaged ?? 0) > 0
                );
            }
          }
          if (['hold', 'writeoff'].includes(action))
            input(
              typeof body.reason === 'string' && body.reason.trim() && body.reason.length <= 200
            );
          const event = {
            ...(['hold', 'writeoff'].includes(action) ? { reason: body.reason } : {}),
            action,
            at: new Date(),
            actor: String(userId),
            operationId: body.operationId,
            changes: [],
          };
          for (const line of t.lines) {
            if (['cancel', 'hold', 'writeoff'].includes(action)) break;
            if (action === 'receive' && !body.lines.some((l) => l.sku === line.sku)) continue;
            const pair = [];
            for (const id of [t.from, t.to]) {
              const found = await db
                .collection('items')
                .find(
                  { license, branch_id: oid(id), itemid: line.sku, ...activeCatalog(true) },
                  options
                )
                .limit(2)
                .toArray();
              const p = found[0];
              input(
                found.length === 1 &&
                  p.unit &&
                  p.name &&
                  integer(p.available_quantity) &&
                  !p.pending_stock_journals?.length &&
                  !p.branch_access?.length &&
                  !p.serial_number &&
                  !p.batch_number &&
                  !p.expiry_date &&
                  !p.items_expiry_date &&
                  p.demo_pack === undefined
              );
              pair.push(p);
            }
            const [a, b] = pair;
            const mappings = await db
              .collection('owner_variants')
              .find(
                {
                  license,
                  companyId: t.companyId,
                  sku: line.sku,
                  simple: true,
                  unit: a.unit,
                  items: { $all: [a._id, b._id] },
                },
                options
              )
              .limit(2)
              .toArray();
            input(mappings.length === 1);
            const mapping = mappings[0];
            input(
              mapping &&
                integer(mapping.costMinor) &&
                mapping.currency === t.currency &&
                a.unit === b.unit &&
                (action === 'receive' || a.name === b.name)
            );
            input(integer((action === 'receive' ? line.cost : mapping.costMinor) * line.quantity));
            const pinned = {
              sourceItem: String(a._id),
              destinationItem: String(b._id),
              variantId: String(mapping._id),
              unit: a.unit,
              cost: action === 'receive' ? line.cost : mapping.costMinor,
            };
            if (action === 'request')
              Object.assign(line, pinned, {
                sourceBefore: a.available_quantity,
                destinationBefore: b.available_quantity,
              });
            else conflict(Object.entries(pinned).every(([k, v]) => line[k] === v));
            const outgoing = action === 'dispatch';
            if (!outgoing && action !== 'receive') continue;
            const l = outgoing ? line : body.lines.find((x) => x.sku === line.sku);
            if (!l) continue;
            const quantity = l.quantity,
              damaged = outgoing ? 0 : (l.damaged ?? 0);
            if (!outgoing) {
              conflict(quantity + damaged <= line.quantity - line.received - line.damaged);
              line.received += quantity;
              line.damaged += damaged;
            }
            const item = outgoing ? a : b,
              before = item.available_quantity,
              after = before + (outgoing ? -quantity : quantity);
            conflict(integer(after));
            const leg = { item: String(item._id), branch: outgoing ? t.from : t.to, before, after };
            if (quantity)
              await new ItemRepository().postTransferLeg(
                db,
                leg,
                outgoing,
                quantity,
                String(t._id),
                ctx,
                options
              );
            event.changes.push({ ...leg, sku: line.sku, damaged });
          }
          if (action === 'approve') t.status = 'approved';
          if (action === 'cancel') t.status = 'cancelled';
          if (action === 'dispatch') t.status = 'transit';
          if (action === 'receive' && t.lines.every((l) => l.received + l.damaged === l.quantity))
            t.status = t.lines.some((l) => l.damaged) ? 'disputed' : 'received';
          if (action === 'hold') t.status = 'held';
          if (action === 'writeoff') {
            t.status = 'written_off';
            event.changes = t.lines
              .filter((l) => l.damaged)
              .map((l) => ({ sku: l.sku, writtenOff: l.damaged }));
          }
          t.timeline = [...t.timeline.slice(-19), event];
          t.version++;
          await orders.replaceOne({ _id: t._id, license }, t, { ...options, upsert: true });
          await ops.insertOne(
            { _id: key, license, order: t._id, version: t.version, action, body, event },
            options
          );
          await db
            .collection('owner_outbox')
            .insertOne({ _id: key, license, order: t._id, version: t.version, event }, options);
          const fresh = await verify();
          if (fresh) check(isDeepStrictEqual(fresh.user, user));
          check(isDeepStrictEqual(await grants(), rights));
          return view(t);
        },
        { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } }
      )
    );
  } catch (e) {
    if (e.code === 11000) {
      const prior = await ops.findOne({ _id: key });
      conflict(prior && prior.action === action && isDeepStrictEqual(prior.body, body));
      return view(await orders.findOne({ _id: prior.order, license }));
    }
    if (e.statusCode) check(false, e.statusCode, e.statusCode === 403 ? 'forbidden' : 'conflict');
    if (e.code === 20) check(false, 503, 'transaction_required');
    throw e;
  }
}
module.exports = { owner };
