import { mountLineFinder } from "./line-finder.mjs";
import { receiptAmount } from "./receipt-picker.mjs";
import { previewMessage } from "./invoice-message.mjs";
import { offerDecision } from "./quote-decision.mjs";
import { offerInvoiceDetails, offerQuoteDetails } from "./invoice-details.mjs";
import {
  offerInvoicePayment,
  showInvoiceReceipts,
} from "./invoice-payment.mjs";

// Decode the stored angle brackets only for text nodes. Keep the saved value intact.
export function quotationReason(value) {
  return (value || "").replaceAll("&lt;", "<").replaceAll("&gt;", ">");
}

// A historical quote number can identify multiple documents.
export function mountDocumentBrowser(
  root,
  {
    actions,
    invoices = false,
    branchCountry,
    client,
    on,
    t,
    money,
    amounts,
    locale,
    signal,
    receipt,
    startSale,
  },
) {
  const open = document.createElement("button");
  const kind = invoices ? "invoice" : "quote";
  open.id = "saved-" + kind + "s";
  open.textContent = invoices
    ? t("lang_invoices_title", "Invoices")
    : t("lang_quotes_title", "Quotes");
  open.setAttribute("aria-haspopup", "dialog");
  const panel = document.createElement("dialog");
  panel.id = kind + "-browser";
  panel.setAttribute("aria-labelledby", kind + "s-heading");
  panel.innerHTML = `
        <div class="qb-head"><button type="button" hidden></button>
            <h2 tabindex="-1" id="${kind}s-heading"></h2><button type="button"></button></div>
        <form>
            <label><span></span><input type="search" enterkeyhint="search" maxlength="80" autocomplete="off" id="${kind}-query"></label>
            <button type="submit" class="primary"></button>
            <details><summary></summary><div>
                <label><span></span><select name="state"></select></label>
                <label><span></span><select name="sort"></select></label>
                <label><span></span><input type="date" name="from"></label>
                <label><span></span><input type="date" name="to"></label>
            </div></details><button type="reset"></button>
        </form>
        <div class="qb-summary" hidden></div>
        <div role="status"></div><div role="alert"></div>
        <button id="${kind}-retry" hidden></button>
        <div class="qb-rows"></div><div class="qb-detail" hidden></div>
        <footer hidden><button></button><span dir="ltr"></span><button></button></footer>`;
  root.append(panel);
  actions.register(open, panel);
  const get = (s) => panel.querySelector(s);
  const [back, close] = panel.querySelectorAll(".qb-head button");
  const [prev, next] = panel.querySelectorAll("footer button");
  const form = get("form"),
    fields = form.elements,
    input = get("input[type=search]");
  const heading = get("h2"),
    alert = get("[role=alert]"),
    status = get("[role=status]");
  const list = get(".qb-rows"),
    detail = get(".qb-detail"),
    footer = get("footer"),
    retry = get("#" + kind + "-retry");
  const finder = mountLineFinder({
    dialog: panel,
    area: detail,
    on,
    t,
    locale,
    prefix: kind + "-item",
    selector: "dt[data-document-item]",
    label: (_i, row) => row.querySelector("bdi").textContent,
    reveal(row) {
      // Narrow invoices stack the price below the product. Keep the
      // product visible first if a description exceeds the viewport.
      row.nextElementSibling.scrollIntoView({ block: "nearest" });
      row.scrollIntoView({ block: "nearest" });
    },
  });
  const invoiceStates = {
    collecting: t("lang_invoice_check_payment", "Check payment status"),
    pending: t("lang_assist_unconfirmed_checkout", "Unconfirmed checkout"),
    draft: t("lang_draft_proforma", "Draft (proforma)"),
    cancelled: t("lang_cancelled", "Cancelled"),
    paid: t("lang_paid", "Paid"),
    partial: t("lang_partially_paid_2", "Partially paid"),
    unpaid: t("lang_unpaid", "Unpaid"),
  };
  const totals = get(".qb-summary");
  const labels = invoices
    ? {
        ...invoiceStates,
        owed: t("lang_owed", "Owed"),
        overdue: t("lang_overdue", "Overdue"),
      }
    : {
        open: t("lang_open", "Open"),
        draft: t("lang_draft_quotation", "Draft quotation"),
        sent: t("lang_sent_2", "Sent"),
        accepted: t("lang_accepted", "Accepted"),
        declined: t("lang_declined", "Declined"),
        invoiced: t("lang_invoiced", "Invoiced"),
        converted: t("lang_converted", "Converted"),
        cancelled: t("lang_cancelled", "Cancelled"),
      };
  const sorts = {
    recent: t("lang_newest_first", "Newest first"),
    total_desc: t("lang_highest_amount_first", "Highest amount first"),
    total_asc: t("lang_lowest_amount_first", "Lowest amount first"),
    ...(invoices
      ? {
          balance_desc: t(
            "lang_largest_balance_first",
            "Largest balance first",
          ),
          due_asc: t("lang_due_soonest_first", "Due: soonest first"),
          due_desc: t("lang_due_latest_first", "Due: latest first"),
        }
      : {
          valid_asc: t("lang_valid_till_soonest", "Valid till: soonest"),
          valid_desc: t("lang_valid_till_latest", "Valid till: latest"),
        }),
  };
  const localInvoices = invoices && client.localOnly;
  if (localInvoices) {
    panel.classList.add("invoice-lookup");
    delete labels.collecting;
    delete labels.pending;
    labels.due_today =
      t("lang_due_date", "Due date") + " · " + t("lang_today", "Today");
    // Comparing amounts across saved currencies would be misleading.
    delete sorts.total_desc;
    delete sorts.total_asc;
    delete sorts.balance_desc;
  }
  const addOptions = (el, choices) =>
    Object.entries(choices).forEach(([v, label]) =>
      el.add(new Option(label, v)),
    );
  addOptions(fields.state, {
    "": t("lang_all_statuses", "All statuses"),
    ...labels,
  });
  addOptions(fields.sort, sorts);
  // Older packs already translate the entity names but lack the combined prompt.
  const quoteLabel = t("lang_quote_2", "");
  const documentNumber = invoices
    ? t("lang_invoice_2", "Invoice #")
    : t(
        "lang_modern_quote_number",
        quoteLabel ? quoteLabel + " #" : "Quote number",
      );
  const queryLabel = invoices
    ? t("lang_search_customer_or_invoice", "Search customer or invoice #")
    : t(
        "lang_modern_quote_query",
        quoteLabel
          ? documentNumber + " / " + t("lang_customer_title", "Customer")
          : "Quote number or customer",
      );
  const captions = [
    client.buyers ? queryLabel : documentNumber,
    t("lang_status_title", "Status"),
    t("lang_sort", "Sort"),
    t("lang_from_date", "From date"),
    t("lang_to_date", "To date"),
  ];
  form.querySelectorAll("label span").forEach((el, i) => {
    el.textContent = captions[i];
  });
  const source = node("div", "");
  source.hidden = true;
  source.className = "qb-source";
  source.setAttribute("role", "group");
  source.setAttribute("aria-label", t("lang_source", "Source"));
  let origin = "local";
  const copiesLabel = t("lang_document_copies", "Synced copies (read-only)");
  for (const [value, text] of Object.entries({
    local: t("lang_desktop_installation", "This installation"),
    copies: copiesLabel,
  })) {
    const choice = node("button", text);
    choice.type = "button";
    choice.dataset.source = value;
    choice.setAttribute("aria-pressed", String(value === origin));
    source.append(choice);
  }
  form.before(source);
  let hasCopies = false;
  const copies = () => origin === "copies";
  const check = t("lang_business_check_status", "Check status");
  const updated = t("lang_last_updated", "Last updated");
  const copyStates = {
    "": t("lang_all_statuses", "All statuses"),
    ...labels,
    processing: check,
  };
  for (const key of ["pending", "collecting", "owed", "overdue", "due_today"])
    delete copyStates[key];
  const localFilters = {};
  function configureSource() {
    const remote = copies();
    input.labels[0].querySelector("span").textContent = remote
      ? documentNumber
      : captions[0];
    fields.state.replaceChildren();
    fields.sort.replaceChildren();
    addOptions(
      fields.state,
      remote
        ? copyStates
        : { "": t("lang_all_statuses", "All statuses"), ...labels },
    );
    addOptions(
      fields.sort,
      remote
        ? {
            recent: updated,
            total_desc: sorts.total_desc,
            total_asc: sorts.total_asc,
          }
        : sorts,
    );
    const saved = localFilters[origin];
    input.value = saved?.search || "";
    for (const key of ["state", "sort", "from", "to"])
      fields[key].value = saved?.[key] || (key === "sort" ? "recent" : "");
  }
  get("[type=submit]").textContent = t("lang_search", "Search");
  get("[type=reset]").textContent = t("lang_clear_filters", "Clear filters");
  get("summary").textContent = t("lang_filter", "Filter");
  prev.textContent = t("lang_previous", "Previous");
  next.textContent = t("lang_next", "Next");
  for (const [button, key] of [
    [prev, "PageUp"],
    [next, "PageDown"],
  ]) {
    button.setAttribute("aria-keyshortcuts", key);
    button.title = button.textContent + " · " + key;
  }
  close.textContent = t("lang_close_title", "Close");
  back.textContent = t("lang_back_title", "Back");
  retry.textContent = t("lang_retry", "Retry");
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 3 });
  const date = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeZone: client.zone,
  });
  const validity = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeZone: "UTC",
  });
  const when = (value, formatter = date) =>
    value && Number.isFinite(Date.parse(value))
      ? formatter.format(new Date(value))
      : "—";
  const amount = (n) => (Number.isFinite(n) ? money(n) : "—");
  const formatFor = (q) =>
    localInvoices || !invoices
      ? (n) => (Number.isFinite(n) ? receiptAmount(locale, q, n) : "—")
      : amount;
  function node(tag, text) {
    const el = document.createElement(tag);
    el.textContent = text;
    return el;
  }
  function state(q) {
    if (q.copy && q.status === "processing") return check;
    if (invoices || q.linked) {
      const label = Object.hasOwn(invoiceStates, q.status)
        ? invoiceStates[q.status]
        : "—";
      return q.overdue ? label + " · " + t("lang_overdue", "Overdue") : label;
    }
    if (q.status === "pending") return invoiceStates.pending;
    if (["open", "sent", "draft"].includes(q.status) && q.elapsed)
      return labels[q.status] + " · " + t("lang_expired", "Expired");
    return Object.hasOwn(labels, q.status) ? labels[q.status] : "—";
  }
  const buyer = (q) =>
    !q.copy && client.buyers && (!client.localOnly || Object.hasOwn(q, "buyer"))
      ? q.buyer || t("lang_walk_in_customer", "Walk-in customer")
      : "";
  const valid = t("lang_valid_till", "Valid till");
  let generation = 0,
    page = 1,
    selected,
    scroll = 0,
    again,
    timer;
  function begin() {
    totals.hidden = true;
    retry.hidden = true;
    retry.textContent = t("lang_retry", "Retry");
    alert.textContent = "";
    status.textContent = t("lang_loading_3", "Loading…");
    return ++generation;
  }
  const live = (id) => id === generation && panel.open && !signal.aborted;
  function failed(error, action) {
    status.textContent = "";
    alert.textContent = invoices
      ? error.status === 404
        ? t("lang_invoice_not_found", "Invoice not found")
        : t(
            "lang_modern_invoice_failed",
            "Could not load invoices. Check your connection and access.",
          )
      : error.status === 404
        ? t("lang_quote_not_found", "Quote not found")
        : t(
            "lang_modern_quotes_failed",
            "Could not load quotes. Check your connection and access.",
          );
    again = action;
    retry.hidden = false;
    retry.focus();
  }
  function showList() {
    finder.hide();
    ++generation;
    parentQuote = undefined;
    heading.textContent = client.localOnly
      ? open.textContent +
        " · " +
        t("lang_desktop_installation", "This installation")
      : open.textContent;
    detail.hidden = back.hidden = retry.hidden = true;
    detail.replaceChildren();
    detail.hidden = true;
    form.hidden = list.hidden = false;
    source.hidden = !hasCopies;
    totals.hidden =
      copies() ||
      !invoices ||
      !list.childElementCount ||
      !totals.childElementCount;
    footer.hidden = !list.childElementCount;
    alert.textContent = status.textContent = "";
  }
  let refresh = false,
    afterDirectView;
  let parentQuote;
  async function returnToList() {
    if (parentQuote) {
      const id = parentQuote;
      await showDocument(id);
      if (panel.open) detail.querySelector("#linked-invoice")?.focus();
      return;
    }
    showList();
    if (refresh) {
      refresh = false;
      const id = selected?.dataset.id;
      const index = Array.from(list.children).indexOf(selected);
      const previousPage = page;
      const request = await load(page);
      if (!live(request) || form.hidden || !retry.hidden) return;
      // The operator may already be refining the search during a slow refresh.
      if (
        form.contains(document.activeElement) ||
        list.contains(document.activeElement)
      )
        return;
      const rows = Array.from(list.children);
      selected = rows.find((el) => el.dataset.id === id);
      if (!selected && index >= 0 && rows.length) {
        // Completing a bill can remove it from the filtered set. Leave
        // the nearest outstanding row focused, never open it on return.
        selected =
          rows[
            page < previousPage
              ? rows.length - 1
              : Math.min(index, rows.length - 1)
          ];
        selected.focus();
        selected.scrollIntoView({ block: "nearest" });
        return;
      }
      if (!selected) {
        input.focus();
        return;
      }
    }
    list.scrollTop = scroll;
    selected?.focus({ preventScroll: true });
    selected?.scrollIntoView({ block: "nearest" });
  }
  function invoiceLink(id, reference) {
    const button = node(
      "button",
      t("lang_modern_linked_invoice", "Linked invoice") + " · ",
    );
    const code = node("bdi", reference);
    code.dir = "ltr";
    button.id = "linked-invoice";
    button.append(code);
    button.onclick = () => showDocument(id, true);
    detail.append(button);
  }
  function offerDraft(q) {
    if (q.invoice) invoiceLink(q.id, q.invoice);
    if (!q.revision) return;
    const action = node(
      "button",
      t("lang_modern_create_draft", "Create draft invoice"),
    );
    action.id = "quote-invoice";
    const note = node(
      "p",
      t(
        "lang_modern_draft_effect",
        "This links the quote to a draft. No payment is taken and stock stays unchanged.",
      ),
    );
    if (q.elapsed) {
      note.prepend(
        node(
          "strong",
          t(
            "lang_modern_quote_elapsed",
            "The validity date has passed. Check the agreed price.",
          ),
        ),
        " ",
      );
    }
    note.id = "quote-effect";
    action.setAttribute("aria-describedby", note.id);
    detail.append(note, action);
    action.onclick = async () => {
      if (action.disabled) return;
      action.disabled = back.disabled = close.disabled = true;
      const request = begin();
      refresh = true;
      try {
        const number = await client.convert(q.id, q.revision);
        if (!live(request)) return;
        note.remove();
        action.remove();
        status.textContent = "";
        invoiceLink(q.id, number);
        detail.querySelector("strong").textContent = [
          state({ status: "invoiced" }),
          buyer(q),
        ]
          .filter(Boolean)
          .join(" · ");
        back.disabled = false;
        get("#linked-invoice").focus();
      } catch (error) {
        if (!live(request)) return;
        status.textContent = "";
        alert.textContent = error.uncertain
          ? t(
              "lang_modern_check_draft",
              "Could not confirm the draft. Reload the quote to check its status.",
            )
          : t(
              "lang_modern_review_draft",
              "Draft not confirmed. Reload and check the quote and existing invoices.",
            );
        note.remove();
        action.remove();
        retry.textContent = t("lang_reload", "Reload");
        again = () => showDocument(q.id);
        retry.hidden = false;
        retry.focus();
      } finally {
        back.disabled = close.disabled = false;
      }
    };
  }
  function offerDraftRemoval(q, permanent) {
    const title = permanent
      ? t("lang_invoice_delete_draft", "Delete draft")
      : t("lang_invoice_cancel_draft", "Cancel invoice");
    const openCancel = node("button", title);
    openCancel.id = permanent ? "invoice-delete-draft" : "invoice-cancel-draft";
    detail.append(openCancel);
    openCancel.onclick = () => {
      const review = node("div", "");
      review.className = "invoice-payment";
      const keep = node("button", t("lang_invoice_keep", "Keep draft"));
      const confirm = node("button", title);
      keep.id = "invoice-keep-draft";
      confirm.id = permanent
        ? "invoice-confirm-delete"
        : "invoice-confirm-cancel";
      if (permanent)
        confirm.textContent = t(
          "lang_invoice_delete_confirm",
          "Delete permanently",
        );
      const hint = node(
        "p",
        permanent
          ? t(
              "lang_invoice_delete_effect",
              "This permanently removes the draft. To keep a record, cancel the invoice instead. Shared copies may still be available.",
            )
          : q.linkedQuote
            ? t(
                "lang_invoice_keep_link",
                "The cancelled draft stays linked to the quote. This cannot be undone.",
              )
            : t(
                "lang_invoice_cancel_effect",
                "The cancelled draft stays in your records. This cannot be undone.",
              ),
      );
      hint.id = permanent ? "invoice-delete-effect" : "invoice-cancel-effect";
      confirm.setAttribute("aria-describedby", hint.id);
      const reason = node("input", "");
      reason.id = "invoice-cancel-note";
      reason.maxLength = 200;
      reason.dir = "auto";
      const label = node(
        "label",
        t("lang_invoice_cancel_note", "Reason saved on the invoice (optional)"),
      );
      label.append(reason);
      review.append(node("strong", title + " · " + amount(q.total)), hint);
      if (!permanent) review.append(label);
      review.append(keep, confirm);
      detail.replaceChildren(detail.firstElementChild, review);
      const leave = async () => {
        await showDocument(q.id);
        get("#" + openCancel.id)?.focus();
      };
      keep.onclick = leave;
      confirm.onclick = async () => {
        if (back.disabled || !panel.open) return;
        back.disabled = close.disabled = true;
        const request = begin();
        refresh = true;
        detail.replaceChildren();
        try {
          if (permanent) {
            await client.deleteDraft(q.id, q.reviewedAt);
            if (!live(request)) return;
            if (page > 1 && list.childElementCount === 1) page--;
            await returnToList();
            if (panel.open && !form.hidden && retry.hidden) {
              status.textContent = [
                q.number,
                t("lang_invoice_delete_done", "Draft deleted."),
                status.textContent,
              ]
                .filter(Boolean)
                .join(" ");
            }
            return;
          }
          await client.cancelDraft(q.id, q.reviewedAt, reason.value);
          if (!live(request)) return;
          await showDocument(q.id);
          if (panel.open && !detail.hidden && retry.hidden) heading.focus();
        } catch {
          if (!live(request)) return;
          status.textContent = "";
          alert.textContent = permanent
            ? t(
                "lang_invoice_delete_reload",
                "Deletion not confirmed. Reload the list and check the draft before continuing.",
              )
            : t(
                "lang_invoice_cancel_reload",
                "Cancellation not confirmed. Reload to check the invoice status.",
              );
          retry.textContent = t("lang_reload", "Reload");
          again = permanent ? returnToList : () => showDocument(q.id);
          retry.hidden = false;
          retry.focus();
        } finally {
          back.disabled = close.disabled = false;
        }
      };
      keep.focus();
    };
  }
  function offerIssue(q) {
    const action = node(
      "button",
      q.checkIssue
        ? t("lang_check_status", "Check status")
        : t("lang_issue_invoice", "Issue invoice"),
    );
    if (q.issueReview && client.issue) {
      action.id = "invoice-issue";
      if (q.due)
        detail.append(
          node(
            "p",
            t("lang_due_date", "Due date") + " · " + when(q.due, validity),
          ),
        );
      detail.append(action);
      action.onclick = () => {
        const review = node("div", "");
        review.className = "invoice-payment";
        const hint = node(
          "p",
          t(
            "lang_check_the_quantities_below_then_confirm_to",
            "Check the quantities below, then confirm to update stock.",
          ),
        );
        hint.id = "invoice-issue-effect";
        const amount = node("bdi", formatFor(q)(q.total));
        amount.dir = "ltr";
        const effect = node("strong", t("lang_unpaid", "Unpaid") + " · ");
        effect.append(amount, " · ", t("lang_hold_unpaid", "No payment taken"));
        effect.id = "invoice-unpaid";
        const cancel = node("button", t("lang_cancel", "Cancel"));
        const confirm = node(
          "button",
          t("lang_issue_invoice", "Issue invoice"),
        );
        cancel.id = "invoice-cancel-issue";
        confirm.id = "invoice-confirm-issue";
        confirm.className = "primary";
        confirm.setAttribute(
          "aria-describedby",
          "invoice-unpaid invoice-issue-effect",
        );
        detail.querySelector("dl").before(hint);
        review.append(effect, cancel, confirm);
        action.replaceWith(review);
        cancel.onclick = () => {
          hint.remove();
          review.replaceWith(action);
          action.focus();
        };
        confirm.onclick = () =>
          recordInvoice(
            q.id,
            { reviewedAt: q.issueReview, reviewedTotal: q.total },
            true,
          );
        cancel.focus();
      };
      return;
    }
    const hint = node(
      "p",
      q.checkIssue
        ? t(
            "lang_business_request_unknown",
            "The request may still be on its way. Check its status before starting another request.",
          )
        : t(
            "lang_invoice_issue_effect",
            "Issuing creates an unpaid sale and updates stock. No payment is recorded.",
          ),
    );
    hint.id = "invoice-issue-effect";
    if (q.checkIssue) hint.setAttribute("aria-live", "polite");
    action.setAttribute("aria-describedby", hint.id);
    action.id = q.checkIssue ? "invoice-check-sale" : "invoice-issue";
    if (q.due)
      detail.append(
        node(
          "p",
          t("lang_due_date", "Due date") + " · " + when(q.due, validity),
        ),
      );
    detail.append(hint, action);
    action.onclick = async () => {
      if (q.checkIssue && client.checkIssue) {
        const request = generation;
        if (!live(request) || action.disabled) return;
        action.disabled = true;
        hint.textContent = t("lang_loading_3", "Loading…");
        try {
          const result = await client.checkIssue(q.id);
          if (!live(request)) return;
          refresh = true;
          if (!result.pending) return showDocument(q.id);
          hint.textContent = t(
            "lang_business_status_unconfirmed",
            "We could not confirm the current status. Keep this bill pending and check again. Do not create a second sale.",
          );
        } catch {
          if (!live(request)) return;
          hint.textContent = t(
            "lang_could_not_load_invoices_try_again",
            "Could not load invoices. Try again.",
          );
        }
        action.disabled = false;
        action.focus();
        return;
      }
      if (q.checkIssue) return recordInvoice(q.id, { checkOnly: true }, true);
      const cancel = node("button", t("lang_cancel", "Cancel"));
      const confirm = node(
        "button",
        t("lang_invoice_confirm_issue", "Confirm issue"),
      );
      cancel.id = "invoice-cancel-issue";
      confirm.id = "invoice-confirm-issue";
      confirm.className = "primary";
      confirm.setAttribute("aria-describedby", hint.id);
      const review = node("div", "");
      review.className = "invoice-payment";
      const total = node(
        "strong",
        t("lang_total_title", "Total") + " · " + amount(q.total),
      );
      review.append(total, hint, cancel, confirm);
      detail.replaceChildren(detail.firstElementChild, review);
      cancel.onclick = () => showDocument(q.id);
      confirm.onclick = () =>
        recordInvoice(
          q.id,
          {
            checkOnly: false,
            reviewedAt: q.reviewedAt,
            reviewedTotal: q.total,
          },
          true,
        );
      cancel.focus();
    };
  }
  async function recordInvoice(
    id,
    payment,
    issuing = false,
    format = amount,
    context = [],
  ) {
    if (back.disabled || !panel.open) return;
    back.disabled = close.disabled = true;
    const request = begin();
    refresh = true;
    detail.hidden = true;
    detail.replaceChildren();
    try {
      const result = await (issuing
        ? client.issue(id, payment)
        : client.record(id, payment));
      if (!live(request)) return;
      await showDocument(id);
      if (panel.open && !detail.hidden && retry.hidden) {
        status.textContent = issuing
          ? result.pending
            ? ""
            : t("lang_issued", "Issued")
          : t("lang_captain_payment_recorded", "Payment recorded") +
            " · " +
            format(result.received);
        heading.focus();
      }
    } catch (error) {
      if (!live(request)) return;
      status.textContent = "";
      const uncertain =
        !error.status || error.status >= 500 || error.status === 408;
      if (issuing) {
        const code = error.response?.code;
        alert.textContent =
          code === "CUSTOMER_LIMIT_REVIEW"
            ? t(
                "lang_customer_limit_review",
                "Ask the owner to review the credit limit on the customer record.",
              )
            : code === "CREDIT_POLICY_REVIEW"
              ? t(
                  "lang_credit_policy_review",
                  "Credit paused. Ask the owner to review the outlet currency in Credit rules.",
                )
              : code === "CREDIT_CURRENCY_REVIEW"
                ? t(
                    "lang_credit_currency_review",
                    "Credit paused. Ask the owner to check the currency of outstanding bills.",
                  )
                : code === "CREDIT_LIMIT"
                  ? t(
                      "lang_invoice_credit_block",
                      "Credit limit exceeded. Review the customer account before issuing.",
                    )
                  : code === "INVOICE_UNIT"
                    ? t("lang_hold_unit_changed", "Selling unit changed.") +
                      " " +
                      t(
                        "lang_no_payment_or_stock_change_catalog_changes",
                        "No payment or stock change. Catalog changes require another review.",
                      )
                    : code === "INVOICE_PERMISSION"
                      ? t(
                          "lang_invoice_authorized",
                          "An authorized operator must review the invoice prices and discounts.",
                        )
                      : code === "INVOICE_TOTAL"
                        ? t(
                            "lang_invoice_total_changed",
                            "The sale total differs from this draft. Review the prices and rounding before issuing.",
                          )
                        : t(
                            "lang_invoice_issue_reload",
                            "Issue not confirmed. Reload and check the invoice before continuing.",
                          );
        retry.textContent = t("lang_reload", "Reload");
        again = () => showDocument(id);
      } else {
        if (uncertain) {
          for (const part of context) {
            if (status.childNodes.length) status.append(" · ");
            status.append(node("bdi", part));
          }
        }
        alert.textContent = uncertain
          ? t(
              "lang_invoice_pending_payment",
              "Payment confirmation pending. Do not collect again.",
            )
          : t(
              "lang_invoice_review_again",
              "Payment not confirmed. Reload and check the invoice before continuing.",
            );
        retry.textContent =
          uncertain && !payment.checkOnly
            ? t("lang_check_status", "Check payment status")
            : t("lang_reload", "Reload");
        again =
          uncertain && !payment.checkOnly
            ? () =>
                recordInvoice(
                  id,
                  { request_id: payment.request_id, checkOnly: true },
                  false,
                  format,
                  context,
                )
            : () => showDocument(id);
      }
      retry.hidden = false;
      retry.focus();
    } finally {
      back.disabled = close.disabled = false;
    }
  }
  function offerLinkedSale(q) {
    const sale = q.linkedSale;
    const group = node("div", "");
    group.className = "invoice-linked-sale";
    const title = node("strong", t("lang_invoice_linked_sale", "Linked sale"));
    if (sale.number) title.append(" ", node("bdi", sale.number));
    group.append(title);
    if (sale.changed) {
      const note = node(
        "p",
        t(
          "lang_invoice_refresh_needed",
          "The sale has changed. Refresh the invoice before collecting payment or sharing it.",
        ),
      );
      note.id = "invoice-refresh-needed";
      const figures = node("dl", "");
      for (const [label, value] of [
        [t("lang_sale_total", "Sale total"), sale.total],
        [t("lang_paid", "Paid"), sale.paid],
        [t("lang_balance_due_2", "Balance due"), sale.balance],
      ])
        figures.append(node("dt", label), node("dd", amount(value)));
      group.append(note, figures);
    }
    const actions = node("div", "");
    actions.className = "invoice-previews";
    if (sale.refresh) {
      const button = node(
        "button",
        t("lang_invoice_refresh_sale", "Refresh from sale"),
      );
      button.id = "invoice-refresh-sale";
      button.onclick = async () => {
        if (back.disabled || !panel.open) return;
        refresh = true;
        back.disabled = close.disabled = true;
        const request = begin();
        detail.hidden = true;
        try {
          await client.refreshSale(q.id);
          if (!live(request)) return;
          await showDocument(q.id);
          if (
            panel.open &&
            !detail.hidden &&
            retry.hidden &&
            !get("#invoice-refresh-needed")
          ) {
            status.textContent = t(
              "lang_invoice_refreshed",
              "Invoice refreshed from sale.",
            );
            heading.focus();
          }
        } catch (error) {
          if (!live(request)) return;
          // Reload only. Never repeat a command after a lost response.
          failed(error, () => showDocument(q.id));
          retry.textContent = t("lang_reload", "Reload");
          alert.textContent = t(
            "lang_invoice_refresh_failed",
            "Refresh not confirmed. Reload and check the sale before continuing.",
          );
        } finally {
          back.disabled = close.disabled = false;
        }
      };
      actions.append(button);
    }
    if (receipt && sale.receiptId) {
      receipt.offer({ _id: sale.receiptId, sale_number: sale.number }, actions);
      const view = actions.lastElementChild;
      view.id = "invoice-sale-receipt";
      view.textContent = t("lang_invoice_view_sale", "View sale receipt");
    }
    group.append(actions);
    detail.append(group);
  }
  async function showDocument(id, linked = false) {
    finder.hide();
    const remote = id.startsWith(kind + "s:");
    parentQuote = linked ? id : undefined;
    detail.replaceChildren();
    form.hidden = list.hidden = footer.hidden = true;
    source.hidden = true;
    back.hidden = !!afterDirectView;
    heading.textContent = invoices
      ? open.textContent
      : linked
        ? t("lang_modern_linked_invoice", "Linked invoice")
        : t("lang_quotation_2", "Quotation");
    (back.hidden ? close : back).focus();
    const request = begin();
    try {
      const q = await client.read(
        remote ? { id, copies: true } : linked ? { id, linked: true } : { id },
      );
      const amount = formatFor(q);
      if (!live(request)) return;
      if (remote) {
        if (!q.copy || q.id !== id) throw Error();
        heading.textContent = q.number;
        detail.append(
          node("small", copiesLabel),
          node("h3", state(q)),
          node("strong", amount(q.total)),
          node("p", updated + " · " + when(q.changed, stamp)),
          node(
            "p",
            t(
              "lang_document_copy_warning",
              "This copy may be out of date. Open the original to make changes.",
            ),
          ),
        );
        detail.hidden = false;
        detail.scrollTop = 0;
        status.textContent = "";
        refresh = true;
        heading.focus();
        return;
      }
      if (
        q.id !== id ||
        Boolean(q.linked) !== linked ||
        !Array.isArray(q.items)
      )
        throw Error();
      if (localInvoices) {
        const reference = node("bdi", q.number);
        reference.dir = "ltr";
        heading.replaceChildren(reference);
      } else heading.textContent = q.number;
      // A pending receipt may already have changed the sale. The invoice
      // mirror cannot tell the operator what to collect until status resolves.
      const checkingPayment = invoices && q.check;
      const current = checkingPayment ? "" : state(q);
      const info = node(
        "strong",
        [
          linked || invoices ? t("lang_invoice", "INVOICE") : "",
          current,
          buyer(q),
        ]
          .filter(Boolean)
          .join(" · "),
      );
      const dates = node(
        "p",
        when(q.created) +
          (q.valid ? " · " + valid + " " + when(q.valid, validity) : ""),
      );
      const lines = node("dl", "");
      const row = (name, value, extra) => {
        const term = node("dt", name);
        if (extra) term.append(node("small", extra));
        const figure = node("bdi", amount(value));
        figure.dir = localInvoices ? "auto" : "ltr";
        const cell = node("dd", "");
        cell.append(figure);
        lines.append(term, cell);
        return term;
      };
      for (const item of q.items) {
        const notes = [
          number.format(item.qty) + " × " + amount(item.price),
          item.description,
        ];
        if (item.discount)
          notes.push(
            t("lang_line_discount", "Line discount") +
              " " +
              amount(item.discount),
          );
        if (item.tax && item.taxType)
          notes.push(
            (item.taxType === "exclusive"
              ? t("lang_invoice_tax_added", "Tax added")
              : t("lang_invoice_tax_included", "Tax included")) +
              " " +
              amount(item.tax),
          );
        const term = row("", item.total, notes.filter(Boolean).join(" · "));
        term.prepend(
          node("bdi", item.name + (item.unit ? " · " + item.unit : "")),
        );
        term.setAttribute("data-document-item", "");
      }
      if (q.discount || q.charges?.length)
        row(t("lang_subtotal", "Subtotal"), q.subtotal);
      if (q.discount)
        row(
          invoices || linked
            ? t("lang_invoice_discount", "Invoice discount")
            : t("lang_quote_discount", "Quote discount"),
          -q.discount,
        );
      for (const c of q.charges || [])
        row(c.rounding ? t("lang_rounding", "Rounding") : c.name, c.amount);
      row(t("lang_total_title", "Total"), q.total);
      detail.replaceChildren(info, dates, lines);
      if (q.discountNote) {
        const reason = node(
          "p",
          t("lang_discountnote_title", "Discount note") + " · ",
        );
        reason.append(node("bdi", quotationReason(q.discountNote)));
        detail.append(reason);
      }
      if (localInvoices && q.seller) {
        const name = node("bdi", q.seller);
        const seller = node("p", t("lang_salesperson", "Salesperson") + " · ");
        seller.append(name);
        dates.before(seller);
      }
      if ((localInvoices || !invoices) && !q.currencyCode && !q.currencySymbol)
        dates.after(
          node(
            "small",
            t(
              "lang_receipt_unspecified_currency",
              "* No currency was recorded for this amount.",
            ),
          ),
        );
      if (q.tax)
        detail.append(
          node("p", t("lang_tax_amount", "Tax Amount") + " " + amount(q.tax)),
        );
      if (!linked && !invoices) {
        const adjustment =
          !q.elapsed && q.charges?.find((c) => !c.rounding && c.amount <= 0);
        if (q.currencyReview && startSale) {
          const warning = node(
            "p",
            t(
              "lang_quote_currency_review",
              "The quote currency cannot be verified for this outlet. Create a new quotation at current prices.",
            ),
          );
          warning.setAttribute("role", "status");
          detail.append(warning);
        } else if (q.saleRevision && startSale && adjustment) {
          const reason = node(
            "p",
            t("lang_convert_to_sale", "Convert to sale") +
              " · " +
              t("lang_unavailable", "Unavailable") +
              " · ",
          );
          reason.append(
            node("bdi", adjustment.name + " " + amount(adjustment.amount)),
          );
          detail.append(reason);
        } else if (q.saleRevision && startSale) {
          const convert = node(
            "button",
            t("lang_convert_to_sale", "Convert to sale"),
          );
          convert.id = "quote-to-sale";
          convert.className = "primary";
          convert.setAttribute("aria-haspopup", "dialog");
          detail.append(convert);
          const active = () => live(request) && convert.isConnected;
          on(convert, "click", async () => {
            if (convert.disabled) return;
            alert.textContent = "";
            convert.disabled = true;
            try {
              await startSale(q, active, () => panel.close());
            } catch (error) {
              if (!active()) return;
              if (error.status === 409) {
                alert.textContent =
                  error.response?.data?.code === "quote_unit"
                    ? t("lang_hold_unit_changed", "Selling unit changed.") +
                      " " +
                      t(
                        "lang_no_payment_or_stock_change_catalog_changes",
                        "No payment or stock change. Catalog changes require another review.",
                      )
                    : error.response?.data?.code === "quote_amount"
                      ? t(
                          "lang_quote_legacy_total",
                          "The saved total or tax differs from the item breakdown. Review this quote in Classic.",
                        )
                      : t(
                          "lang_quote_decision_changed",
                          "This quote changed. Reload it before recording a decision.",
                        );
                again = () => showDocument(id);
                retry.textContent = t("lang_reload", "Reload");
                retry.hidden = false;
                convert.hidden = true;
                retry.focus();
              } else
                alert.textContent =
                  error.response?.data?.code === "quote_unit"
                    ? t(
                        "lang_invoice_unit_required",
                        "Requires a selling unit. Use New Sale.",
                      )
                    : error.message;
            } finally {
              if (active() && !convert.hidden) {
                convert.disabled = false;
                if (
                  !root.querySelector(
                    "#cash[open],#discount-approval[open],.seller-picker[open]",
                  )
                )
                  convert.focus();
              }
            }
          });
        }
        if (q.quoteDetails)
          offerQuoteDetails({
            q,
            t,
            node,
            detail,
            signal,
            amount,
            locale,
            products: client.products,
            save: client.edit,
            loadSection: async (section) => {
              const request = begin();
              detail.hidden = true;
              try {
                const result = await client.read({
                  id,
                  section,
                  reviewedAt: q.reviewedAt,
                });
                if (!live(request)) return;
                if (result.id !== id || !result.fields) throw Error();
                status.textContent = "";
                detail.hidden = false;
                return result.fields;
              } catch (error) {
                if (!live(request)) return;
                failed(error, () => showDocument(id));
                retry.textContent = t("lang_reload", "Reload");
                alert.textContent = t(
                  "lang_quote_section_reload",
                  "Reload the quote to check for changes before editing.",
                );
              }
            },
            refresh: async (saved, section) => {
              refresh = true;
              await showDocument(id);
              if (!panel.open || !retry.hidden) return;
              if (saved)
                status.textContent = t(
                  "lang_modern_quote_saved",
                  "Quotation saved",
                );
              get("#edit-quote-" + (section || "details"))?.focus();
            },
          });
        if (q.checkSale) {
          const check = node(
            "button",
            t("lang_invoice_check_sale", "Check sale status"),
          );
          check.id = "quote-check-sale";
          const warning = t(
            "lang_invoice_pending_payment",
            "Payment confirmation pending. Do not collect again.",
          );
          const reminder = node("p", warning);
          detail.append(reminder, check);
          check.onclick = async () => {
            if (!live(request) || check.disabled) return;
            check.disabled = true;
            try {
              await client.decide(id, undefined, "check-sale");
              if (!live(request)) return;
              refresh = true;
              await showDocument(id);
            } catch {
              if (!live(request)) return;
              reminder.hidden = true;
              alert.textContent = warning;
              check.disabled = false;
              check.focus();
            }
          };
        }
        if (q.decisionRevision)
          offerDecision({
            detail,
            q,
            node,
            t,
            signal,
            buyer: buyer(q),
            state: current,
            amount: amount(q.total),
            validity: q.valid ? valid + " " + when(q.valid, validity) : "",
            submit: async (decision) => {
              if (!live(request) || back.disabled) return;
              const attempt = begin();
              refresh = true;
              back.disabled = close.disabled = true;
              detail.hidden = true;
              status.textContent = t("lang_saving", "Saving ...");
              try {
                if (decision === "delete")
                  await client.deleteQuote(q.id, q.decisionRevision);
                else await client.decide(q.id, q.decisionRevision, decision);
              } catch (error) {
                if (!live(attempt)) return;
                if (decision === "delete") {
                  failed(error, returnToList);
                  retry.textContent = t("lang_reload", "Reload");
                  alert.textContent = t(
                    "lang_quote_delete_reload",
                    "Deletion not confirmed. Reload the list and check the quote before continuing.",
                  );
                  return;
                }
                failed(error, () => showDocument(id));
                retry.textContent = t("lang_reload", "Reload");
                alert.textContent =
                  error.status === 409
                    ? t(
                        "lang_quote_decision_changed",
                        "This quote changed. Reload it before recording a decision.",
                      )
                    : t(
                        "lang_quote_decision_unknown",
                        "Decision not confirmed. Reload to check the current status.",
                      );
                return;
              } finally {
                back.disabled = close.disabled = false;
              }
              if (!live(attempt)) return;
              if (decision === "delete") {
                if (page > 1 && list.childElementCount === 1) page--;
                await returnToList();
                if (panel.open && !form.hidden && retry.hidden)
                  status.textContent = [
                    q.number,
                    t("lang_quote_delete_done", "Quote deleted."),
                    status.textContent,
                  ]
                    .filter(Boolean)
                    .join(" ");
              } else await showDocument(id);
            },
          });
        offerDraft(q);
      } else if (Number.isFinite(q.balance)) {
        if (Number.isFinite(q.saleTotal) && q.saleTotal !== q.total)
          row(t("lang_sale_total", "Sale total"), q.saleTotal);
        if (!checkingPayment) {
          row(t("lang_paid", "Paid"), q.paid);
          row(
            q.linkedSale?.changed
              ? t("lang_invoice_saved_balance", "Previous invoice balance")
              : t("lang_balance_due_2", "Balance due"),
            q.balance,
          );
        }
        // Preserve the full-width mobile rows for long unit prices or
        // totals. Breaking a currency code makes the amount ambiguous.
        if (
          q.items.length < 6 &&
          [...lines.querySelectorAll("dd,dt small")].every(
            (el) => el.textContent.length <= 14,
          )
        ) {
          lines.className = "invoice-amounts";
        }
        if (localInvoices)
          showInvoiceReceipts({
            q,
            detail,
            node,
            t,
            amount,
            locale,
            zone: client.zone,
          });
        if (!checkingPayment && q.due && q.balance > 0)
          detail.append(
            node(
              "p",
              (q.overdue
                ? t("lang_overdue", "Overdue")
                : q.dueToday
                  ? labels.due_today
                  : t("lang_due_date", "Due date")) +
                " · " +
                when(q.due, validity),
            ),
          );
      }
      if (invoices && q.linkedSale) offerLinkedSale(q);
      if (
        !linked &&
        !checkingPayment &&
        (q.paperRevision || q.previewRevision)
      ) {
        const paper = node(
          "button",
          invoices
            ? t("lang_invoice_preview_pdf", "Preview invoice PDF")
            : t("lang_quote_preview_pdf", "Preview quotation PDF"),
        );
        paper.id = invoices ? "invoice-preview-pdf" : "quote-preview-pdf";
        paper.setAttribute("aria-haspopup", "dialog");
        const message = node(
          "button",
          invoices
            ? t("lang_invoice_message_preview", "Preview invoice message")
            : t("lang_preview", "Preview") +
                " · " +
                t("lang_message", "Message"),
        );
        message.id = invoices
          ? "invoice-preview-message"
          : "quote-preview-message";
        message.setAttribute("aria-haspopup", "dialog");
        const previews = node("div", "");
        previews.className = "invoice-previews";
        previews.append(paper);
        if (q.paperRevision && (invoices || q.canMessage))
          previews.append(message);
        detail.append(previews);
        message.onclick = () => {
          alert.textContent = "";
          previewMessage({
            q,
            client,
            panel,
            message,
            t,
            node,
            signal,
            quotation: !invoices,
          });
        };
        paper.onclick = async () => {
          if (paper.disabled) return;
          paper.disabled = true;
          alert.textContent = "";
          try {
            const module = await import("./invoice-paper.mjs");
            if (paper.isConnected && panel.open)
              await module.previewDocument({
                q,
                client,
                panel,
                paper,
                t,
                node,
                signal,
                amount,
                quotation: !invoices,
                caption: current,
                created: when(q.created),
                deadline: when(q.due || q.valid, validity),
                reload: async () => {
                  if (!live(request)) return;
                  refresh = true;
                  await showDocument(id);
                  if (panel.open && retry.hidden)
                    get("#quote-preview-pdf")?.focus();
                },
              });
          } catch (e) {
            if (
              paper.isConnected &&
              q.previewRevision &&
              [403, 404, 409].includes(e.status)
            ) {
              detail.replaceChildren();
              failed(e, () => showDocument(id));
              retry.textContent = t("lang_reload", "Reload");
              if (e.status === 409)
                alert.textContent = invoices
                  ? t(
                      "lang_invoice_message_changed",
                      "Invoice changed. Reopen it to review the latest details.",
                    )
                  : t(
                      "lang_quote_paper_changed",
                      "Quotation changed. Reopen it before printing.",
                    );
            } else if (paper.isConnected)
              alert.textContent =
                e.status === 409
                  ? invoices
                    ? t(
                        "lang_invoice_paper_changed",
                        "Invoice changed. Reopen it before printing.",
                      )
                    : t(
                        "lang_quote_paper_changed",
                        "Quotation changed. Reopen it before printing.",
                      )
                  : t(
                      "lang_document_prepare_failed",
                      "Could not prepare the document. Check print settings and try again.",
                    );
          } finally {
            paper.disabled = false;
          }
        };
      }
      if (invoices && q.reviewedAt && q.details)
        offerInvoiceDetails({
          q,
          t,
          node,
          detail,
          signal,
          amount,
          locale,
          products: client.products,
          customerMatches: client.customerMatches,
          save: client.edit,
          refresh: async (saved, items, buyer) => {
            refresh = true;
            await showDocument(id);
            if (!panel.open || !retry.hidden) return;
            if (saved)
              status.textContent = items
                ? t("lang_invoice_items_saved", "Invoice items saved")
                : t("lang_invoice_details_saved", "Invoice details saved");
            get(
              buyer
                ? "#edit-invoice-buyer"
                : items
                  ? "#edit-invoice-items"
                  : "#edit-invoice-details",
            )?.focus();
          },
        });
      if (invoices && (q.reviewedAt || q.issueReview || q.checkIssue))
        offerIssue(q);
      if (invoices && q.reviewedAt) {
        offerDraftRemoval(q, false);
        if (q.canDelete) offerDraftRemoval(q, true);
      }
      if (q.reason) {
        const reason = node("p", q.reason);
        reason.dir = "auto";
        detail.append(
          node(
            "strong",
            t("lang_invoice_cancel_reason", "Cancellation reason"),
          ),
          reason,
        );
      }
      if (invoices && (q.collectible || q.check))
        offerInvoicePayment({
          q,
          detail,
          branchCountry,
          t,
          amount,
          amounts,
          node,
          onEdit: () => {
            status.textContent = "";
          },
          record: (payment) =>
            recordInvoice(
              id,
              payment,
              false,
              amount,
              [
                buyer(q),
                Number.isFinite(payment.amount ?? q.check?.amount) &&
                  amount(payment.amount ?? q.check?.amount),
              ].filter(Boolean),
            ),
        });
      status.textContent = "";
      detail.hidden = false;
      if (q.items.length >= 6) finder.show();
      detail.scrollTop = 0;
      (detail.querySelector("#invoice-resume") || heading).focus();
    } catch (error) {
      if (!live(request)) return;
      if (remote) refresh = true;
      failed(error, () => showDocument(id, linked));
      if (linked)
        alert.textContent = t(
          "lang_invoice_link_unavailable",
          "Linked invoice unavailable. Check the invoice list before continuing.",
        );
    }
  }
  const stamp = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  function result(q) {
    const amount = formatFor(q);
    const button = node("button", "");
    const ref = node("bdi", q.number);
    ref.dir = "ltr";
    const checking =
      localInvoices &&
      !q.copy &&
      (q.status === "collecting" || client.hasPendingPayment?.(q.id));
    const outstanding = localInvoices && !checking && q.balance > 0;
    const primary = node("strong", amount(outstanding ? q.balance : q.total));
    if (checking) {
      // The payment action uses the row typography, not the enlarged price.
      primary.style.fontSize = "inherit";
      primary.style.overflowWrap = "anywhere";
      primary.textContent = invoiceStates.collecting;
    } else if (outstanding) {
      button.classList.add("invoice-outstanding");
      primary.prepend(node("small", t("lang_balance_due_2", "Balance due")));
    }
    button.append(
      ref,
      primary,
      node(
        "span",
        checking
          ? buyer(q) || ""
          : [buyer(q), state(q)].filter(Boolean).join(" · "),
      ),
      node(
        "small",
        q.copy
          ? updated + " · " + when(q.changed, stamp)
          : when(q.created) +
              (q.valid ? " · " + valid + " " + when(q.valid, validity) : ""),
      ),
    );
    if (invoices && !checking && q.balance > 0) {
      const secondary = outstanding
        ? t("lang_total_title", "Total") + " · " + amount(q.total)
        : t("lang_balance_due_2", "Balance due") + " · " + amount(q.balance);
      const deadline = q.dueToday
        ? labels.due_today
        : t("lang_due_date", "Due date");
      const due = q.dueToday
        ? deadline
        : q.due
          ? deadline + " · " + when(q.due, validity)
          : "";
      if (!outstanding || q.balance !== q.total)
        button.append(node("b", secondary));
      button.append(node("small", due));
    }
    button.dataset.id = q.id;
    return button;
  }
  const applied = node("div", "");
  applied.className = "qb-applied";
  form.append(applied);
  function showFilters() {
    const values = [];
    for (const name of ["state", "sort", "from", "to"]) {
      const field = fields[name];
      if (!field.value || (name === "sort" && field.value === "recent"))
        continue;
      const label = field.selectedOptions
        ? field.selectedOptions[0].textContent
        : field.labels[0].querySelector("span").textContent +
          " · " +
          when(field.value, validity);
      values.push({ name, label });
    }
    // Keep focus when a pending search refreshes an unchanged set of filters.
    if (
      values.length === applied.childElementCount &&
      values.every(
        ({ name, label }, i) =>
          applied.children[i].dataset.field === name &&
          applied.children[i].firstChild.textContent === label,
      )
    )
      return;
    applied.replaceChildren(
      ...values.map(({ name, label }) => {
        const button = node("button", "");
        button.type = "button";
        button.dataset.field = name;
        button.setAttribute(
          "aria-label",
          t("lang_remove", "Remove") + " " + label,
        );
        const icon = node("span", "×");
        icon.setAttribute("aria-hidden", "true");
        button.append(node("bdi", label), icon);
        return button;
      }),
    );
  }
  on(applied, "click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    const index = Array.from(applied.children).indexOf(button);
    const name = button.dataset.field;
    fields[name].value = name === "sort" ? "recent" : "";
    void load();
    (applied.children[index] || applied.lastElementChild || input).focus();
  });
  // A scanner or fast typist can finish before the search delay expires.
  // Queue navigation only for the current query. Never queue an open action.
  let loadingPage,
    firstPageSearch,
    steps = 0;
  const searchKey = () =>
    JSON.stringify([
      origin,
      input.value,
      fields.state.value,
      fields.sort.value,
      fields.from.value,
      fields.to.value,
    ]);
  const cancelSearch = () => {
    clearTimeout(timer);
    timer = undefined;
    steps = 0;
  };
  async function load(target = 1, focus = false, position = 0) {
    cancelSearch();
    const request = begin();
    showFilters();
    list.replaceChildren();
    footer.hidden = true;
    const from = fields.from.value,
      to = fields.to.value;
    if (from && to && from > to) {
      status.textContent = "";
      alert.textContent = t(
        "lang_modern_quote_range",
        "Choose an end date on or after the start date.",
      );
      get("details").open = true;
      fields.to.focus();
      return;
    }
    try {
      const query = {
        page: target,
        search: input.value.trim().replace(/^#/, ""),
        status: fields.state.value,
        sort: fields.sort.value,
      };
      // The local counter resolves calendar days in the issuing branch.
      if (from)
        query.from = client.zone
          ? from
          : new Date(from + "T00:00:00").toISOString();
      if (to)
        query.to = client.zone
          ? to
          : new Date(to + "T23:59:59.999").toISOString();
      if (copies()) query.copies = true;
      loadingPage = request;
      firstPageSearch = target === 1 ? searchKey() : undefined;
      steps = position;
      let { rows, meta } = await client.read(query);
      if (!live(request)) return;
      // Search results may have no total. Try the preceding page once,
      // then the first if multiple pages disappeared during the review.
      if (!rows.length && target > 1) {
        const nearest =
          meta.pages > 0 ? Math.min(meta.pages, target - 1) : target - 1;
        ({ rows, meta } = await client.read({ ...query, page: nearest }));
        if (!live(request)) return;
        if (!rows.length && nearest > 1) {
          ({ rows, meta } = await client.read({ ...query, page: 1 }));
          if (!live(request)) return;
        }
      }
      hasCopies = copies() || meta.hasCopies === true;
      source.hidden = !hasCopies;
      page = meta.page;
      list.replaceChildren(...rows.map(result));
      totals.replaceChildren();
      if (!copies() && invoices && rows.length && meta.totals) {
        const summary = meta.totals;
        totals.replaceChildren(
          ...["owed", "overdue"].map((key) => {
            const group = node(
              "button",
              labels[key] + " (" + number.format(summary[key + "_count"]) + ")",
            );
            group.dataset.filter = key;
            group.setAttribute(
              "aria-pressed",
              String(fields.state.value === key),
            );
            group.append(node("strong", amount(summary[key + "_total"])));
            return group;
          }),
        );
        totals.hidden = false;
      }
      list.scrollTop = 0;
      prev.disabled = page === 1;
      next.disabled = !meta.hasMore;
      footer.hidden = !rows.length && page === 1;
      get("footer span").textContent =
        number.format(page) +
        (meta.pages ? " / " + number.format(meta.pages) : "");
      status.textContent = rows.length
        ? ""
        : invoices
          ? t(
              "lang_modern_invoices_empty",
              t("lang_no_records", "No matching invoices."),
            )
          : t(
              "lang_modern_quotes_empty",
              t("lang_no_records", "No matching quotes."),
            );
      if (steps && document.activeElement === input && rows.length)
        list.children[Math.min(steps, rows.length) - 1].focus();
      else if (focus) (list.firstElementChild || input).focus();
      return request;
    } catch (error) {
      if (live(request)) failed(error, () => load(target, true));
    } finally {
      if (loadingPage === request) {
        loadingPage = undefined;
        steps = 0;
      }
    }
  }
  on(totals, "click", (event) => {
    const key = event.target.closest("button")?.dataset.filter;
    if (!key) return;
    fields.state.value = fields.state.value === key ? "" : key;
    get("details").open = false;
    load(1, true);
  });
  on(open, "click", () => {
    showList();
    panel.showModal();
    input.focus();
    if (localInvoices && input.value) input.select();
    load(page);
  });
  on(close, "click", () => panel.close());
  function stepBack() {
    if (back.disabled) return;
    const previous = detail.querySelector(
      "#invoice-revise,#invoice-cancel-payment,#invoice-keep-draft,#invoice-cancel-issue",
    );
    if (previous) previous.click();
    else returnToList();
  }
  on(back, "click", stepBack);
  // Navigate one level per keypress, even after repeated native close
  // requests would stop being cancellable.
  on(panel, "keydown", (event) => {
    if (
      event.key !== "Escape" ||
      event.defaultPrevented ||
      event.isComposing ||
      back.hidden
    )
      return;
    event.preventDefault();
    if (!event.repeat) stepBack();
  });
  on(panel, "cancel", (e) => {
    if (back.disabled) e.preventDefault();
    else if (!back.hidden) {
      e.preventDefault();
      stepBack();
    }
  });
  on(panel, "close", () => {
    finder.hide();
    generation++;
    list.replaceChildren();
    detail.replaceChildren();
    selected = again = undefined;
    const restore = afterDirectView;
    afterDirectView = undefined;
    if (restore && !signal.aborted && !root.querySelector("dialog[open]"))
      restore();
  });
  on(retry, "click", () => again?.());
  on(form, "submit", (e) => {
    e.preventDefault();
    if (
      !fields.from.value ||
      !fields.to.value ||
      fields.from.value <= fields.to.value
    )
      get("details").open = false;
    load(1, true);
  });
  on(form, "reset", (event) => {
    event.preventDefault();
    input.value = fields.from.value = fields.to.value = "";
    fields.state.value = "";
    fields.sort.value = "recent";
    get("details").open = false;
    input.focus();
    load();
  });
  on(source, "click", (event) => {
    const value = event.target.closest("button")?.dataset.source;
    if (!value || value === origin) return;
    localFilters[origin] = {
      search: input.value,
      state: fields.state.value,
      sort: fields.sort.value,
      from: fields.from.value,
      to: fields.to.value,
      page,
    };
    origin = value;
    for (const button of source.children)
      button.setAttribute(
        "aria-pressed",
        String(button.dataset.source === origin),
      );
    configureSource();
    get("details").open = false;
    load(localFilters[origin]?.page || 1);
  });
  on(form, "change", (e) => {
    if (e.target !== input) load();
  });
  // Keep native page scrolling in the detail, filter and date controls.
  // Row position follows the user across pages, even on a short last page.
  on(panel, "keydown", (event) => {
    if (event.key !== "PageDown" && event.key !== "PageUp") return;
    if (
      event.defaultPrevented ||
      event.isComposing ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      form.hidden ||
      footer.hidden
    )
      return;
    if (
      event.target !== input &&
      !list.contains(event.target) &&
      !footer.contains(event.target)
    )
      return;
    const forward = event.key === "PageDown";
    if ((forward ? next : prev).disabled) return;
    event.preventDefault();
    if (event.repeat) return;
    const position = Math.max(
      0,
      Array.from(list.children).indexOf(event.target),
    );
    input.focus({ preventScroll: true });
    void load(page + (forward ? 1 : -1), false, position + 1);
  });
  on(input, "keydown", (e) => {
    if (
      e.isComposing ||
      e.defaultPrevented ||
      e.ctrlKey ||
      e.altKey ||
      e.metaKey ||
      e.shiftKey
    )
      return;
    if (steps && e.key === "ArrowUp") {
      e.preventDefault();
      steps--;
    } else if (e.key === "ArrowDown") {
      if (list.firstElementChild) {
        e.preventDefault();
        list.firstElementChild.focus();
      } else if (timer !== undefined || loadingPage === generation) {
        e.preventDefault();
        if (timer !== undefined) void load();
        if (loadingPage === generation) steps++;
      }
    } else if (e.key === "Enter") {
      // A scanner terminator selects a row. Only a separate keypress on
      // the visible row opens it. Search remains an explicit refresh.
      e.preventDefault();
      if (e.repeat || steps) return;
      if (!form.reportValidity()) return;
      get("details").open = false;
      const same = firstPageSearch === searchKey();
      if (same && loadingPage === generation) {
        steps = 1;
      } else if (same && list.firstElementChild) {
        list.firstElementChild.focus();
      } else {
        void load(1, false, 1);
      }
    }
  });
  on(list, "keydown", (e) => {
    if (e.key === "Enter" && e.repeat) {
      e.preventDefault();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const button = e.target.closest("button");
    if (button)
      (e.key === "ArrowDown"
        ? button.nextElementSibling
        : button.previousElementSibling || input
      )?.focus();
  });
  on(input, "blur", () => {
    steps = 0;
  });
  on(input, "input", () => {
    ++generation;
    list.replaceChildren();
    totals.hidden = footer.hidden = retry.hidden = true;
    status.textContent = alert.textContent = "";
    cancelSearch();
    timer = setTimeout(() => {
      if (panel.open && !form.hidden) load();
    }, 250);
  });
  on(panel, "close", cancelSearch);
  signal.addEventListener("abort", cancelSearch, { once: true });
  on(prev, "click", () => load(page - 1, true));
  on(next, "click", () => load(page + 1, true));
  on(list, "click", (e) => {
    const item = e.target.closest("button[data-id]");
    if (!item) return;
    selected = item;
    scroll = list.scrollTop;
    showDocument(item.dataset.id);
  });
  return {
    button: open,
    show(id, restore) {
      if (panel.open || signal.aborted || open.disabled) return;
      showList();
      panel.showModal();
      // Opening a fresh confirmation bypasses the list. Escape returns
      // directly to scanning, preserving any previous list filters.
      afterDirectView = restore;
      refresh = !restore;
      showDocument(id);
    },
  };
}
