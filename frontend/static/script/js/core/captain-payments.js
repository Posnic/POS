(function () {
  "use strict";
  const ticketPrefix = "\u001fticket:";
  const messages = [
    { label: 'Print reference on receipt', t: 'lang_payment_print_reference' },
    { label: 'Could not remember the receipt preference. Please retry.', t: 'lang_payment_print_reference_storage' },
    { label: 'Cash towards bill', t: 'lang_cash_towards_bill' },
    { label: 'Cash handed over', t: 'lang_cash_handed_over' },
    { label: 'Still to collect', t: 'lang_cash_still_to_collect' },
    { label: 'Left to allocate', t: 'lang_payment_left_to_allocate' },
    { label: "Exact amount", t: "lang_exact_amount" },
    { label: "Split payment", t: "lang_splitpay_title" },
    { label: "Amount", t: "lang_amount" },
    { label: "Table", t: "lang_table" },
    { label: 'Enter two or three amounts that add up to the bill.', t: 'lang_captain_tender_total' },
    { label: "Back", t: "lang_back_title" },
    { label: "Continue", t: "lang_continue" },
    { label: "Total", t: "lang_total" },
    { label: 'Collect payment', t: 'lang_captain_collect_payment' },
    { label: 'Payment details', t: 'lang_captain_payment_details' },
    { label: 'Remaining balance', t: 'lang_captain_remaining_balance' },
    { label: 'All remaining guests', t: 'lang_captain_all_remaining_guests' },
    { label: 'Amount received', t: 'lang_captain_amount_received' },
    { label: 'Change to return', t: 'lang_captain_change_to_return' },
    {
      label: 'Payment reference (optional)', t: 'lang_captain_payment_reference',
    },
    {
      label: 'I verified this payment on the terminal or bank app.', t: 'lang_captain_payment_verified',
    },
    { label: 'Record payment', t: 'lang_captain_record_payment' },
    { label: 'Payment recorded', t: 'lang_captain_payment_recorded' },
    {
      label:
        "Confirm only after receiving the money. This does not charge a card or bank account.",
      t: "lang_captain_confirm_received",
    },
    {
      label:
        "Payment status is not confirmed. Retry this request; do not collect the money again.",
      t: "lang_captain_payment_uncertain",
    },
    {
      label:
        "Connect to the shop server before collecting payment. You can still take orders offline.",
      t: "lang_captain_payment_connect",
    },
    {
      label: 'Another payment changed this bill. Review the remaining balance.', t: 'lang_captain_payment_changed',
    },
    {
      label:
        "This phone could not save the payment request. Do not collect payment yet.",
      t: "lang_captain_payment_storage",
    },
    {
      label: 'Refresh the table payment details.', t: 'lang_captain_payment_refresh',
    },
    {
      label: 'Ask the original cashier to confirm this payment at the original branch. Do not collect the money again.', t: 'lang_captain_payment_origin',
    },
    {
      label: 'Return to the original server to confirm this payment.', t: 'lang_captain_payment_server',
    },
    {
      label: 'Payment collection is not enabled for this phone.', t: 'lang_captain_payment_disabled',
    },
    {
      label: 'Enter an amount at least equal to the bill.', t: 'lang_captain_payment_short',
    },
    { label: 'Paid', t: 'lang_paid' },
    { label: 'Cash', t: 'lang_cash' },
    { label: 'Card', t: 'lang_card' },
    { label: 'UPI', t: 'lang_upi' },
    { label: 'Close', t: 'lang_close' },
    { label: 'Retry', t: 'lang_retry' },
    { label: 'Loading...', t: 'lang_loading' },
    { label: 'Cancel', t: 'lang_cancel' },
    { label: 'Guest', t: 'lang_guest' },
    { label: 'Search', t: 'lang_search' },
    { label: 'No matches.', t: 'lang_no_matches' },
  ];
  const t = (text) =>
    window.I18N
      ? I18N.t(text)
      : window.PosnicPro?.i18n?.t(
          messages.find((m) => m.label === text)?.t || text,
          text,
        ) || text;
  const esc = (s) =>
    String(s ?? "").replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
  function referencePreferenceKey(paymentMethod) {
    return 'posnic.printPaymentReference:' + JSON.stringify([base(), branchId, paymentMethod]);
  }
  function printReference(paymentMethod) {
    try { return localStorage.getItem(referencePreferenceKey(paymentMethod)) === 'true'; }
    catch (_) { return false; }
  }
  function referenceCheckbox(paymentMethod) {
    return '<label class="cp-confirm"><input type="checkbox" data-print-reference="' + esc(paymentMethod) + '" ' + (printReference(paymentMethod) ? 'checked' : '') + '><span>' + esc(t('Print reference on receipt')) + '</span></label>';
  }
  const mobile = () => !!window.POSNIC;
  const base = () =>
    mobile() ? POSNIC.session?.base || POSNIC.server.baseUrl : location.origin;
  const branch = () =>
    mobile()
      ? localStorage.getItem("branch_id")
      : String(PosnicPro.local.get("branch_id_set") || "");
  function request(method, path, body) {
    if (mobile()) return POSNIC.api[method](path, body);
    return new Promise((resolve, reject) =>
      PosnicPro[method](
        {
          url: path.replace(/^\//, ""),
          data: method === "get" ? body : JSON.stringify(body),
          processData: method === "get",
        },
        resolve,
        (e) =>
          reject(
            Object.assign(new Error(e?.responseJSON?.error?.message || e?.responseJSON?.message || "request_failed"), { status: e?.status }),
          ),
      ),
    );
  }
  const root = () =>
    mobile() ? "/captain/v1/payments" : "/sales/tablePayments";
  let splitDraft = null,
    dialog,
    plan,
    pending,
    busy = false,
    reviewing = false,
    receipt = null,
    table = "",
    branchId = "",
    openedBy = "",
    key = "",
    error = "",
    selected = "",
    method = "Cash",
    received = "",
    reference = "",
    verified = false;
  let tenderInputs = {};
  const monetary = () => CaptainMoney.snapshot(plan || {});
  // Keep the operator locale stable for one dialog, even if settings reload mid-entry.
  let locale, decimal, numerals;
  function prepareNumbers() {
    const lang = document.documentElement.lang || navigator.language || 'en';
    try { [locale] = Intl.getCanonicalLocales(lang.replace(/_/g,'-')); }
    catch { locale = 'en'; }
    const numbers = new Intl.NumberFormat(locale,{useGrouping:false});
    decimal = numbers.formatToParts(1.5).find(part=>part.type==='decimal').value;
    numerals = new Map();
    for (let n=0;n<10;n++) {
      numerals.set(numbers.format(n),String(n));
      for (const zero of [0x660,0x6f0,0xff10]) numerals.set(String.fromCharCode(zero+n),String(n));
    }
  }
  const money = n => Number.isSafeInteger(n)
    ? CaptainMoney.format(CaptainMoney.fromMinor(n, monetary()), monetary(), locale) : '—';
  function entryMinor(value) {
    // User-entered money cannot be rounded, grouped, negative or exponential.
    const text = Array.from(String(value).trim(),c=>numerals.get(c) ?? c).join('')
      .replace(decimal,'.').replace('٫','.');
    if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(text) || (text.split('.')[1] || '').length > monetary().currencyDigits) return NaN;
    try { return CaptainMoney.toMinor(text.startsWith('.') ? '0'+text : text, monetary()); }
    catch { return NaN; }
  }
  const cashMinor = () => entryMinor(received);
  const entryText = (minor, fixed=false) => new Intl.NumberFormat(locale,{
    useGrouping:false, minimumFractionDigits:fixed ? monetary().currencyDigits : 0,
    maximumFractionDigits:monetary().currencyDigits
  }).format(CaptainMoney.fromMinor(minor, monetary()));
  const receivedDefault = () => entryText(amount(),true);
  const amount = () =>
    selected === ""
      ? plan?.dueMinor || 0
      : plan?.guests[Number(selected)]?.totalMinor || 0;
  const operator = () => mobile() ? '' : String(PosnicPro.local.get('username') || '');
  function recoveries() {
    const items = [];
    // Only advertise the original operator's own interrupted counter payments.
    // Older and mobile journals remain available through their table.
    try {
      const user = operator(), scope = branch();
      if (!user || !scope) return items;
      const prefix = 'posnic.payment:' + base() + ':' + scope + ':';
      for (let i = 0; i < localStorage.length; i++) {
        const name = localStorage.key(i);
        if (!name?.startsWith(prefix)) continue;
        let saved;
        try { saved = JSON.parse(localStorage.getItem(name)); } catch { continue; }
        const attempt = saved?.pending, body = attempt?.body;
        if (attempt?.operator !== user || attempt.base !== base() || body?.branchId !== scope ||
            !body?.request_id || !saved.plan?.id || saved.plan.id !== body.planId ||
            !Number.isSafeInteger(body.amountMinor) || body.amountMinor <= 0 ||
            !Array.isArray(saved.plan.guests)) continue;
        const table = name.slice(prefix.length);
        items.push({ id: body.request_id, table, label: saved.plan.table || table,
          amount: body.amountMinor, currency: saved.plan });
      }
    } catch {}
    return items;
  }
  function recovery() {
    const items = recoveries();
    if (!items.length) return null;
    const { id, table, label } = items[0];
    return { id, table, label, count: items.length };
  }
  async function resume(id) {
    if (busy || dialog?.open) return false;
    const items = recoveries();
    const current = items.find(item => item.id === id);
    if (!current) return false;
    if (items.length === 1) return open(current.table, branch(), null, id);

    // Choosing a row opens the saved attempt. Only Retry can send it.
    setup();
    prepareNumbers();
    const title = t('Payment details');
    const rows = items.sort((a,b) => String(a.label).localeCompare(String(b.label), locale, { numeric:true }))
      .map(item => {
        const policy = CaptainMoney.snapshot(item.currency);
        const amount = CaptainMoney.format(CaptainMoney.fromMinor(item.amount, policy), policy, locale);
        return '<button type="button" data-recover="' + esc(item.id) + '"><bdi translate="no">' +
          esc(item.label) + '</bdi><bdi translate="no">' + esc(amount) + '</bdi></button>';
      }).join('');
    dialog.setAttribute('aria-label', title);
    dialog.innerHTML = '<header><h2>' + esc(title) + ' · ' + items.length +
      '</h2><button type="button" data-action="close" aria-label="' + esc(t('Close')) + '">×</button></header>' +
      '<div class="cp-body"><input id="cp-filter" type="search" autocomplete="off" aria-label="' +
      esc(t('Search')) + '" placeholder="' + esc(t('Search')) + '">' +
      '<div class="cp-guests cp-recoveries" role="group" aria-label="' + esc(title) + '">' + rows +
      '<p hidden role="status">' + esc(t('No matches.')) + '</p></div></div>';
    dialog.showModal();
    dialog.querySelector('#cp-filter').focus();
    return true;
  }
  // A second window may be reviewing this bill or have confirmed it already.
  // Hold a browser lock only while claiming or finishing the local request.
  let changedJournal = false;
  function ownsAttempt() {
    const saved = JSON.parse(localStorage.getItem(key) || 'null')?.pending;
    return !!saved && !!pending && saved.base === pending.base && saved.operator === pending.operator &&
      JSON.stringify(saved.body) === JSON.stringify(pending.body);
  }
  function claimAttempt(first) {
    // An operator or branch switch can occur while waiting for another window.
    if (recoveryBlock()) return false;
    if (first) {
      const existing = localStorage.getItem(key);
      // A null marker is used only if removal failed after confirmation.
      if (existing === null || existing === 'null')
        localStorage.setItem(key, JSON.stringify({ pending, plan }));
    }
    return ownsAttempt();
  }
  function finishAttempt() {
    if (!ownsAttempt()) return false;
    try { localStorage.removeItem(key); }
    catch { localStorage.setItem(key, 'null'); }
    return true;
  }
  async function withJournal(change) {
    try {
      return navigator.locks?.request
        ? await navigator.locks.request(key, change)
        : change();
    } catch {
      // Storage failure cannot turn a server confirmation into a fresh tender.
      return false;
    }
  }
  function mixedTenders() {
    return plan.methods.filter(m => tenderInputs[m]?.amount !== undefined && tenderInputs[m].amount !== '').map(m => {
      const v = tenderInputs[m], amountMinor = entryMinor(v.amount);
      return { method:m, amountMinor, receivedMinor:m === 'Cash' && v.received ? entryMinor(v.received) : amountMinor, reference:v.reference || '', printReference:printReference(m), verified:m !== 'Cash' && !!v.verified };
    }).filter(v => v.amountMinor !== 0);
  }
  function tenderRows(rows) {
    return (rows || []).map(row => {
      const detail = row.method === 'Cash' && Number.isSafeInteger(row.receivedMinor)
        ? '<div><span>' + esc(t('Cash handed over')) + '</span><strong translate="no">' + esc(money(row.receivedMinor)) + '</strong></div>'
        : '';
      return '<div><span>' + esc(t(row.method === 'Upi' ? 'UPI' : row.method)) +
        '</span><strong translate="no">' + esc(money(row.amountMinor)) + '</strong></div>' + detail;
    }).join('');
  }
  function splitRemaining(exclude) {
    return amount() - plan.methods.reduce((sum, m) => {
      if (m === exclude) return sum;
      return sum + entryMinor(tenderInputs[m]?.amount || '0');
    }, 0);
  }
  function cashSummary() {
    const v = tenderInputs.Cash || {};
    const minor = value => entryMinor(value || '0');
    const due = method === 'Mixed' ? minor(v.amount) : amount();
    const handed = method === 'Mixed' ? minor(v.received || v.amount) : cashMinor();
    const delta = method === 'Mixed' && handed && !(due > 0) ? NaN : handed - due;
    return '<span>' + esc((delta < 0 ? t('Still to collect') : t('Change to return'))) + '</span><strong translate="no">' + esc(Number.isSafeInteger(delta) ? money(Math.abs(delta)) : '—') + '</strong>';
  }
  function cashTools() {
    return '<button type="button" data-action="exact-cash">' + esc(t('Exact amount')) + '</button><div id="cp-cash-summary" class="cp-change cp-cash-summary" aria-live="polite">' + cashSummary() + '</div>';
  }
  function splitFields() {
    return '<div class="cp-split"><div class="cp-change"><span>' + esc(t('Left to allocate')) + '</span><strong id="cp-split-remaining" aria-live="polite">' + esc(money(splitRemaining())) + '</strong></div>' + plan.methods.map(m => {
      const v = tenderInputs[m] || {};
      return '<fieldset><legend>' + esc(t(m === 'Upi' ? 'UPI' : m)) + '</legend><label>' + esc((m === 'Cash' ? t('Cash towards bill') : t('Amount'))) + '<input data-tender="' + esc(m) + '" data-field="amount" inputmode="decimal" type="text" dir="ltr" maxlength="32" value="' + esc(v.amount || '') + '"></label>' +
        (m === 'Cash' ? '<label>' + esc(t('Cash handed over')) + '<input data-tender="Cash" data-field="received" inputmode="decimal" type="text" dir="ltr" maxlength="32" value="' + esc(v.received || '') + '"></label>' + cashTools() : '<label>' + esc(t('Payment reference (optional)')) + '<input data-tender="' + esc(m) + '" data-field="reference" maxlength="100" value="' + esc(v.reference || '') + '"></label>' + referenceCheckbox(m) + '<label class="cp-confirm"><input type="checkbox" data-tender="' + esc(m) + '" data-field="verified" ' + (v.verified ? 'checked' : '') + '><span>' + esc(t('I verified this payment on the terminal or bank app.')) + '</span></label>') + '</fieldset>';
    }).join('') + '</div>';
  }
  function guestRows() {
    const choose = plan.guests.filter(g => !g.paid).length > 1 && !pending;
    const label = esc(t("Guest"));
    const search = choose && plan.guests.length > 10
      ? '<input type="search" id="cp-filter" autocomplete="off" aria-label="' + esc(t("Search")) + ' · ' + label + '" placeholder="' + esc(t("Search")) + '">'
      : '';
    const option = (index, name, value) =>
      '<button type="button" data-guest="' + index + '" aria-pressed="' + (selected === index) + '"><bdi>' +
      name + '</bdi><bdi translate="no">' + value + '</bdi></button>';
    const all = choose ? option("", esc(t("All remaining guests")), esc(money(plan.dueMinor))) : '';
    const rows = plan.guests.map((guest, index) => {
      const name = '<span translate="no">' + esc(guest.name) + '</span>';
      const value = guest.paid ? esc(t("Paid")) : esc(money(guest.totalMinor));
      return choose && !guest.paid ? option(String(index), name, value)
        : '<div><bdi>' + name + '</bdi><bdi>' + value + '</bdi></div>';
    });
    return search + '<div class="cp-guests" role="group" aria-label="' + label + '">' +
      all + rows.join("") + '<p hidden role="status">' + esc(t("No matches.")) + '</p></div>';
  }
  const collectorNotice = 'Ask the original cashier to confirm this payment at the original branch. Do not collect the money again.';
  // Storage events are delivered to other windows on the same origin. A
  // competing claim or acknowledgement invalidates the displayed amount,
  // even when the other window has already removed its recovery request.
  function paymentStorageChanged(event) {
    if (!dialog?.open || receipt || changedJournal || (busy && pending) ||
        dialog.querySelector('.cp-recoveries') || (event.key !== null && event.key !== key)) return;
    try {
      if (event.storageArea !== localStorage || (pending && ownsAttempt())) return;
    } catch {
      // An unreadable journal cannot establish that this review is still safe.
    }
    changedJournal = true;
    reviewing = false;
    render();
  }
  function recoveryBlock() {
    if (changedJournal) return 'Refresh the table payment details.';
    if (!pending) {
      if (openedBy !== operator() || branchId !== branch())
        return 'Refresh the table payment details.';
      return '';
    }
    if (pending.base !== base()) return 'Return to the original server to confirm this payment.';
    // Older journals and phone payments do not have a counter username.
    if (error === collectorNotice || pending.body?.branchId !== branch() ||
        (pending.operator && pending.operator !== operator())) return collectorNotice;
    return '';
  }
  function pendingDetails(singleTable) {
    // The saved plan predates the attempt. Its balance may already be settled.
    const attempt = pending.body;
    const remaining = plan.guests.filter(g => !g.paid);
    const guest = Number.isInteger(attempt.guest) ? plan.guests[attempt.guest]?.name :
      remaining.length === 1 ? remaining[0].name : t('All remaining guests');
    const row = (label, value) => '<div><span>' + esc(t(label)) +
      '</span><strong><bdi translate="no">' + esc(value) + '</bdi></strong></div>';
    const methodLabel = attempt.method === 'Mixed' ? 'Split payment' :
      attempt.method === 'Upi' ? 'UPI' : attempt.method;
    return '<section class="cp-review cp-pending"><h3 role="status">' +
      esc(t(busy ? 'Loading...' : error)) + '</h3>' +
      (singleTable || !guest ? '' : row('Guest', guest)) +
      row(methodLabel, money(attempt.amountMinor)) +
      (attempt.method === 'Mixed' ? tenderRows(attempt.tenders) :
        attempt.method === 'Cash' ? row('Cash handed over', money(attempt.receivedMinor)) : '') +
      '</section>';
  }
  function render(pickGuest = false) {
    if (!dialog) return;
    const blocked = recoveryBlock();
    if (blocked) {
      const title = t("Payment details");
      dialog.setAttribute("aria-label", title);
      const label = changedJournal && openedBy === operator() && branchId === branch() &&
        (!pending?.operator || pending.operator === openedBy) && plan?.table;
      const reference = label ? ' <small><bdi translate="no">' + esc(label) + '</bdi></small>' : '';
      dialog.innerHTML = `<header><h2>${esc(title)}${reference}</h2></header>
        <div class="cp-body"><section class="cp-review cp-pending">
          <h3 role="status">${esc(t(blocked))}</h3>
        </section></div>
        <footer><button type="button" data-action="close">${esc(t("Close"))}</button></footer>`;
      if (dialog.open) focusPayment();
      return;
    }
    let body = "";
    const singleTable = plan?.guests?.length === 1 && (plan.guests[0].name === 'Table ' + table ||
      (table.startsWith(ticketPrefix) && plan.guests[0].name === plan.table)) &&
      !plan.guests[0].paid && plan.guests[0].totalMinor === plan.dueMinor;
    if (pending && plan) body = pendingDetails(singleTable);
    else if (plan) {
      body = `<div class="cp-balance"><span>${esc(t("Remaining balance"))}</span><strong translate="no">${esc(money(plan.dueMinor))}</strong></div>`;
      if (!singleTable) body += guestRows();
      if (plan.dueMinor > 0 && !pending)
        body += `
        ${method === 'Cash' && plan.methods.length === 1 ? '' : `<div class="cp-methods" role="group" aria-label="${esc(t("Collect payment"))}">${[...plan.methods, ...(plan.methods.length > 1 ? ["Mixed"] : [])].map((m) => `<button type="button" data-method="${esc(m)}" aria-pressed="${method === m}">${esc(t(m === "Mixed" ? "Split payment" : m === "Upi" ? "UPI" : m))}</button>`).join("")}</div>`}
        ${method === "Mixed" ? splitFields() : method === "Cash" ? `<div class="cp-cash-entry"><label>${esc(t("Cash handed over"))}<input id="cp-received" inputmode="decimal" type="text" dir="ltr" maxlength="32" value="${esc(received)}"></label>${cashTools()}</div>` : `<label>${esc(t("Payment reference (optional)"))}<input id="cp-reference" maxlength="100" value="${esc(reference)}"></label>${referenceCheckbox(method)}<label class="cp-confirm"><input type="checkbox" id="cp-verified" ${verified ? "checked" : ""}><span>${esc(t("I verified this payment on the terminal or bank app."))}</span></label>`}
        <p class="cp-help">${esc(t("Confirm only after receiving the money. This does not charge a card or bank account."))}</p>`;
      if (plan.dueMinor === 0)
        body += `<p role="status">${esc(t("Payment recorded"))}</p>`;
    } else if (!error)
      body = `<p>${esc(t(busy ? "Loading..." : "Connect to the shop server before collecting payment. You can still take orders offline."))}</p>`;
    if (reviewing && plan && !pending) {
      const unpaid = plan.guests.filter(g => !g.paid);
      const guest = selected === "" ? (unpaid.length === 1 ? unpaid[0].name : t("All remaining guests")) : plan.guests[Number(selected)].name;
      body = `<section class="cp-review"><h3>${esc(t("Payment details"))}</h3>${singleTable ? '' : `<div><span>${esc(t('Guest'))}</span><strong>${esc(guest)}</strong></div>`}<div><span>${esc(t("Total"))}</span><strong>${esc(money(amount()))}</strong></div><div><span>${esc(t("Collect payment"))}</span><strong>${esc(t(method === "Mixed" ? "Split payment" : method === "Upi" ? "UPI" : method))}</strong></div>${method === "Mixed" ? tenderRows(mixedTenders()) + `<div><span>${esc(t("Change to return"))}</span><strong>${esc(money(mixedTenders().reduce((n,v)=>n+v.receivedMinor-v.amountMinor,0)))}</strong></div>` : method === "Cash" ? `<div><span>${esc(t("Amount received"))}</span><strong>${esc(money(cashMinor()))}</strong></div><div><span>${esc(t("Change to return"))}</span><strong>${esc(money(cashMinor()-amount()))}</strong></div>` : `<div><span>${esc(t("Payment reference (optional)"))}</span><strong>${esc(reference || '—')}</strong></div>`}<p class="cp-help">${esc(t("Confirm only after receiving the money. This does not charge a card or bank account."))}</p></section>`;
    }
    if (receipt) {
      const at = new Date(receipt.at);
      body = `<section class="cp-review cp-receipt"><h3 role="status">${esc(t("Payment recorded"))}${receipt.guestName ? ' · <bdi translate="no">' + esc(receipt.guestName) + '</bdi>' : ''}</h3><div><span>${esc(t("Total"))}</span><strong translate="no">${esc(money(receipt.amountMinor))}</strong></div><div><span>${esc(t("Collect payment"))}</span><strong>${esc(t(receipt.method === "Mixed" ? "Split payment" : receipt.method === "Upi" ? "UPI" : receipt.method))}</strong></div>${receipt.method === "Mixed" ? tenderRows(receipt.tenders) + `<div><span>${esc(t("Change to return"))}</span><strong>${esc(money(receipt.changeMinor))}</strong></div>` : receipt.method === "Cash" ? `<div><span>${esc(t("Amount received"))}</span><strong translate="no">${esc(money(receipt.receivedMinor))}</strong></div><div><span>${esc(t("Change to return"))}</span><strong translate="no">${esc(money(receipt.changeMinor))}</strong></div>` : ''}${receipt.reference ? `<div><span>${esc(t("Payment reference (optional)"))}</span><strong translate="no">${esc(receipt.reference)}</strong></div>` : ''}<div class="cp-balance"><span>${esc(t("Remaining balance"))}</span><strong translate="no">${esc(money(plan.dueMinor))}</strong></div>${Number.isFinite(at.getTime()) ? `<p translate="no">${esc(at.toLocaleString())}</p>` : ''}${receipt.staff ? `<p translate="no">${esc(receipt.staff)}</p>` : ''}</section>`;
    }
    const title = t(pending ? "Payment details" : "Collect payment");
    dialog.setAttribute("aria-label", title);
    dialog.innerHTML = `<header><h2>${esc(title)} <small translate="no">${singleTable ? esc(t("Table")) + " " : ""}<bdi>${esc(plan?.table || (table.startsWith(ticketPrefix) ? '' : table))}</bdi></small></h2><button type="button" data-action="close" aria-label="${esc(t("Close"))}">×</button></header><div class="cp-body">${body}${error && !pending ? `<p class="cp-error" role="status">${esc(t(error))}</p>` : ""}</div><footer><button type="button" data-action="${reviewing ? "back" : "close"}">${esc(t(reviewing ? "Back" : receipt || pending || plan?.dueMinor === 0 ? "Close" : "Cancel"))}</button>${receipt ? (plan?.dueMinor > 0 ? `<button type="button" class="cp-primary" data-action="continue">${esc(t("Continue"))}</button>` : "") : plan?.dueMinor === 0 ? "" : `<button type="button" class="cp-primary" data-action="record" ${busy ? "disabled" : ""}>${esc(t(busy ? "Loading..." : pending || !plan ? "Retry" : reviewing ? "Record payment" : "Continue"))}${plan && !pending ? ` · <span translate="no">${esc(money(amount()))}</span>` : ""}</button>`}</footer>`;

    if (busy || pending)
      dialog
        .querySelectorAll('input,select,[data-guest],[data-method],[data-action="exact-cash"]')
        .forEach((el) => (el.disabled = true));
    if (!dialog.open || busy) return;
    focusPayment(pickGuest);
  }
  function focusPayment(pickGuest = false) {
    // Review must never focus Record payment. A held Enter must not commit money.
    const target = dialog.querySelector('.cp-review h3') ||
      (pickGuest && dialog.querySelector('#cp-filter, [data-guest][aria-pressed=true]')) ||
      dialog.querySelector('#cp-received, #cp-reference, [data-tender][data-field=amount]') || dialog.querySelector('[data-method][aria-pressed=true]') ||
      dialog.querySelector('footer [data-action=close]');
    if (target?.tagName === 'H3') target.tabIndex = -1;
    if (target) {
      target.focus({preventScroll:true});
      if (target.id === 'cp-received' || target.dataset.field === 'amount') target.select();
    }
  }
  async function load() {
    if (busy) return;
    busy = true;
    error = "";
    render();
    try {
      plan = await request("post", root() + "/table", {
        ...(table.startsWith(ticketPrefix) ? {ticketId:table.slice(ticketPrefix.length)} :
          table.startsWith("takeaway:") ? {saleId:table.slice(9)} : {table_number:table}),
        branchId,
        ...(splitDraft || {}),
      });
      if (!plan?.id || !plan.enabled)
        throw Object.assign(new Error("Disabled"), { status: 403 });
      method = plan.methods.includes(method) ? method : plan.methods[0];
      selected = "";
      tenderInputs = {};
      received = receivedDefault();
      verified = false;
    } catch (e) {
      plan = null;
      error =
        e.status === 403
          ? "Payment collection is not enabled for this phone."
          : e.status
            ? (e.message && e.message !== "request_failed" ? e.message : "Please retry.")
            : "Connect to the shop server before collecting payment. You can still take orders offline.";
    } finally {
      busy = false;
      render(true);
      if (!dialog.open && plan && !plan.paidMinor) close();
    }
  }
  function splitError(name, field, message = 'Enter two or three amounts that add up to the bill.') {
    const input = [...dialog.querySelectorAll('[data-tender]')].find(el =>
      el.dataset.tender === name && el.dataset.field === field);
    if (!input) { error = message; render(); return; }
    clearSplitError();
    const hint = field === 'verified' ? dialog.querySelector('.cp-help') : document.createElement('p');
    hint.id = 'cp-correction';
    hint.classList.add('cp-error');
    hint.setAttribute('role','alert');
    hint.textContent = t(message);
    if (field !== 'verified') input.closest('label').after(hint);
    input.setAttribute('aria-invalid','true');
    input.setAttribute('aria-describedby',hint.id);
    input.focus();
    if (field !== 'verified') input.select();
    hint.scrollIntoView?.({block:'nearest'});
  }
  function clearSplitError() {
    const hint = dialog.querySelector('#cp-correction');
    if (hint?.classList.contains('cp-help')) {
      hint.removeAttribute('id');
      hint.removeAttribute('role');
      hint.classList.remove('cp-error');
    } else hint?.remove();
    const input = dialog.querySelector('[aria-describedby="cp-correction"]');
    input?.removeAttribute('aria-describedby');
    input?.removeAttribute('aria-invalid');
  }
  // Only summarize a reconciled, fully settled plan. Never infer previous
  // payments from the editable tender or the local retry payload.
  function settledShares(result) {
    const { payments, guests, totalMinor, paidMinor, dueMinor, confirmed } = result;
    if (dueMinor !== 0 || !Number.isSafeInteger(totalMinor) || totalMinor !== paidMinor ||
        !Array.isArray(guests) || guests.length < 2 ||
        !Array.isArray(payments) || payments.length < 2 ||
        !payments.every(p => p?.id && Number.isSafeInteger(p.amountMinor) && p.amountMinor > 0) ||
        new Set(payments.map(p => p.id)).size !== payments.length ||
        payments.reduce((sum, p) => sum + p.amountMinor, 0) !== totalMinor) return {};
    const current = payments.find(p => p.id === confirmed);
    if (!current) return {};
    return { billText: money(totalMinor), priorText: money(totalMinor - current.amountMinor) };
  }

  async function record() {
    if (busy) return;
    // A switch during review must not create a journal under the new cashier.
    if (recoveryBlock()) {
      render();
      return;
    }
    if (!plan && !pending) {
      await load();
      return;
    }
    const first = !pending;
    if (first) {
      let tenders;
      if (method === 'Mixed') {
        try { tenders = mixedTenders(); } catch { tenders = []; }
        const cashEntry = tenderInputs.Cash;
        const cashTender = tenders.find(v => v.method === 'Cash');
        if (!cashTender && cashEntry?.received && entryMinor(cashEntry.received) !== 0)
          return splitError('Cash', 'amount');
        const invalid = tenders.find(v => !Number.isSafeInteger(v.amountMinor) || v.amountMinor <= 0);
        if (invalid) return splitError(invalid.method, 'amount');
        if (cashTender && (!Number.isSafeInteger(cashTender.receivedMinor) || cashTender.receivedMinor < cashTender.amountMinor))
          return splitError('Cash', 'received', 'Cash handed over');
        if (tenders.length < 2 || tenders.length > 3 || tenders.reduce((n,v)=>n+v.amountMinor,0) !== amount())
          return splitError(tenders.at(-1)?.method || plan.methods[0], 'amount');
        const unverified = tenders.find(v => v.method !== 'Cash' && !v.verified);
        if (unverified) return splitError(unverified.method, 'verified', 'Confirm only after receiving the money. This does not charge a card or bank account.');
      }
      const paid = amount(),
        cash = cashMinor();
      if (method === "Cash" && (!Number.isFinite(cash) || cash < paid)) {
        error = "Enter an amount at least equal to the bill.";
        render();
        return;
      }
      if (method !== "Cash" && method !== "Mixed" && !verified) {
        error = "I verified this payment on the terminal or bank app.";
        render();
        return;
      }
      if (!reviewing) { reviewing = true; error = ""; render(); return; }
      reviewing = false;
      pending = {
        base: base(),
        operator: operator(),
        body: {
          branchId,
          planId: plan.id,
          version: plan.version,
          guest: selected === "" ? null : Number(selected),
          amountMinor: paid,
          method,
          receivedMinor: tenders ? tenders.reduce((n,v)=>n+v.receivedMinor,0) : method === "Cash" ? cash : paid,
          ...(tenders ? { tenders } : {}),
          reference,
          printReference: method !== "Cash" && method !== "Mixed" && printReference(method),
          request_id: crypto.randomUUID(),
          ...(!mobile() && !window.electronAPI && !/Electron/i.test(navigator.userAgent)
            ? { receiptDelivery: "browser" } : {}),
        },
      };
    }
    busy = true;
    error = "";
    render();
    try {
      if (!await withJournal(() => claimAttempt(first))) {
        changedJournal = true;
        pending = null;
        return;
      }
      if (recoveryBlock()) return;
      const result = await request("post", root() + "/record", pending.body);
      if (result.confirmed !== pending.body.request_id)
        throw new Error("Unconfirmed");
      receipt = result.payments?.find(payment => payment.id === result.confirmed) || {
        ...pending.body, changeMinor: pending.body.receivedMinor - pending.body.amountMinor,
      };
      if (result.dueMinor > 0 && Number.isInteger(pending.body.guest)) {
        receipt = { ...receipt, guestName: result.guests?.[pending.body.guest]?.name };
      }
      const deliverReceipt = await withJournal(finishAttempt);
      plan = result;
      pending = null;
      selected = "";
      tenderInputs = {};
      received = receivedDefault();
      verified = false;
      reference = "";
      error = "";
      const showReceipt = window.dispatchEvent(
        new CustomEvent("captain:payment-recorded", {
          cancelable: true,
          detail: {
            table, displayTable: plan.table, remaining: plan.dueMinor, method: receipt.method,
            ...settledShares(plan),
            amountText: money(receipt.amountMinor),
            changeText: receipt.changeMinor > 0 ? money(receipt.changeMinor) : "",
            message: t("Payment recorded") +
              (receipt.changeMinor > 0 ? " · " + t("Change to return") + ": " + money(receipt.changeMinor) : "") +
              (plan.dueMinor > 0 ? " · " + t("Remaining balance") + ": " + money(plan.dueMinor) : ""),
          },
        }),
      );
      if (!showReceipt) dialog.close();
      // Payment is already confirmed. A print failure must never retry the collection.
      if (!mobile() && result.browserReceipt && deliverReceipt) {
        Promise.resolve().then(() => {
          if (!PosnicPro.receiptDesigner?.printSale) throw new Error(t("Print failed"));
          return PosnicPro.receiptDesigner.printSale(result.browserReceipt, undefined, false,
            { preserveWorkspace: true, propagateFailure: true });
        }).catch(printError => PosnicPro.alert("error", printError.message || t("Print failed")));
      }
    } catch (e) {
      if (e.status === 423) {
        // The authenticated cashier differs from the saved collector.
        // Leave the original journal intact for that cashier.
        error = collectorNotice;
      } else if ([400, 403, 409, 422].includes(e.status)) {
        changedJournal = !await withJournal(finishAttempt);
        pending = null;
        if (changedJournal) return;
        if (!mobile()) window.dispatchEvent(new Event('captain:payment-unconfirmed'));
        busy = false;
        await load();
        error =
          e.status === 403
            ? "Payment collection is not enabled for this phone."
            : "Another payment changed this bill. Review the remaining balance.";
      } else {
        error =
          "Payment status is not confirmed. Retry this request; do not collect the money again.";
        // The original attempt was saved before sending. Never replace a newer one.
      }
    } finally {
      busy = false;
      render();
    }
  }
  async function close() {
    if (dialog.querySelector('.cp-recoveries')) {
      dialog.close();
      return;
    }
    reviewing = false;
    dialog.close();
    if (changedJournal) {
      if (!mobile() && openedBy === operator() && branchId === branch())
        window.dispatchEvent(new CustomEvent('captain:payment-review-changed', { detail:{ branchId, table } }));
      return;
    }
    if (!pending && recoveryBlock()) return;
    if (pending && !mobile()) window.dispatchEvent(new Event('captain:payment-unconfirmed'));
    if (!pending && !busy && plan?.paidMinor > 0 && plan.dueMinor > 0) {
      window.dispatchEvent(new CustomEvent('captain:payment-paused', { detail:{ branchId, table } }));
    }
    if (plan && !pending && !busy && plan.paidMinor === 0)
      request("post", root() + "/release", { planId: plan.id, branchId }).catch(
        () => {},
      );
  }
  function setup() {
    if (dialog) return;
    const style = document.createElement("style");
    style.textContent = `#captain-payments{width:min(100vw,480px);max-width:100vw;max-height:100dvh;height:fit-content;max-height:calc(100dvh - 24px);border:0;border-radius:18px;padding:0;color:var(--theme-text-primary,#172033);background:var(--theme-card-bg,#fff);font:inherit;box-shadow:0 16px 60px #0004}#captain-payments::backdrop{background:#15223b88}#captain-payments[open]{display:flex;flex-direction:column}#captain-payments *{box-sizing:border-box}#captain-payments header,#captain-payments footer{display:flex;align-items:center;gap:12px;padding:16px;border-bottom:1px solid var(--theme-border-color,#e4e8ee)}#captain-payments h2{font-size:20px;margin:0;flex:1}#captain-payments h2 small{font-size:14px;display:block;color:var(--theme-text-secondary,#526077);margin-top:4px}#captain-payments button{min-height:46px;padding:10px 16px;border:1px solid var(--theme-border-color,#dbe1eb);border-radius:10px;background:var(--theme-card-bg,white);color:inherit;font:inherit;font-weight:600;cursor:pointer}#captain-payments button:disabled{opacity:.55;cursor:wait}#captain-payments .cp-body{padding:20px;overflow:auto;flex:1}#captain-payments footer{border-top:1px solid var(--theme-border-color,#e4e8ee);border-bottom:0;padding-bottom:max(16px,env(safe-area-inset-bottom))}#captain-payments .cp-primary{flex:1;background:var(--theme-btn-primary-bg,#5146e5);color:var(--theme-btn-primary-text,white);border-color:var(--theme-btn-primary-bg,#5146e5)}#captain-payments .cp-balance{display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:20px}#captain-payments .cp-balance strong{font-size:26px}#captain-payments .cp-guests{margin-bottom:22px;border:1px solid var(--theme-border-color,#e4e8ee);border-radius:12px;padding:4px 14px}#captain-payments .cp-guests>div{display:flex;justify-content:space-between;padding:12px 0;gap:12px}#captain-payments label{display:block;margin:16px 0;font-weight:600}#captain-payments input:not([type=checkbox]),#captain-payments select{display:block;width:100%;min-height:48px;padding:10px;margin-top:8px;border:1px solid var(--theme-border-color,#cbd3df);border-radius:10px;font:inherit;background:var(--theme-card-bg,white);color:inherit}#captain-payments .cp-methods{display:flex;gap:8px;flex-wrap:wrap}#captain-payments .cp-methods button{flex:1}#captain-payments [aria-pressed=true]{border-color:var(--theme-primary-color,#5146e5);background:var(--theme-body-bg,#efedff);color:var(--theme-text-primary,#3529aa);box-shadow:inset 0 -3px var(--theme-primary-color,#5146e5)}#captain-payments .cp-change{display:flex;justify-content:space-between;gap:10px}#captain-payments .cp-cash-summary{margin-top:12px;padding:14px;border-radius:10px;background:var(--theme-body-bg,#eef7f4);color:var(--theme-text-primary,#20594b);align-items:center}#captain-payments .cp-cash-summary strong{font-size:23px}#captain-payments [data-action=exact-cash]{min-height:44px;padding:6px 10px;font-size:13px}#captain-payments .cp-confirm{display:flex;align-items:flex-start;gap:10px;line-height:1.5}#captain-payments .cp-confirm input{width:22px;height:22px;flex:none}#captain-payments .cp-help{color:var(--theme-text-secondary,#526077);font-size:13px;line-height:1.5;margin-top:22px}#captain-payments .cp-error{padding:12px;background:var(--theme-card-bg,#fff5e6);color:var(--theme-text-primary,#754700);border-radius:10px;line-height:1.5}@media(max-width:480px){#captain-payments{width:100%;height:100dvh;max-height:100dvh;border-radius:0;margin:0}}`;
    style.textContent += `#captain-payments .cp-review>div{display:flex;justify-content:space-between;gap:16px;padding:16px 0;border-bottom:1px solid var(--theme-border-color,#e4e8ee);overflow-wrap:anywhere}#captain-payments .cp-review strong{text-align:end}`;
    style.textContent += `#captain-payments .cp-split fieldset{border:1px solid var(--theme-border-color,#e4e8ee);border-radius:12px;padding:10px 14px;margin-top:16px}#captain-payments .cp-split legend{font-size:15px;font-weight:600;width:auto;padding:0 5px}#captain-payments .cp-split label{font-size:13px;margin:10px 0}`;
    style.textContent += `
      #captain-payments :focus-visible{outline:2px solid var(--theme-text-primary,#172033)!important;outline-offset:2px}
      #captain-payments .cp-guests{max-height:clamp(106px,28vh,230px);overflow:auto;padding:5px;scroll-padding:5px;margin-bottom:14px}
      #captain-payments .cp-guests button:not([hidden]),#captain-payments .cp-guests>div:not([hidden]){display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;padding:10px 12px;text-align:start;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
      #captain-payments #cp-filter::placeholder{color:var(--theme-text-secondary,currentColor)!important;opacity:1!important}
      #captain-payments #cp-filter{margin-bottom:10px}
      #captain-payments .cp-recoveries{max-height:min(60dvh,414px);margin:0}
      #captain-payments .cp-recoveries button{min-height:46px;overflow-wrap:anywhere}
      #captain-payments .cp-recoveries bdi:last-child{flex-shrink:0;font-variant-numeric:tabular-nums}
      #captain-payments .cp-guests [hidden]{display:none}
      #captain-payments .cp-guests button+button{margin-top:4px}
      #captain-payments .cp-guests button[aria-pressed=false]{border-color:transparent}
      #captain-payments .cp-guests button:hover{border-color:currentColor;cursor:pointer}
      #captain-payments .cp-guests button[aria-pressed=true] bdi:first-child:before{content:'✓ ';font-weight:700}
      #captain-payments #cp-filter{margin-bottom:8px}
      #captain-payments .cp-cash-entry{display:flex;flex-wrap:wrap;gap:12px;align-items:end;margin-top:16px}
      #captain-payments .cp-cash-entry label{flex:1 1 180px;min-width:0;margin:0}
      #captain-payments .cp-cash-entry [data-action=exact-cash]{min-height:52px;max-width:100%}
      #captain-payments .cp-cash-entry .cp-change{flex:1 0 100%;margin:0}
      #captain-payments .cp-methods button{padding:9px;flex:1 1 100px}
      #captain-payments :is(.cp-balance strong,.cp-change strong){overflow-wrap:anywhere}
      #captain-payments .cp-body{flex:0 1 auto}
      #captain-payments .cp-help{margin-bottom:0}
      #captain-payments .cp-review h3:focus-visible{outline-offset:4px}
      #captain-payments input[inputmode=decimal]{font-size:20px;font-variant-numeric:tabular-nums}
      #captain-payments .cp-body{min-height:0}
      #captain-payments .cp-error{border-inline-start:4px solid var(--theme-danger-color,#bd3425)}
      #captain-payments :is(button,h2,legend,.cp-balance span){overflow-wrap:anywhere;min-width:0}
      #captain-payments .cp-split{display:grid;gap:12px;grid-template-columns:minmax(0,1fr);margin-top:12px}
      #captain-payments .cp-split>.cp-change{grid-column:1/-1;position:sticky;top:0;z-index:1;background:var(--theme-card-bg,white);padding:8px 0;align-items:center}
      #captain-payments .cp-split fieldset{min-inline-size:0;margin:0;padding:6px 12px 10px;overflow-wrap:anywhere}
      #captain-payments .cp-split label{margin:6px 0;font-size:14px}
      #captain-payments .cp-split .cp-cash-summary{padding:10px;margin:8px 0 0;align-items:center}
      #captain-payments .cp-split .cp-confirm{align-items:center;min-height:40px}
      #captain-payments .cp-confirm input::before,#captain-payments .cp-confirm input::after{content:none!important}
      #captain-payments .cp-confirm input{appearance:auto;accent-color:var(--theme-primary-color,currentColor);width:22px;height:22px}
      #captain-payments .cp-split [aria-invalid=true]{border-color:var(--theme-danger-color,currentColor)}
      #captain-payments .cp-split input{scroll-margin-block:54px}
      @media(min-width:720px){
        #captain-payments:has(.cp-split){width:min(94vw,800px)}
        #captain-payments:has(.cp-split fieldset:nth-of-type(3)){width:min(96vw,1050px)}
        #captain-payments .cp-split{grid-template-columns:repeat(auto-fit,minmax(min(260px,100%),1fr))}
        #captain-payments:has(.cp-split) .cp-body{padding:12px 20px}
        #captain-payments:has(.cp-split) .cp-balance{margin-bottom:8px}
        #captain-payments:has(.cp-split) .cp-help{margin:10px 0 0}
        #captain-payments .cp-split{row-gap:6px;margin-top:6px}
        #captain-payments .cp-split>.cp-change{padding:4px 0}
        #captain-payments:has(.cp-split) .cp-guests:not(:has(button)){display:flex;flex-wrap:wrap;gap:10px}
        #captain-payments:has(.cp-split) .cp-guests>div:not([hidden]){flex:1 1 160px;padding:4px 8px}
      }
      #captain-payments .cp-balance,#captain-payments .cp-change{flex-wrap:wrap}
      #captain-payments .cp-review h3{font-size:18px;margin:0 0 10px}
      #captain-payments .cp-pending h3{line-height:1.45;padding:10px 12px;border-inline-start:4px solid var(--theme-primary-color,currentColor);background:var(--theme-bg-secondary,transparent);overflow-wrap:anywhere}
      #captain-payments .cp-review strong{font-variant-numeric:tabular-nums}
      #captain-payments .cp-cash-summary{border:1px solid var(--theme-border-color,#cbd3df)}
    `;
    document.head.append(style);
    dialog = document.createElement("dialog");
    dialog.id = "captain-payments";
    dialog.addEventListener('close', () => {
      if (!dialog.open) window.removeEventListener('storage', paymentStorageChanged);
    });
    document.body.append(dialog);
    dialog.addEventListener('keydown', e => {
      const filtering = e.target.id === 'cp-filter';
      if ((filtering || e.target.matches('[data-guest],[data-recover]')) && !e.isComposing &&
          !e.ctrlKey && !e.altKey && !e.metaKey) {
        const options = [...dialog.querySelectorAll(':is([data-guest],[data-recover]):not([hidden]):not(:disabled)')];
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          const index = options.indexOf(e.target);
          const next = e.key === 'ArrowDown' ? index + 1 : index < 0 ? options.length - 1 : index - 1;
          options[(next + options.length) % options.length]?.focus();
          return;
        }
        if (filtering && e.key === 'Enter') {
          e.preventDefault();
          if (!e.repeat && options.length === 1) options[0].click();
          else options[0]?.focus();
          return;
        }
        if (e.key === 'Escape' && dialog.querySelector('#cp-filter')?.value) {
          e.preventDefault();
          const filter = dialog.querySelector('#cp-filter');
          filter.value = '';
          filter.dispatchEvent(new Event('input', { bubbles:true }));
          filter.focus();
          return;
        }
      }
      if (e.key !== 'Enter' || e.isComposing || e.ctrlKey || e.altKey || e.metaKey) return;
      if (busy || pending || reviewing || receipt) return;
      if (e.target.id !== 'cp-received' && !(method === 'Mixed' && e.target.dataset.tender)) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) record();
    });
    dialog.addEventListener("cancel", (e) => {
      e.preventDefault();
      if (reviewing && !busy) { reviewing = false; render(); } else close();
    });
    dialog.addEventListener("click", (e) => {
      const choice = e.target.closest('[data-recover]');
      if (choice && !choice.hidden) {
        const item = recoveries().find(row => row.id === choice.dataset.recover);
        dialog.close();
        if (item) open(item.table, branch(), null, item.id);
        else window.dispatchEvent(new Event('captain:payment-unconfirmed'));
        return;
      }
      const action = e.target.closest("[data-action]")?.dataset.action;
      if (action === "exact-cash" && !busy && !pending) {
        const input = dialog.querySelector(method === 'Mixed' ? '[data-tender="Cash"][data-field="received"]' : '#cp-received');
        if (input) {
          input.focus();
          input.value = method === 'Mixed' ? tenderInputs.Cash?.amount || '0' : receivedDefault();
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.select();
        }
      }
      const guest = e.target.closest('[data-guest]')?.dataset.guest;
      if (guest !== undefined && !busy && !pending && !receipt && !reviewing) {
        if (guest !== selected) {
          selected = guest;
          tenderInputs = {};
          received = receivedDefault();
          reference = "";
          verified = false;
          error = "";
        }
        render();
        return;
      }
      if (action === "close") close();
      if (action === "back" && !busy) { reviewing = false; render(); }
      if (action === "record" && !receipt) record();
      if (action === "continue" && !busy) { receipt = null; render(true); }
      const m = e.target.closest("[data-method]")?.dataset.method;
      if (m) {
        if (m !== method) reference = '';
        method = m;
        verified = false;
        error = "";
        render();
      }
    });
    dialog.addEventListener("change", (e) => {
      if (e.target.hasAttribute('data-print-reference') && !busy && !pending) {
        try { localStorage.setItem(referencePreferenceKey(e.target.dataset.printReference), String(e.target.checked)); }
        catch (_) { error = 'Could not remember the receipt preference. Please retry.'; render(); }
      }
      if (e.target.id === "cp-verified") verified = e.target.checked;
    });
    dialog.addEventListener("focusin", (e) => {
      const m = e.target.dataset.tender;
      if (!m || e.target.dataset.field !== 'amount' || e.target.value !== '' || busy || pending) return;
      const remaining = Math.max(0, splitRemaining(m));
      if (!remaining || remaining === amount() || e.target.hasAttribute('aria-invalid')) return;
      e.target.value = entryText(remaining);
      e.target.dispatchEvent(new Event('input', { bubbles: true }));
      e.target.select();
    });
    dialog.addEventListener("input", (e) => {
      if (e.target.id === 'cp-filter') {
        const needle = e.target.value.trim().toLocaleLowerCase();
        const list = dialog.querySelector('.cp-guests');
        for (const row of list.querySelectorAll('button, div'))
          row.hidden = !row.textContent.toLocaleLowerCase().includes(needle);
        list.querySelector('[role=status]').hidden = !!list.querySelector('button:not([hidden]), div:not([hidden])');
        return;
      }
      if (e.target.dataset.tender && !busy && !pending) {
        const m = e.target.dataset.tender, field = e.target.dataset.field;
        tenderInputs[m] ||= {};
        tenderInputs[m][field] = field === 'verified' ? e.target.checked : e.target.value;
        clearSplitError();
        if (field === 'amount' || field === 'reference') {
          tenderInputs[m].verified = false;
          const check = e.target.closest('fieldset').querySelector('[data-field=verified]');
          if (check) check.checked = false;
        }
        if (field === 'amount') dialog.querySelector('#cp-split-remaining').textContent = money(splitRemaining());
      }
      if (e.target.id === "cp-reference") {
        reference = e.target.value;
        verified = false;
        dialog.querySelector('#cp-verified').checked = false;
      }
      if (e.target.id === "cp-received") {
        received = e.target.value;
      }
      const summary = dialog.querySelector('#cp-cash-summary');
      if (summary) summary.innerHTML = cashSummary();
    });
  }
  async function open(value, branchValue, draft, resumeId) {
    setup();
    if (busy) {
      if (!dialog.open) dialog.showModal();
      return;
    }
    reviewing = false;
    receipt = null;
    prepareNumbers();
    splitDraft = draft || null;
    changedJournal = false;
    table = String(value);
    openedBy = operator();
    branchId = String(branchValue || branch());
    key = "posnic.payment:" + base() + ":" + branchId + ":" + table;
    plan = null;
    pending = null;
    error = "";
    selected = "";
    tenderInputs = {};
    reference = "";
    verified = false;
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const candidate = localStorage.key(i);
        if (resumeId) break;
        if (
          candidate.startsWith("posnic.payment:") &&
          candidate.endsWith(":" + branchId + ":" + table)
        ) {
          const prior = JSON.parse(localStorage.getItem(candidate) || "null");
          if (prior?.pending) {
            key = candidate;
            break;
          }
        }
      }
      const saved = JSON.parse(localStorage.getItem(key) || "null");
      if (saved?.pending) {
        pending = saved.pending;
        plan = saved.plan;
        error =
          "Payment status is not confirmed. Retry this request; do not collect the money again.";
      }
    } catch {}
    if (resumeId && (pending?.body?.request_id !== resumeId || pending?.operator !== operator() ||
        pending?.base !== base() || pending?.body?.branchId !== branch())) return false;
    render();
    if (!dialog.open) dialog.showModal();
    window.addEventListener('storage', paymentStorageChanged);
    if (pending || recoveryBlock()) focusPayment();
    else await load();
    return true;
  }
  async function available() {
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const storedKey = localStorage.key(i);
        if (storedKey.startsWith("posnic.payment:")) {
          const saved = JSON.parse(localStorage.getItem(storedKey) || "null");
          if (saved?.pending?.body?.branchId === String(branch())) return true;
        }
      }
    } catch {}
    try {
      return (
        (
          await request(
            "get",
            mobile()
              ? "/captain/v1/payment-options"
              : "/sales/tablePayments/options",
          )
        ).enabled === true
      );
    } catch {
      return false;
    }
  }
  document.addEventListener("click", (e) => {
    const button = e.target.closest("[data-collect-table]");
    if (button) open(button.dataset.collectTable, button.dataset.branchId);
  });
  window.addEventListener("captain:back", (e) => {
    if (!dialog?.open) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (busy) return;
    if (reviewing) { reviewing = false; render(); } else close();
  }, true);
  window.CaptainPayments = { open, available, recovery, resume };
})();
