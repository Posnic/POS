// Only a confirmed manual receipt changes money. Recovery sends the original ID alone.
function paymentMethods(t) {
  return new Map([
    ["Cash", t("lang_cash_title", "Cash")],
    ["Bank transfer", t("lang_bank_transfer", "Bank transfer")],
    ["UPI", t("lang_upi", "UPI")],
    ["Card", t("lang_card", "Card")],
    ["Cheque", t("lang_cheque_title", "Cheque")],
    ["Other", t("lang_other", "Other")],
  ]);
}

export function showInvoiceReceipts({
  q,
  detail,
  node,
  t,
  amount,
  locale,
  zone,
}) {
  if (!q.receipts?.length) return;
  const methods = paymentMethods(t);
  const stamp = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: zone,
  });
  const history = node("details", "");
  history.className = "invoice-receipts";
  const title = node(
    "summary",
    t("lang_payments_received", "Payments received"),
  );
  const list = node("ol", "");
  for (const receipt of q.receipts) {
    const row = node("li", "");
    const method = node("span", methods.get(receipt.method));
    const date = node("time", stamp.format(new Date(receipt.date)));
    date.dateTime = receipt.date;
    method.append(date);
    row.append(method, node("bdi", amount(receipt.amount)));
    list.append(row);
  }
  history.append(title, list);
  detail.append(history);
}

