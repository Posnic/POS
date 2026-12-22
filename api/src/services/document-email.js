'use strict';

// Reports and invoice previews use the same branch transport. Never retry an
// ambiguous send or log the attachment, recipient or transport error.
const { allowed } = require('../utils/messaging-access');

function canEmail(user) {
  return user?.access?.branch?.write === true && allowed(user, 'send_email');
}

async function deliver(res, branch, shop, { to, pdf_base64: pdf, filename, title }, afterAcceptance) {
  const uncertain = () => res.status(502).json({
    type: 'error', message: 'Email acceptance could not be confirmed. Check before sending again.',
  });
  to = typeof to === 'string' ? to.trim() : '';
  if (to.length > 254 || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(to)) {
    return res.status(400).json({ type: 'error', message: 'Enter a valid email address' });
  }
  if (typeof pdf !== 'string' || pdf.length > 12 * 1024 * 1024 || !pdf.startsWith('JVBERi0')) {
    return res.status(400).json({ type: 'error', message: 'Report PDF missing or too large' });
  }
  const file = String(filename || '').replace(/[^a-z0-9_-]/gi, '').slice(0, 60) || 'report';
  const name = String(title || 'Report').replace(/[\r\n]/g, ' ').slice(0, 120);
  try {
    const { resolveShopTransport } = require('../utils/email');
    const { transporter, from } = resolveShopTransport(branch, { documentEmail: true });
    if (transporter.options?.jsonTransport) {
      return res.status(503).json({
        type: 'error', code: 'email_unconfigured',
        message: 'Email is not configured on this server - the PDF was generated but not sent',
      });
    }
    const info = await transporter.sendMail({
      from: `${shop} <${from}>`,
      to,
      subject: `${name} - ${shop}`,
      text: `Please find attached: ${name}.`,
      attachments: [{ filename: `${file}.pdf`, contentType: 'application/pdf', content: Buffer.from(pdf, 'base64') }],
    });
    if (info?.rejected?.length || !info?.accepted?.some(address =>
      String(address).toLowerCase() === to.toLowerCase())) {
      return uncertain();
    }
    // Provider acceptance is final even if the document changed while
    // the message was in flight. Never turn that into a resend prompt.
    let recorded;
    if (afterAcceptance) {
      try { recorded = !!(await afterAcceptance()); } catch { recorded = false; }
    }
    return res.json({
      type: 'success',
      data: { to, messageId: info.messageId || '', ...(afterAcceptance ? { recorded } : {}) },
      message: 'Report emailed',
    });
  } catch {
    return uncertain();
  }
}

module.exports = { canEmail, deliver };
