'use strict';

// Receipt files are generated from the current tenant's sale. Never accept a
// caller-supplied file URL or filesystem path for a customer document.
async function prepare(saleId, branchId, { publish = true, recipient, revision } = {}) {
  const sales = require('./sale.service');
  const sale = await sales.getSaleForPdf(saleId);
  const saleBranch = sale && (sale.branch_id || sale.branch || sale.branchId);
  if (!sale || String(saleBranch?._id || saleBranch) !== String(branchId)) {
    throw new Error('Receipt not found in this outlet.');
  }
  if (
    recipient &&
    (sale.payment_status !== 'Paid' ||
      String(sale.customer_phone || '').replace(/[^0-9]/g, '') !== recipient)
  ) {
    throw new Error('The receipt recipient or payment status changed.');
  }
  if (revision && revision !== require('./receipt-message').revision(sale))
    throw new Error('Review this receipt again before sharing.');
  const branch = await sales.getBranchById(branchId);
  if (recipient) {
    // A second customer can opt into sharing an existing number without
    // changing the original record. Verify both sides before rendering.
    const CustomerRepository = require('../repositories/customer.repository');
    const customers = new CustomerRepository();
    const buyer = sale.customer_id && await customers.findById(sale.customer_id);
    const current = require('./automatic-receipt').recipient(branch, sale, buyer);
    if (!buyer || !current || current !== recipient)
      throw new Error('The receipt recipient is no longer available.');
    // Only validated international digits reach this pattern. Match legacy
    // formatting too, without inferring a country code for local numbers.
    const separator = '[ ()-]*';
    const shared = new RegExp('^' + separator + '\\+' + separator + current.split('').join(separator) + separator + '$');
    if (await customers.findByPhone(shared, sale.customer_id))
      throw new Error('The receipt recipient uses a shared phone.');
  }
  const { PassThrough } = require('stream');
  const sink = new PassThrough();
  sink.setHeader = () => {};
  const chunks = [];
  const done = new Promise((resolve, reject) => {
    sink.on('data', (chunk) => chunks.push(chunk));
    sink.on('end', resolve);
    sink.on('error', reject);
  });
  require('../utils/pdfGenerator').generateInvoicePDF({
    data: sale,
    branch,
    res: sink,
    config: {
      title: 'Sales Invoice.',
      idField: 'sales_id',
      itemsField: 'items',
      customerField: 'customer',
      dateField: 'date',
    },
  });
  await done;
  const buffer = Buffer.concat(chunks);
  const filename = `invoice-${String(sale.sales_id || 'receipt').replace(/[^\w.-]/g, '_')}.pdf`;
  const { s3Config, getS3Client, publicUrlFor } = require('../utils/s3');
  let url = null;
  if (publish && s3Config().bucket) {
    // Generate a fresh snapshot: a previous invoice_key can predate a payment
    // correction. Do not overwrite a link already sent to another recipient.
    const key = `${process.env.SHARE_LINK_PREFIX || ''}i/${require('crypto').randomBytes(16).toString('base64url')}`;
    const { PutObjectCommand } = require('@aws-sdk/client-s3');
    await getS3Client().send(
      new PutObjectCommand({
        Bucket: s3Config().bucket,
        Key: key,
        Body: buffer,
        ContentType: 'application/pdf',
        ContentDisposition: `inline; filename="${filename}"`,
      })
    );
    url = publicUrlFor(key);
  }
  return { buffer, filename, url };
}

module.exports = { prepare };
