'use strict';

// Called only by the first successful commit, never by saved-answer replay.
function recipient(branch, sale, customer) {
  if (
    branch?.whatsapp_auto_receipt !== true ||
    branch.module_messaging_enable === false ||
    sale.sale_process !== 'Add' ||
    sale.payment_status !== 'Paid' ||
    !sale.customer_id ||
    String(sale.customer_id) === String(branch.default_customer) ||
    customer?.allow_shared_phone === true
  )
    return null;
  const clean = (value) => String(value || '').replace(/[ ()-]/g, '');
  const phone = clean(sale.customer_phone);
  // Never guess an international destination from an ambiguous local number.
  if (!/^\+[1-9]\d{7,14}$/.test(phone)) return null;
  if (customer && clean(customer.phone) !== phone) return null;
  if (!customer && !sale.customer_creation_pending) return null;
  return phone.slice(1);
}

async function deliver(branchId, saleId, number, phone) {
  const MessagingService = require('./messaging.service');
  const service = new MessagingService();
  const settings = await service.getSettings(branchId);
  if (!settings.whatsapp_enabled) return;
  let captionTemplate;
  if (settings.whatsapp_receipt_template_id) {
    const Template = require('../models/whatsapp-template.model');
    const template = await Template.findOne({
      _id: settings.whatsapp_receipt_template_id,
      branch_id: branchId,
      license: require('../models/base.model').license,
      template_type: 'sales_receipt',
      is_active: { $ne: false },
    });
    captionTemplate = template?.message;
  }
  const document = await require('./receipt-document.service').prepare(saleId, branchId, {
    publish: settings.whatsapp_mode === 'cloud' || settings.whatsapp_transport === 'connector',
    recipient: phone,
    ...(captionTemplate ? { captionTemplate } : {}),
  });
  const text =
    (document.invoiceCaption ||
      'Thank you for your purchase! Here is your invoice ' + number + '.') +
    (document.url ? '\n\n' + document.url : '');
  const result = await service.sendWhatsapp(branchId, phone, text, {
    purpose: 'Sales receipt',
    document,
  });
  if (!result.ok) console.warn('[sales] Automatic WhatsApp receipt failed. Check Message history.');
}

module.exports = { recipient, deliver };
