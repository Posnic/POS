'use strict';

const approval = require('../utils/order-approval');
const { notifyKotReady } = require('../helpers/kot-notify');
const { notifyOrderResolved } = require('../helpers/order-attention');

// The till and Business share the same conditional transition. Only the writer
// that actually moved the order can release a kitchen ticket and stop its alarm.
async function applyOrderDecision({ sales, filter, state, decision, actor, branchId, by, reason }) {
  const move = approval.transition(state, decision);
  if (!move.allowed) {
    return {
      status: false,
      message: move.reason || 'That order cannot be changed',
      data: { state: move.state },
    };
  }
  const saleId = String(filter._id.$eq);
  if (state !== move.state) {
    const now = new Date();
    const result = await sales.updateOne(
      { ...filter, order_state: { $eq: state ?? null } },
      {
        $set: {
          order_state: move.state,
          order_state_at: now,
          updated_date: now,
          order_state_by: actor || '',
          order_state_reason: String(reason || '').slice(0, 300),
        },
      }
    );
    if (result?.matchedCount !== 1) {
      return { status: false, message: 'Order changed. Refresh before deciding.', data: null };
    }
    if (move.printKitchenTicket) notifyKotReady({ branchId, saleId, reason: 'approved' });
    notifyOrderResolved({ branchId, saleId, state: move.state, by: by ? String(by) : 'person' });
  }
  return {
    status: true,
    message: move.state === approval.ORDER_STATE.ACCEPTED ? 'Order accepted' : 'Order rejected',
    data: { sale_id: saleId, state: move.state, printed: move.printKitchenTicket },
  };
}

module.exports = { applyOrderDecision };
