'use strict';
// Supervisor-side example only. Only synthetic branch and practice receipt data.
// The supervisor fixes both record IDs. The signed page can only name an event.
// Keep the example usable on hosts without the newer reporting helper.
// Unknown flag encodings, including arrays, require review before export.
function liveSale(row) {
  return ['deleted', 'is_deleted', 'training', 'is_training'].every(
    key => [undefined, null, false, 0, '0', 'false'].includes(row[key])
  );
}
const day = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
function cents(amount) {
  if (typeof amount !== 'number') return null;
  const minor = Math.round(amount * 100);
  return Number.isSafeInteger(minor) && minor >= 0 && minor / 100 === amount ? minor : null;
}
function settlementReader(db, scope, saleId, returnId) {
  if (
    db.databaseName !== 'practice' ||
    ![scope.license, scope.branchId, saleId, returnId].every((id) =>
      /^[0-9a-f]{24}$/.test(id?.toHexString?.())
    )
  )
    throw Error('Use an isolated practice database and synthetic identities');
  const filter = {
    _id: saleId,
    license: scope.license,
    branch_id: scope.branchId,
  };
  const refundKey = 'RFS' + returnId.toHexString();
  const projection = {
    payment_status: 1,
    sale_process: 1,
    currencyCode: 1,
    currencyDigits: 1,
    sales_total: 1,
    items_total: 1,
    tax: 1,
    date: 1,
    refund_reconciliation_pending: 1,
    deleted: 1,
    is_deleted: 1,
    training: 1,
    is_training: 1,
    'items_return.returnArray.returnId': 1,
    'items_return.returnArray.returnDate': 1,
    'items_return.returnArray.itemsTotalAmount': 1,
    'items_return.returnArray.returnObjId': 1,
    'return_refund_transactions.return_id': 1,
    'return_refund_transactions.return_obj_id': 1,
    'return_refund_transactions.created_at': 1,
    'return_refund_transactions.amount': 1,
  };
  return async (eventId) => {
    if (!['demo-sale-1', 'demo-refund-2'].includes(eventId)) return null;
    const row = await db.collection('practice_pos_receipts').findOne(filter, { projection });
    const branch = await db
      .collection('branches')
      .findOne(
        { _id: filter.branch_id, license: filter.license },
        { projection: { currency: 1, time_zone: 1 } }
      );
    if (branch?.currency !== 'USD' || branch.time_zone !== 'America/New_York') return null;
    if (
      !row ||
      !liveSale(row) ||
      row.payment_status !== 'Paid' ||
      row.currencyCode !== 'USD' ||
      row.currencyDigits !== 2 ||
      row.tax !== 0 ||
      row.refund_reconciliation_pending ||
      !(row.date instanceof Date) ||
      !Number.isFinite(+row.date)
    )
      return null;
    const total = cents(row.sales_total);
    const remaining = cents(row.items_total);
    if (!total || remaining === null) return null;
    const snapshots = row.items_return ?? [];
    const markers = row.return_refund_transactions ?? [];
    if (!Array.isArray(snapshots) || !Array.isArray(markers)) return null;
    const refund = eventId === 'demo-refund-2';
    let amountMinor = total,
      date = row.date;
    if (row.sale_process === 'Add') {
      if (refund || snapshots.length || markers.length || remaining !== total) return null;
    } else {
      // This sample handles a single return. Line snapshot and payment marker
      // are two representations of one refund, never two exportable events.
      if (snapshots.length !== 1 || markers.length !== 1) return null;
      const entry = snapshots[0]?.returnArray,
        marker = markers[0];
      const returned = cents(entry?.itemsTotalAmount);
      if (
        !returned ||
        returned !== cents(marker?.amount) ||
        total - returned !== remaining ||
        row.sale_process !== (remaining ? 'PartialReturn' : 'FullReturn') ||
        entry.returnId !== refundKey ||
        marker.return_id !== refundKey ||
        !returnId.equals(entry.returnObjId) ||
        !returnId.equals(marker.return_obj_id) ||
        !(entry.returnDate instanceof Date) ||
        !(marker.created_at instanceof Date) ||
        +entry.returnDate !== +marker.created_at ||
        entry.returnDate < row.date
      )
        return null;
      if (refund) {
        amountMinor = returned;
        date = entry.returnDate;
      }
    }
    return {
      shop: 'demo-shop',
      company: 'demo-company',
      item: 'demo-item',
      itemId: '51',
      account: 'demo-account',
      accountId: '27',
      currency: 'USD',
      taxMinor: 0,
      settled: true,
      eventId,
      amountMinor,
      date: day.format(date),
      ...(refund ? { kind: 'refund', saleId: 'demo-sale-1' } : { kind: 'sale' }),
    };
  };
}
module.exports = { settlementReader };