export function offerInvoicePayment({
  q,
  detail,
  branchCountry,
  t,
  amount,
  amounts,
  node,
  record,
  onEdit,
}) {
  const methods = paymentMethods(t);
  // A pending payment must remain readable even after a change of region.
  const scale = 10 ** (q.currencyDigits ?? 2);
  if (q.methods) {
    for (const key of methods.keys())
      if (!q.methods.includes(key)) methods.delete(key);
  } else if (
    !/^(in|ind|india)$/i.test(String(branchCountry || "").trim()) &&
    !q.check
  )
    methods.delete("UPI");
  const section = node("div", "");
  section.className = "invoice-payment";
  // Recovery must be visible before the item list even on a long invoice.
  if (q.check && detail.firstElementChild)
    detail.firstElementChild.after(section);
  else detail.append(section);
  const button = (id, label, action) => {
    const b = node("button", label);
    b.type = "button";
    b.id = "invoice-" + id;
    b.onclick = action;
    return b;
  };
  const checkLabel = t("lang_check_status", "Check payment status");
  const pending = t(
    "lang_invoice_pending_payment",
    "Payment confirmation pending. Do not collect again.",
  );
  const received = t("lang_amount_received", "Amount received");
  const due = t("lang_balance_due_2", "Balance due");
  const save = t("lang_record_payment", "Record payment");
  const remaining = t(
    "lang_invoice_after_payment",
    t("lang_captain_remaining_balance", "Remaining balance"),
  );
  if (q.check) {
    const check = button("resume", checkLabel, () =>
      record({ request_id: q.check.request_id, checkOnly: true }),
    );
    const warning = node("strong", pending);
    warning.setAttribute("role", "status");
    section.append(warning);
    if (q.check.blocked || q.check.unreadable) {
      section.append(
        node(
          "p",
          q.check.blocked
            ? t("lang_credit_check_original_till", "Check on the original till")
            : t(
                "lang_submission_unreadable",
                "The saved order could not be read.",
              ),
        ),
      );
      return;
    }
    if (Number.isFinite(q.check.amount)) {
      section.append(
        node(
          "p",
          [methods.get(q.check.method), amount(q.check.amount)]
            .filter(Boolean)
            .join(" · "),
        ),
      );
    }
    section.append(check);
    return;
  }
  const start = button("receive", save, edit);
  section.append(start);
  const fields = node("form", "");
  fields.autocomplete = "off";
  const input = node("input", "");
  input.id = "invoice-received";
  input.inputMode = "decimal";
  input.dir = "ltr";
  input.value = amounts.format(q.balance);
  const method = node("select", "");
  method.id = "invoice-method";
  for (const [value, label] of methods) method.add(new Option(label, value));
  const reference = node("input", "");
  reference.id = "invoice-reference";
  reference.dir = "auto";
  reference.maxLength = 80;
  for (const [name, control] of [
    [received, input],
    [t("lang_payment_method", "Payment method"), method],
    [t("lang_reference_utr_optional", "Reference / UTR (optional)"), reference],
  ]) {
    const label = node("label", name);
    label.append(control);
    fields.append(label);
  }
  const error = node("span", "");
  error.id = "invoice-amount-error";
  error.setAttribute("role", "alert");
  input.setAttribute("aria-describedby", error.id);
  const balance = Math.round(q.balance * scale);
  const projection = node("output", "");
  projection.id = "invoice-remaining";
  projection.setAttribute("for", input.id);
  projection.setAttribute("aria-label", remaining);
  projection.setAttribute("aria-live", "polite");
  projection.setAttribute("aria-atomic", "true");
  const projectedLabel = node("dt", remaining);
  const projectedValue = node("dd", "");
  projectedValue.append(projection);
  input.oninput = () => {
    error.textContent = "";
    input.removeAttribute("aria-invalid");
    const minor = amounts.parse(input.value);
    projection.value =
      minor > 0 && minor <= balance ? amount((balance - minor) / scale) : "—";
  };
  const review = node("button", t("lang_review_title", "Review"));
  review.id = "invoice-review";
  review.type = "submit";
  review.className = "primary";
  const original = Array.from(detail.childNodes);
  const cancel = button("cancel-payment", t("lang_cancel", "Cancel"), () => {
    input.value = amounts.format(q.balance);
    input.oninput();
    reference.value = "";
    method.selectedIndex = 0;
    section.replaceChildren(start);
    detail.replaceChildren(...original);
    start.focus();
  });
  fields.append(error, cancel, review);
  function edit() {
    onEdit?.();
    // Keep the buyer and amount in sight on a narrow till, even with
    // larger type or a validation message. The header keeps the invoice ID.
    const totals = node("dl", "");
    totals.className = "invoice-amounts";
    totals.append(
      node("dt", due),
      node("dd", amount(q.balance)),
      projectedLabel,
      projectedValue,
    );
    input.oninput();
    detail.replaceChildren(detail.firstElementChild, totals, section);
    detail.scrollTop = 0;
    section.replaceChildren(fields);
    input.focus();
    input.select();
    fields.scrollIntoView({ block: "nearest" });
  }
  fields.onsubmit = (event) => {
    event.preventDefault();
    const minor = amounts.parse(input.value);
    if (!(minor > 0) || minor > balance) {
      error.textContent =
        minor > balance
          ? due + " · " + amount(q.balance)
          : t("lang_enter_a_valid_amount", "Enter a valid amount.");
      input.setAttribute("aria-invalid", "true");
      input.focus();
      input.select();
      fields.scrollIntoView({ block: "nearest" });
      return;
    }
    const payment = {
      amount: minor / scale,
      method: method.value,
      reference: reference.value.trim(),
      expectedBalance: q.balance,
      paymentReview: q.paymentReview,
      revision: q.revision,
      request_id: crypto.randomUUID(),
    };
    projectedLabel.remove();
    projectedValue.remove();
    const summary = node("dl", "");
    summary.className = "invoice-amounts";
    for (const [name, value] of [
      [methods.get(payment.method), amount(payment.amount)],
      [t("lang_reference_title", "Reference"), payment.reference],
      [remaining, amount((balance - minor) / scale)],
    ]) {
      if (value) {
        const field = node("dd", "");
        field.append(node("bdi", value));
        summary.append(node("dt", name), field);
      }
    }
    const revise = button(
      "revise",
      t("lang_back_to_editing", "Back to editing"),
      edit,
    );
    const confirm = button("confirm", save, () => record(payment));
    confirm.className = "primary";
    const note = node(
      "p",
      t(
        "lang_enter_only_the_new_payment_this_records_mo",
        "Record only money already received. This does not charge a card or contact a bank.",
      ),
    );
    note.id = "invoice-effect";
    confirm.setAttribute("aria-describedby", note.id);
    section.replaceChildren(summary, note, revise, confirm);
    revise.focus();
    section.scrollIntoView({ block: "nearest" });
  };
}
