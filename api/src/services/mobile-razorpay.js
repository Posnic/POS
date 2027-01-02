'use strict';
const { createHash } = require('crypto');
const { decryptField } = require('../utils/secret-field');
const { fail } = require('../utils/branch-access');

function gateway(branch) {
  const g = branch.payment_gateway;
  if (g?.name !== 'razorpay' || ![true, 'true'].includes(g.status)) return null;
  try {
    const key = decryptField(g.key);
    const secret = decryptField(g.secret);
    if (!/^rzp_(test|live)_[a-zA-Z0-9]+$/.test(key) || !secret) return null;
    return {
      account: {
        id: createHash('sha256').update(key).digest('hex'),
        test: key.startsWith('rzp_test_'),
      },
      client: () => new (require('razorpay'))({ key_id: key, key_secret: secret }),
      // The Node SDK filters out X-Refund-Idempotency. Use the normal refund
      // endpoint directly so only this POST receives the review-specific key.
      async refund(paymentId, payload, refundKey) {
        if (!/^pay_[a-zA-Z0-9]+$/.test(paymentId) || !refundKey) throw Error('Invalid refund');
        const { data } = await require('axios').post(
          'https://api.razorpay.com/v1/payments/' + paymentId + '/refund',
          payload,
          {
            auth: { username: key, password: secret },
            headers: { 'X-Refund-Idempotency': refundKey },
            timeout: 15000,
            maxRedirects: 0,
          }
        );
        return data;
      },
    };
  } catch {
    return null;
  }
}

// Never forward gateway error objects (which may contain request credentials).
async function request(action) {
  try {
    return await action();
  } catch {
    fail('Razorpay could not confirm the request. Check the same payment again.', 503);
  }
}

async function collect(journal, intent, c, deps) {
  if (deps.cancel && !intent.qr) {
    const cancelled = await journal.updateOne(
      { _id: intent._id, state: 'awaiting-upi', qr: { $exists: false } },
      { $set: { state: 'cancelled' } }
    );
    return { status: cancelled.modifiedCount ? 'cancelled' : 'checking' };
  }
  const g = gateway(c.branch);
  const p = intent.sale.payment;
  if (!g || g.account.id !== p.gatewayId || c.config.gateway?.id !== p.gatewayId)
    fail('UPI gateway changed. Check this payment at the till.', 409);
  const qr = (deps.razorpay || g.client()).qrCode;
  const amount = p.method === 'split' ? p.upiAmount : intent.sale.total;
  const selector = { _id: intent._id, state: 'awaiting-upi' };
  const now = Math.floor(Date.now() / 1000);
  if (!intent.qr) {
    // A single owner can issue the code. An unpersisted QR is never shown.
    const claim = await journal.updateOne(
      {
        ...selector,
        qr: { $exists: false },
        $or: [{ creatingUntil: { $exists: false } }, { creatingUntil: { $lte: now } }],
      },
      { $set: { creatingUntil: now + 60 } }
    );
    if (claim.modifiedCount !== 1) return { status: 'creating' };
    const result = await request(() =>
      qr.create({
        type: 'upi_qr',
        name: 'Posnic Mobile',
        usage: 'single_use',
        fixed_amount: true,
        payment_amount: amount,
        close_by: now + 900,
        notes: { sale: String(intent.serverId) },
      })
    );
    if (
      !/^qr_[A-Za-z0-9]+$/.test(result?.id) ||
      result.status !== 'active' ||
      result.type !== 'upi_qr' ||
      result.usage !== 'single_use' ||
      !result.fixed_amount ||
      result.payment_amount !== amount ||
      !Number.isSafeInteger(result.close_by) ||
      !/^https:\/\/(?:[a-z0-9-]+\.)*(?:razorpay\.com|rzp\.io)\//i.test(result.image_url)
    )
      fail('Razorpay returned an invalid QR code.', 502);
    const code = { id: result.id, image: result.image_url, expires: result.close_by };
    const saved = await journal.updateOne(
      { ...selector, creatingUntil: now + 60, qr: { $exists: false } },
      { $set: { qr: code }, $unset: { creatingUntil: '' } }
    );
    if (!saved.modifiedCount) return { status: 'creating' };
    return { status: 'waiting', ...code };
  }
  const code = intent.qr;
  const data = await request(() => qr.fetchAllPayments(code.id, { count: 100 }));
  if (!Array.isArray(data?.items)) fail('Invalid payment response.', 502);
  const payments = data.items.filter((row) => row.status !== 'failed');
  if (!payments.length) {
    if (now < code.expires && !deps.cancel) return { status: 'waiting', ...code };
    let state = await request(() => qr.fetch(code.id));
    if (deps.cancel && state?.id === code.id && state.status === 'active')
      state = await request(() => qr.close(code.id));
    if (
      state?.id !== code.id ||
      state.status !== 'closed' ||
      state.payments_count_received !== 0 ||
      state.payments_amount_received !== 0 ||
      !(
        state.close_reason === 'on_demand' ||
        (now >= code.expires && (state.close_reason === 'expired' || state.close_reason === null))
      )
    )
      return { status: 'checking' };
    const closed = await journal.updateOne(selector, { $set: { state: 'cancelled' } });
    return { status: closed.modifiedCount ? 'cancelled' : 'checking' };
  }
  const paid = payments[0];
  if (
    payments.length !== 1 ||
    paid.method !== 'upi' ||
    paid.currency !== 'INR' ||
    paid.amount !== amount ||
    paid.amount_refunded !== 0 ||
    !/^pay_[a-zA-Z0-9]+$/.test(paid.id)
  )
    fail('Payment needs review at the till. Do not collect again.', 409);
  if (paid.status !== 'captured' || paid.captured !== true) return { status: 'checking' };
  const payment = { ...p, status: 'verified', reference: paid.id };
  const updated = await journal.updateOne(selector, {
    $set: { state: 'pending', 'sale.payment': payment, 'ack.payment': payment },
  });
  if (!updated.modifiedCount) return { status: 'checking' };
  intent.sale.payment = payment;
  intent.ack.payment = payment;
  intent.state = 'pending';
  return null;
}
module.exports = { gateway, collect };
