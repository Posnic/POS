import { counterScale } from "./counter-scale.mjs";
import { historyCustomer } from "./customer.mjs";
import { availableTables } from "./available-tables.mjs";
import { tableOrders } from "./table-orders.mjs";
import {
  language,
  direction,
  checkoutText,
  languagePacks,
} from "./language.mjs";
import { savedPreview } from "./sandbox-receipt.mjs";
import { walletPayment } from "./tender.mjs";
import { mountSale } from "./new-sale.mjs";

async function start(client) {
  const local = client.local;
  const locale = language(local, navigator.language);
  document.documentElement.lang = locale;
  document.documentElement.dir = direction(locale);
  const t = await checkoutText(locale, local, location.origin + "/");
  client.i18n = { ...client.i18n, t, code: () => locale, _dict: t.dictionary };
  for (const label of document.querySelectorAll("lang,[data-t]")) {
    label.textContent = t(
      label.dataset.t || label.className,
      label.textContent,
    );
  }
  const owner = () => ({
    server: location.origin + "/",
    branch: local.get("branch_id_set"),
    user: local.get("userid"),
  });
  const journal = window.PosnicOrderJournal.create(localStorage, owner);
  function unavailable(status, reason) {
    const main = document.querySelector("main");
    const notice = main.querySelector("#notice");
    const title = document.createElement("h1");
    title.textContent = t("lang_keyboard_sales", "Keyboard sales");
    const dashboard = document.createElement("a");
    dashboard.href = "dashboard.html";
    dashboard.textContent = t("lang_dashboard_title", "Dashboard");
    const primary = document.createElement("a");
    primary.setAttribute("data-sale-entry", "");
    primary.setAttribute("aria-describedby", notice.id);
    main.classList.add("sale-recovery");
    main.replaceChildren(title, notice, primary);
    if (status === 401) {
      notice.textContent = t("lang_unavailable", "Unavailable");
      primary.href = "login.html";
      primary.textContent = t("lang_login", "Login");
    } else if (status === 409) {
      if (reason?.code === "RESTAURANT_WORKSPACE") {
        title.dir = notice.dir = "auto";
        title.textContent = t("lang_restaurant", "Restaurant") + " · Classic";
        notice.textContent = t(
          "lang_dine_in_orders_by_table_kots_to_the_kitche",
          "Dine-in orders by table, KOTs to the kitchen.",
        );
        if (reason.canReadOrders !== true) {
          notice.textContent = t(
            "lang_you_do_not_have_permission_for_that",
            "You do not have permission for that.",
          );
          primary.href = dashboard.href;
          primary.textContent = dashboard.textContent;
          primary.focus();
          return;
        }
        primary.href = "dashboard.html#/kot_v2";
        primary.textContent = t("lang_orders_tables", "Orders & tables");
        const choices = document.createElement("div");
        choices.className = "restaurant-entry";
        choices.append(primary);
        const orders = document.createElement("a");
        orders.href = "dashboard.html#/kothistory";
        orders.textContent = t(
          "lang_table_kot_activity",
          "Table / KOT activity",
        );
        choices.append(orders, dashboard);
        main.append(choices);
        notice.removeAttribute("role");
        notice.removeAttribute("dir");
        notice.replaceChildren();
        primary.removeAttribute("aria-describedby");
        availableTables(main, notice, primary, client, owner, t);
        primary.focus();
        tableOrders(main, primary, client, owner, t);
        return;
      }
      const needsRegister = reason?.code === "REGISTER_REQUIRED";
      notice.textContent = needsRegister
        ? t(
            "lang_select_register_to_open",
            "Please select a register to open before creating sales",
          )
        : reason?.code === "CASH_UNAVAILABLE"
          ? t("lang_cash", "Cash") +
            " · " +
            t("lang_unavailable", "Unavailable")
          : reason?.message || t("lang_unavailable", "Unavailable");
      primary.href = needsRegister
        ? "dashboard.html?checkRegister=1#/sales/new"
        : "dashboard.html#/sales/new";
      primary.textContent =
        (needsRegister
          ? t("lang_choose_register", "Choose Register")
          : t("lang_new_sale", "New sale")) + " · Classic";
      main.append(dashboard);
    } else if (status === 403 || status === 404) {
      notice.textContent =
        status === 403
          ? t(
              "lang_you_do_not_have_permission_for_that",
              "You do not have permission for that.",
            )
          : t("lang_unavailable", "Unavailable");
      primary.href = dashboard.href;
      primary.textContent = dashboard.textContent;
    } else {
      notice.textContent =
        status === 0
          ? t("lang_network_error", "Network error")
          : t(
              "lang_something_went_wrong_please_try_again",
              "Something went wrong. Please try again.",
            );
      primary.href = location.href;
      primary.textContent = t("lang_desktop_retry", "Try again");
      primary.onclick = (event) => {
        event.preventDefault();
        location.reload();
      };
      main.append(dashboard);
    }
    primary.focus();
  }
  if (!owner().user || !owner().branch) return unavailable(401);
  const pending = journal.pending();
  if (pending.length) {
    // Keep the original request in the shared journal. The existing review
    // in Classic handles reauthorization and retry, never this link.
    const main = document.querySelector("main");
    const notice = main.querySelector("#notice");
    const review = main.querySelector(
      '[data-sale-entry],a[href="dashboard.html#/sales/new"]',
    );
    review.setAttribute("data-sale-entry", "");
    const target = new URL(review.href);
    target.searchParams.set("reviewPending", "1");
    review.href = target.href;
    main.replaceChildren(
      notice,
      review,
      main.querySelector('a[href="login.html"]'),
    );
    main.classList.add("sale-recovery");
    const title = document.createElement("h1");
    const label = t("lang_pending_submissions", "Pending submissions");
    title.textContent =
      label + " (" + new Intl.NumberFormat(locale).format(pending.length) + ")";
    notice.before(title);
    notice.textContent = t(
      "lang_review_pending_submissions",
      "These orders may already be saved. Retry checks the original request without creating another order.",
    );
    main.classList.add("pending-review");
    if (
      pending.length === 1 &&
      pending[0].operation !== "hold" &&
      !pending[0].payload?.table_number
    ) {
      notice.textContent = t(
        "lang_business_status_unconfirmed",
        "We could not confirm the current status. Keep this bill pending and check again. Do not create a second sale.",
      );
    }
    const hint = document.createElement("kbd");
    hint.textContent = "Enter";
    hint.dir = "ltr";
    hint.setAttribute("aria-hidden", "true");
    const action = document.createElement("span");
    action.textContent = t("lang_view", "View") + " · " + label;
    review.replaceChildren(action, hint);
    review.setAttribute("aria-describedby", notice.id);
    review.focus();
    return;
  }
  // Startup blocks on any pending order. A retry cannot prove that an
  // earlier attempt with a lost response failed to save.
  let pendingKey;
  const register_id = local.get("cash_register_id") || "";
  function post(url, data, key) {
    return new Promise((resolve, reject) => {
      client.post(
        {
          url,
          data: JSON.stringify(data),
          idempotencyKey: key,
          timeout: 20000,
          quietStatuses:
            url === "sales/keyboard-receipt" ||
            url === "sales/keyboard-return-review" ||
            url === "sales/keyboard-exchange" ||
            url.startsWith("sales/keyboard-credit-")
              ? [0, 400, 403, 404, 408, 409, 410, 422, 500, 502, 503, 504]
              : [400, 403, 404, 409, 410, 422, 500],
        },
        (result) => {
          if (result?.type === "error" || result?.status === false)
            reject(Error(result.message));
          else resolve(result);
        },
        (xhr) => {
          const error = Error(
            xhr.responseJSON?.message ||
              "Check your connection and sandbox access.",
          );
          error.status = xhr.status;
          error.response = xhr.responseJSON;
          if (error.response?.data?.customer_limit_review)
            error.message = t(
              "lang_customer_limit_review",
              "Ask the owner to review the credit limit on the customer record.",
            );
          if (error.response?.data?.credit_policy_review)
            error.message = t(
              "lang_credit_policy_review",
              "Credit paused. Ask the owner to review the outlet currency in Credit rules.",
            );
          if (error.response?.data?.credit_currency_review)
            error.message = t(
              "lang_credit_currency_review",
              "Credit paused. Ask the owner to check the currency of outstanding bills.",
            );
          if (error.response?.data?.code === "measurement_review")
            error.message = t(
              "lang_till_measurement_changed",
              "Selling unit changed. Remove the item and scan it again.",
            );
          if (error.response?.data?.code === "currency_review")
            error.message = t(
              "lang_till_currency_review",
              "Outlet currency changed. Payment paused.",
            );
          if (xhr.status === 403 && url === "sales/keyboard-preview") {
            const kind = error.response?.unavailableAdjustment;
            const label =
              kind === "charges"
                ? t("lang_additional_charges", "Additional charges")
                : kind === "coupon"
                  ? t("lang_coupon_code", "Coupon code")
                  : kind === "tip"
                    ? t("lang_tip_title", "Staff tip")
                    : null;
            if (label)
              error.message =
                label + " · " + t("lang_about_unavailable", "Unavailable");
          }
          if (xhr.status === 400)
            error.refusedAttempt = xhr.getResponseHeader?.(
              "X-Posnic-Stock-Rejected",
            );
          error.uncertain =
            !xhr.status || xhr.status === 408 || xhr.status >= 500;
          reject(error);
        },
      );
    });
  }
  const catalogue = (data) =>
    new Promise((resolve, reject) =>
      client.get(
        {
          url: "sales/keyboard-preview",
          data: { register_id, paged: "true", ...data },
          timeout: 15000,
          quietStatuses: [403, 404, 409],
        },
        resolve,
        (xhr) =>
          reject(
            Object.assign(
              Error(
                xhr.responseJSON?.message ||
                  t("lang_unavailable", "Unavailable"),
              ),
              { status: xhr.status, reason: xhr.responseJSON },
            ),
          ),
      ),
    );
  let session;
  try {
    session = await catalogue({});
  } catch (error) {
    return unavailable(error.status, error.reason);
  }
  async function fetchPage(data) {
    check();
    const result = await catalogue(data);
    check();
    if (
      result.branch !== session.branch ||
      result.user !== session.user ||
      result.registerId !== session.registerId ||
      result.currency !== session.currency ||
      result.digits !== session.digits ||
      !Array.isArray(result.catalog)
    )
      throw Error("Your session changed. Reopen the till.");
    return result;
  }
  function checkoutMismatch() {
    const current = owner();
    if (current.branch !== session.branch || current.user !== session.user)
      return "session";
    return session.registerId &&
      local.get("cash_register_id") !== session.registerId
      ? "register"
      : "";
  }
  function check() {
    const mismatch = checkoutMismatch();
    if (mismatch)
      throw Object.assign(Error("Your session changed. Reopen the till."), {
        checkoutMismatch: mismatch,
      });
  }
  check();
  // Keep the Classic picker and its roster requests off tills without Sales Team.
  // A required seller must never be silently skipped if an asset is missing.
  let sellerClient = null;
  if (session.salesTeamEnabled === true) {
    try {
      await import("../static/script/js/modules/js/salesperson.js");
      if (typeof window.salespersonPicker !== "function") throw Error();
    } catch {
      throw Error(
        t("lang_salesperson", "Salesperson") +
          " · " +
          t("lang_could_not_load_try_again", "Could not load - try again."),
      );
    }
    check();
    sellerClient = client;
  }
  const shift = session.registerId ? { register_id: session.registerId } : {};
  // Device-local references only. Never persist a replayable payment request.
  const cashPrefix = [
    "posnic.parked.cash.v1",
    session.branch,
    session.user,
    session.registerId || "-",
    session.currency,
    session.digits,
    "",
  ].join(".");
  function expectedChange(received, total) {
    const scale = 10 ** session.digits;
    return (Math.round(received * scale) - Math.round(total * scale)) / scale;
  }
  const checkingCredit = new Set();
  const cashRecovery = {
    pending() {
      check();
      const entries = [];
      for (const key of Object.keys(localStorage)) {
        if (!key.startsWith(cashPrefix)) continue;
        const id = key.slice(cashPrefix.length);
        const { number, total, received, source } = JSON.parse(
          localStorage.getItem(key),
        );
        if (
          !/^[a-f0-9]{24}$/.test(id) ||
          typeof number !== "string" ||
          !number ||
          !Number.isFinite(total) ||
          total <= 0
        )
          throw Error();
        if (
          received !== undefined &&
          (!Number.isFinite(received) || received < total)
        )
          throw Error();
        entries.push({
          id,
          number,
          total,
          received,
          credit: source === "credit",
        });
      }
      return entries;
    },
    async verify({ id, number, total, received }) {
      check();
      const data = await catalogue({
        kind: "held-cash-status",
        saleId: id,
        expectedUser: session.user,
        expectedBranch: session.branch,
      });
      check();
      if (
        data.paid !== true ||
        data.saleId !== id ||
        data.bill !== number ||
        data.total !== total ||
        data.currency !== session.currency ||
        data.digits !== session.digits
      )
        throw Error();
      if (
        received !== undefined &&
        (data.received !== received ||
          data.change !== expectedChange(received, total))
      )
        throw Error();
      return {
        change: data.change,
        items: session.canPreview ? data.lines : undefined,
      };
    },
    clear({ id }) {
      check();
      localStorage.removeItem(cashPrefix + id);
    },
  };
  // Only an explicit review from More requests a document price.
  function invoicePointer(id) {
    const scope = JSON.stringify([
      location.origin + "/",
      session.branch,
      session.user,
      String(id),
    ]);
    return window.PosnicOrderJournal.invoicePointer(localStorage, scope);
  }
  function documentClient(access, invoice) {
    if (!access) return undefined;
    return {
      buyers: access.buyers,
      shop: session.shop,
      paperProfile(kind) {
        try {
          return JSON.parse(local.get("document_print_profiles") || "{}")?.[
            kind
          ];
        } catch {
          return undefined;
        }
      },
      zone: access.zone,
      localOnly: true,
      ...(invoice && access.write
        ? {
            hasPendingPayment(id) {
              // The server may already have finished posting a payment whose
              // acknowledgement never reached this browser.
              try {
                return !!invoicePointer(id).read();
              } catch {
                return true;
              }
            },
            async issue(id, { reviewedAt, reviewedTotal }) {
              return documentRequest(true, "issue", {
                id,
                reviewedAt,
                reviewedTotal,
                confirm: true,
              });
            },
            async record(id, payment) {
              check();
              const pointer = invoicePointer(id);
              const attempt = {
                key: payment.request_id,
                session: session.registerId || "",
              };
              const saved = pointer.read();
              if (
                saved &&
                (!payment.checkOnly ||
                  saved.request_id !== attempt.key ||
                  saved.register_id !== attempt.session)
              ) {
                throw Object.assign(Error("Review the original payment."), {
                  status: 409,
                });
              }
              if (!payment.checkOnly) pointer.save(attempt);
              try {
                const result = payment.checkOnly
                  ? await documentRequest(true, "check-payment", {
                      id,
                      request_id: attempt.key,
                    })
                  : await documentRequest(true, "payment", {
                      ...payment,
                      id,
                      confirm: true,
                    });
                if (!Number.isFinite(result?.received) || result.received <= 0)
                  throw Error("Unconfirmed payment");
                pointer.clear(attempt);
                return result;
              } catch (error) {
                // A changed session after dispatch says nothing about the outcome.
                if (
                  !payment.checkOnly &&
                  !error.sessionChanged &&
                  [400, 403, 409, 422].includes(error.status)
                ) {
                  pointer.clear(attempt);
                }
                throw error;
              }
            },
            async checkIssue(id) {
              return documentRequest(true, "check-issue", { id });
            },
          }
        : {}),
      ...(access.write
        ? {
            storageKey: [
              invoice ? "posnic.counter.invoice.v1" : "posnic.counter.quote.v1",
              session.branch,
              session.user,
              session.registerId || "-",
            ].join("."),
            async review(attempt) {
              const result = await documentRequest(
                invoice,
                "review",
                attempt.draft,
              );
              if (result.issue) return result;
              const priced = attempt.pricing;
              const fields = [
                "itemId",
                "name",
                "quantity",
                "unitPrice",
                "discountAmount",
                "discountPercent",
                "taxRate",
                "taxType",
                "taxAmount",
                "total",
              ];
              if (
                result.items.length !== priced.items.length ||
                result.items.some((line, i) =>
                  fields.some((k) => line[k] !== priced.items[i][k]),
                ) ||
                ["salesExtraDiscount", "roundOffForDoc"].some(
                  (k) => result.header[k] !== priced.header[k],
                )
              )
                return { issue: "amount" };
              return result;
            },
            async submit(identity, draft, uncertain) {
              // Retry is a lookup only. Missing can mean deleted or still in flight.
              const result =
                !draft || uncertain
                  ? await documentRequest(
                      invoice,
                      "recover",
                      undefined,
                      identity,
                    )
                  : await documentRequest(invoice, "save", draft, identity);
              if (!result?.number) throw Error();
              return { number: result.number, id: result.id };
            },
          }
        : {}),
      async read(query) {
        check();
        const result = await catalogue({
          ...query,
          kind: invoice ? "invoices" : "quotes",
          expectedBranch: session.branch,
          expectedUser: session.user,
        });
        check();
        if (
          invoice &&
          access.write &&
          query.id &&
          result?.id === query.id &&
          !query.copies &&
          !query.section
        ) {
          try {
            const saved = invoicePointer(query.id).read();
            if (saved) {
              const original = saved.register_id === (session.registerId || "");
              const same =
                !result.check || result.check.request_id === saved.request_id;
              return {
                ...result,
                collectible: false,
                check:
                  original && same
                    ? result.check || { request_id: saved.request_id }
                    : { blocked: true },
              };
            }
          } catch (_) {
            // Keep the invoice readable if recovery storage is unavailable.
            return {
              ...result,
              collectible: false,
              check: { unreadable: true },
            };
          }
        }
        return result;
      },
    };
  }
  async function documentRequest(invoice, action, draft, identity) {
    const verify = () => {
      try {
        check();
      } catch (error) {
        throw Object.assign(error, { status: 409, sessionChanged: true });
      }
    };
    verify();
    const result = await post(
      invoice ? "sales/keyboard-invoice" : "sales/keyboard-quotation",
      {
        ...draft,
        ...shift,
        ...identity,
        action,
        expectedUser: session.user,
        expectedBranch: session.branch,
        currency: session.currency,
        digits: session.digits,
      },
    );
    verify();
    return result;
  }
  const root = document.querySelector("main");
  const bindings = window.createTillKeys(
    [
      "F2",
      "F3",
      "F4",
      "Alt+C",
      "Alt+Y",
      "Alt+5",
      ...(session.couponsEnabled ? ["Alt+7"] : []),
      "Alt+8",
      ...(session.quickSaleEnabled ? ["Alt+Q"] : []),
      "F6",
      "F9",
    ],
    local,
  );
  async function authorizeCheckoutDiscount(
    method,
    value,
    { draft, key, total },
  ) {
    check();
    const checkout = { ...shift, idempotencyKey: key, sales_total: total };
    for (const field of [
      "sales_id",
      "customer_id",
      "extra_discount",
      "extra_discount_type",
      "coupon_code",
      "redeem_points",
      "items",
    ])
      if (draft[field] !== undefined) checkout[field] = draft[field];
    const card = method === "card";
    const result = await post(
      card ? "authorizations/verify-card" : "authorizations/verify-pin",
      {
        action: "discount_apply",
        checkout,
        ...(card ? { card_uid: value } : { pin: value }),
      },
    );
    check();
    const proof = result?.data;
    if (
      proof?.action !== "discount_apply" ||
      typeof proof.approval_token !== "string" ||
      !proof.approval_token
    )
      throw Error();
    return proof.approval_token;
  }
  async function submit(draft, total, key, payments, approval) {
    check();
    const money = { currency: session.currency, digits: session.digits };
    const payload = {
      ...draft,
      ...shift,
      counter_money: money,
      sales_total: total,
      idempotencyKey: key,
    };
    const entry = payments
      ? journal.save(
          {
            ...payload,
            payment_mode: Object.keys(payments).join(", "),
            multi_payment: payments,
          },
          money,
        )
      : journal.saveHold(payload, money);
    if (entry.state !== "pending")
      throw Error("Review your previous sale in Classic.");
    const firstAttempt = pendingKey === undefined;
    pendingKey = key;
    try {
      // Keep the short-lived proof out of the durable recovery journal.
      const body = approval
        ? { ...entry.payload, approval_token: approval }
        : entry.payload;
      const result = await post(payments ? "sales" : "sales/hold", body, key);
      journal.confirm(entry, result);
      pendingKey = undefined;
      return result.data;
    } catch (error) {
      error.uncertain = true;
      const rows = error.response?.data;
      if (
        firstAttempt &&
        key &&
        error.refusedAttempt === key &&
        error.response?.type === "error" &&
        Array.isArray(rows) &&
        rows.length &&
        rows.every(
          (row) =>
            typeof row?.item_id === "string" &&
            Number.isFinite(row.item_quantity) &&
            draft.items.some((item) => item.item_id === row.item_id),
        )
      ) {
        error.response = {
          ...error.response,
          data: {
            submission_outcome: "not_saved",
            request_id: key,
            shortages: rows,
            ...(!payments ? { code: "hold_stock_short" } : {}),
          },
        };
        error.stockRefused = true;
      }
      if (
        [
          "discount_review",
          "credit_review",
          "currency_review",
          "measurement_review",
        ].includes(rows?.code) &&
        !firstAttempt
      )
        throw error;
      if (error.response && journal.reject(entry, error.response)) {
        error.uncertain = false;
        pendingKey = undefined;
      }
      throw error;
    }
  }
  // Device-local pointer only. Never store a refundable payload or replay it.
  const returnKey = (id) =>
    [
      "posnic.till.return.v1",
      session.branch,
      session.user,
      session.registerId || "-",
      id,
    ].join(".");
  function pendingReturn(id) {
    const raw = localStorage.getItem(returnKey(id));
    if (raw === null) return;
    const entry = JSON.parse(raw);
    if (
      typeof entry?.requestId !== "string" ||
      !/^[a-f0-9]{24}$/.test(entry.requestId) ||
      !Number.isFinite(entry.confirm) ||
      !(entry.confirm > 0) ||
      entry.currency !== session.currency ||
      entry.digits !== session.digits
    )
      throw Error("Check Sales history.");
    return entry;
  }
  function acknowledge(id, requestId) {
    if (pendingReturn(id)?.requestId === requestId)
      localStorage.removeItem(returnKey(id));
  }
  async function recordReturn(input) {
    check();
    const { id, requestId, confirm } = input;
    const source = readExchange()?.exchangeReturn.id;
    if (pendingReturn(id) || source === id)
      throw Error("Check refund history.");
    localStorage.setItem(
      returnKey(id),
      JSON.stringify({
        requestId,
        confirm,
        revision: input.revision,
        count: input.count,
        currency: session.currency,
        digits: session.digits,
      }),
    );
    try {
      const receipt = await refundRequest(
        source ? { ...input, pendingExchangeSource: source } : input,
        true,
      );
      // The returned sale_id identifies the return, not the original sale.
      // Keep the pending marker for read-only reconciliation on any mismatch.
      if (
        receipt?.till_request_id !== requestId ||
        receipt.return_amount !== confirm ||
        receipt.currencyDigits !== session.digits ||
        !/^[a-f0-9]{24}$/.test(receipt.sale_id) ||
        receipt.return_id !== "RFS" + receipt.sale_id
      )
        throw Error("Check refund history.");
      return receipt;
    } catch (error) {
      if ([403, 404, 409, 422].includes(error.status))
        acknowledge(id, requestId);
      throw error;
    }
  }
  // Store only a scoped lookup reference. No product lines, customer,
  // credentials or resubmittable payment command survive a reload.
  const exchangeScope = {
    ...shift,
    expectedBranch: session.branch,
    expectedUser: session.user,
    counter_money: { currency: session.currency, digits: session.digits },
  };
  const exchangeKey = [
    "posnic.till.exchange.v1",
    session.branch,
    session.user,
    session.registerId,
    session.currency,
    session.digits,
  ].join(".");
  const exchangeEnabled = session.canCashExchange === true;
  function exchangeDraft(selection, draft) {
    return {
      customer_id: "",
      extra_discount: draft.extra_discount,
      extra_discount_type: "price",
      items: draft.items.map(({ item_name, ...item }) => item),
      ...exchangeScope,
      exchangeReturn: {
        id: selection.id,
        revision: selection.revision,
        count: selection.count,
        lines: selection.lines,
        method: "Cash",
      },
    };
  }
  function readExchange() {
    const raw = localStorage.getItem(exchangeKey);
    if (raw === null) return;
    const { id, reference, confirmation: c } = JSON.parse(raw);
    if (
      typeof id !== "string" ||
      typeof reference !== "string" ||
      typeof c?.request !== "string" ||
      !/^[a-f0-9]{24}$/.test(id) ||
      !/^[a-f0-9]{64}$/.test(reference) ||
      !/^[a-f0-9]{24}$/.test(c?.request) ||
      typeof c.number !== "string" ||
      !c.number ||
      typeof c.revision !== "string" ||
      !c.revision ||
      !["collect", "refund", "even"].includes(c.direction) ||
      ![c.price, c.credit, c.difference].every(Number.isFinite)
    )
      throw Error("Check Sales history.");
    return {
      exchangeReturn: { id, method: "Cash" },
      items: [],
      originalNumber: c.number,
      idempotencyKey: c.request,
      exchangeReference: reference,
      exchangeRevision: c.revision,
      exchangeCredit: c.credit,
      sales_total: c.price,
      direction: c.direction,
      difference: c.difference,
    };
  }
  function pendingExchange() {
    try {
      return readExchange();
    } catch {
      return undefined;
    } // Corrupt storage cannot authorize a new write.
  }
  // Serialize confirmations from two tabs using the same local drawer.
  async function cashExchange(command, credentials, recover) {
    const run = () => submitExchange(command, credentials, recover);
    return navigator.locks?.request
      ? navigator.locks.request(exchangeKey, run)
      : run();
  }
  async function submitExchange(command, credentials, recover) {
    check();
    const id = command.exchangeReturn.id,
      reference = command.exchangeReference;
    const request = command.idempotencyKey.replaceAll("-", "").slice(0, 24);
    if (!/^[a-f0-9]{24}$/.test(request) || !/^[a-f0-9]{64}$/.test(reference))
      throw Error("Check exchange.");
    const confirmation = {
      request,
      number: command.originalNumber,
      revision: command.exchangeRevision,
      price: command.sales_total,
      credit: command.exchangeCredit,
      direction: command.direction,
      difference: command.difference,
    };
    const pending = readExchange();
    if (recover) {
      if (
        pending?.idempotencyKey !== request ||
        pending.exchangeReference !== reference
      )
        throw Object.assign(Error("Check exchange."), { uncertain: true });
    } else {
      if (
        pending ||
        pendingReturn(id) ||
        !reference ||
        command.extra_discount !== 0 ||
        Object.values(credentials).some(Boolean)
      )
        throw Error("Check exchange.");
      localStorage.setItem(
        exchangeKey,
        JSON.stringify({ id, reference, confirmation }),
      );
    }
    try {
      if (readExchange()?.idempotencyKey !== request) throw Error();
      const response = await post("sales/keyboard-exchange", {
        confirmation: {
          ...confirmation,
          action: recover ? "recover" : "confirm",
        },
        ...(recover
          ? {
              reference,
              draft: {
                ...exchangeScope,
                exchangeReturn: { id, method: "Cash" },
              },
            }
          : { draft: exchangeDraft(command.exchangeReturn, command) }),
      });
      check();
      const receipt = response?.receipt;
      if (
        response?.state !== "done" ||
        response.request !== request ||
        response.reference !== reference ||
        !/^[a-f0-9]{24}$/.test(response.replacementId) ||
        !receipt?.replacement ||
        receipt.original !== confirmation.number ||
        receipt.currencyCode !== session.currency ||
        receipt.currencyDigits !== session.digits ||
        !/^RFS[a-f0-9]{24}$/.test(receipt.returnId) ||
        ["price", "credit", "difference", "direction"].some(
          (k) => receipt[k] !== confirmation[k],
        )
      )
        throw Error();
      if (readExchange()?.idempotencyKey === request)
        localStorage.removeItem(exchangeKey);
      return {
        _id: response.replacementId,
        sale_number: receipt.replacement,
        direction: receipt.direction,
        return_id: receipt.returnId,
      };
    } catch (error) {
      if (
        !recover &&
        [400, 403, 404, 409, 422].includes(error.status) &&
        error.response?.state !== "review"
      ) {
        if (readExchange()?.idempotencyKey === request)
          localStorage.removeItem(exchangeKey);
        throw error;
      }
      throw Object.assign(error, { uncertain: true });
    }
  }
  async function refundRequest(input, record = false) {
    check();
    const result = await post(
      record ? "sales/keyboard-return" : "sales/keyboard-return-review",
      {
        ...input,
        ...shift,
        expectedBranch: session.branch,
        expectedUser: session.user,
        currency: session.currency,
        digits: session.digits,
      },
    );
    check();
    return record ? result.data : result;
  }
  function verifyReceiptScope() {
    try {
      check();
    } catch (error) {
      throw Object.assign(error, { status: 403 });
    }
  }
  async function readTender(id, bill, total, mode, credit) {
    verifyReceiptScope();
    const result = await post("sales/keyboard-receipt", {
      saleId: id,
      ...shift,
      expectedBranch: session.branch,
      expectedUser: session.user,
      ...(credit ? { creditCustomer: credit.customer } : {}),
      ...(mode === "copy"
        ? { receiptCopy: true }
        : mode === "audit"
          ? { paymentAudit: true }
          : {}),
    }).finally(verifyReceiptScope);
    const minor = (n) => Math.round(n * 10 ** session.digits);
    if (result.bill !== bill || !Array.isArray(result.payments)) throw Error();
    const paid = result.payments.reduce((sum, p) => sum + minor(p.amount), 0);
    if (credit) {
      if (
        !Number.isFinite(result.balanceDue) ||
        minor(result.balanceDue) !== minor(credit.due) ||
        paid !== minor(credit.paid) ||
        paid + minor(result.balanceDue) !== minor(total)
      )
        throw Error();
    } else if (result.balanceDue !== undefined || paid !== minor(total))
      throw Error();
    const cash = result.payments.find((p) => p.method === "Cash")?.amount;
    if (
      result.change > 0 &&
      (!cash || minor(result.received) - minor(result.change) !== minor(cash))
    )
      throw Error();
    return result;
  }
  const correction = session.canPreview
    ? {
        async reviewCorrection(id, bill, expectedTotal) {
          check();
          const data = await new Promise((resolve, reject) =>
            client.get(
              {
                url: "sales/payment-correction/" + id,
                timeout: 15000,
                quietStatuses: [403, 404, 409, 422],
              },
              resolve,
              (xhr) => reject(Object.assign(Error(), { status: xhr?.status })),
            ),
          );
          check();
          if (
            !data.enabled ||
            data.saleId !== id ||
            data.bill !== bill ||
            !data.methods?.length ||
            !data.revision ||
            !data.payments?.length
          )
            throw Error();
          const scale = 10 ** data.money.currencyDigits;
          const total =
            data.payments.reduce(
              (n, row) => n + Math.round(row.amount * scale),
              0,
            ) / scale;
          if (total !== expectedTotal) throw Error();
          return { ...data, total };
        },
        async saveCorrection(id, request) {
          check();
          try {
            const result = await post(
              "sales/payment-correction/" + id,
              request,
            );
            check();
            return result;
          } catch (error) {
            error.uncertain = !error.status || error.status >= 500;
            throw error;
          }
        },
      }
    : undefined;
  let recoveredReceipt;
  try {
    const link = journal.takeReceipt(sessionStorage, session.registerId);
    if (session.canPreview) recoveredReceipt = link;
  } catch {
    /* A damaged or unavailable shortcut never blocks checkout. */
  }
  mountSale(root, {
    recoveredReceipt,
    historyCorrection: correction,
    readTender: session.canPreview ? readTender : undefined,
    readCopy: session.canPreview
      ? async (record) => {
          const { data } = await readTender(
            record._id,
            record.sales_id,
            record.sales_total,
            "copy",
          );
          if (
            !data ||
            data.sales_id !== record.sales_id ||
            data.items_total !== record.sales_total ||
            data.currencyCode !== record.currencyCode ||
            data.currencyDigits !== record.currencyDigits
          )
            throw Error();
          return { data, presentation: data };
        }
      : undefined,
    ...(session.canReturn
      ? {
          refundClient: {
            cashOnly: true,
            checkoutMismatch,
            // Comparison stays read-only unless the demo server also permits cash exchanges.
            ...(new URL(location.href).searchParams.get("exchangeReview") ===
              "1" ||
            (exchangeEnabled && pendingExchange())
              ? {
                  replacements: async (query) =>
                    (await fetchPage({ kind: "search", query })).catalog,
                  ...(exchangeEnabled
                    ? {
                        exchange: cashExchange,
                        pendingExchange: pendingExchange(),
                        readPendingExchange: pendingExchange,
                      }
                    : {}),
                  async previewExchange(selection, draft) {
                    check();
                    const result = await post(
                      "sales/keyboard-preview",
                      exchangeDraft(selection, draft),
                    );
                    check();
                    if (result.exchangeReview?.reviewOnly !== true)
                      throw Error();
                    if (
                      exchangeEnabled &&
                      result.cashExchangeReference &&
                      draft.extra_discount === 0
                    )
                      result.exchangeReview = {
                        ...result.exchangeReview,
                        reviewOnly: false,
                        reference: result.cashExchangeReference,
                      };
                    return result;
                  },
                }
              : {}),
            async review(input) {
              const source = pendingExchange()?.exchangeReturn.id;
              const result = await refundRequest(
                source && !input.checkRequest
                  ? { ...input, pendingExchangeSource: source }
                  : input,
              );
              // A read-only refund check must still work during exchange recovery.
              if (input.checkRequest) return result;
              const id = result.id ?? input.id;
              if (pendingReturn(id)) return result;
              let pending;
              try {
                pending = readExchange();
                if (
                  pending &&
                  (!id ||
                    pending.exchangeReturn.id !== source ||
                    id === source ||
                    result.independentOfExchange !== true)
                )
                  throw Error("Check Sales history.");
              } catch {
                throw Object.assign(Error("Check exchange."), {
                  exchangeUnconfirmed: true,
                });
              }
              if (pending) {
                result.canPreviewExchange = false;
                result.canExchange = false;
              } else if (exchangeEnabled && result.canPreviewExchange)
                result.canExchange = true;
              return result;
            },
            finishWallet: (input) => refundRequest(input, true),
            record: recordReturn,
            pendingReturn,
            acknowledge,
          },
        }
      : {}),
    invoiceClient: documentClient(session.invoiceAccess, true),
    quotationClient: documentClient(session.quoteAccess, false),
    stockEntry:
      session.canAddStockItem === true
        ? {
            async options(cursor) {
              check();
              const response = await new Promise((resolve, reject) =>
                client.get(
                  {
                    url: "inventory-counts/quick-stock",
                    data: { fromSale: 1, ...cursor },
                    timeout: 12000,
                    quietStatuses: [403, 404, 409, 500],
                  },
                  resolve,
                  reject,
                ),
              );
              check();
              const info = response?.data;
              if (
                !info?.prices ||
                !info.options ||
                info.scope?.branchId !== session.branch ||
                info.scope.staffId !== session.user ||
                info.currency !== session.currency ||
                info.digits !== session.digits ||
                !info.scope.shopId
              )
                throw Error();
              return info;
            },
            async create(command) {
              check();
              const result = await post(
                "inventory-counts/quick-stock",
                command,
                command.id,
              );
              check();
              const row = result?.data;
              if (
                row?.branchId !== session.branch ||
                row.staffId !== session.user ||
                row.shopId !== command.scope.shopId ||
                !/^[a-f0-9]{24}$/.test(row.item?.id)
              )
                throw Error();
              return row.item.id;
            },
            async read(id) {
              const page = await fetchPage({ kind: "created", query: id });
              const item = page.catalog[0];
              if (item?.id !== id || item.weighed || page.catalog.length !== 1)
                throw Error();
              return item;
            },
          }
        : undefined,
    quickSale:
      session.quickSaleEnabled === true
        ? {
            async load(adding = false) {
              check();
              const response = await new Promise((resolve, reject) =>
                client.get(
                  {
                    url: "setting/getPaymentAll",
                    data: { quick_sale: 1 },
                    timeout: 10000,
                    quietStatuses: [403, 404, 409, 500],
                  },
                  resolve,
                  reject,
                ),
              );
              check();
              const config = response?.data;
              if (
                !config?.enabled ||
                config.branch !== session.branch ||
                config.money?.currencyCode !== session.currency ||
                config.money.currencyDigits !== session.digits ||
                !Array.isArray(config.methods) ||
                (!adding && !config.methods.length) ||
                journal.pending(true).length
              )
                throw Error();
              return config;
            },
            async line({ config, total, name, named }) {
              check();
              const entry = {
                nonce: crypto.randomUUID(),
                name,
                amount: total,
                currency: session.currency,
                digits: session.digits,
                tax: config.tax.id,
                rate: config.tax.value,
                saveNamed: config.saveNamed,
                named,
              };
              const bytes = new TextEncoder().encode(
                JSON.stringify([
                  "counter-line-v1",
                  session.branch,
                  session.user,
                  entry.nonce,
                  name,
                  total,
                  entry.currency,
                  entry.digits,
                  entry.tax,
                  entry.rate,
                  entry.saveNamed,
                  entry.named,
                ]),
              );
              const hash = new Uint8Array(
                await crypto.subtle.digest("SHA-256", bytes),
              );
              const id = Array.from(hash.slice(0, 12), (b) =>
                b.toString(16).padStart(2, "0"),
              ).join("");
              check();
              return { id, name, price: total, counterQuick: entry };
            },
            record({ config, total, name, method, sellerCode }) {
              check();
              if (
                !config.methods.includes(method) ||
                journal.pending(true).length
              )
                throw Error();
              const draft = {
                quick_sale: {
                  branch: config.branch,
                  currency: config.money.currencyCode,
                  digits: config.money.currencyDigits,
                  tax: config.tax.id,
                  name: config.name,
                  method: config.method,
                },
                items: [
                  {
                    item_id: config.id,
                    item_status: "instant",
                    item_name: name,
                    item_quantity: 1,
                    item_price_total: total,
                    sale_inline_item_price: total,
                    tax: config.tax.value,
                    tax_type: "inclusive",
                  },
                ],
                sale_process: "Add",
                date: new Date().toISOString(),
                salesperson_code: sellerCode,
                customer_name: t("lang_walk_in_customer", "Walk-in customer"),
                ...(method === "Cash" ? { cash_received: total } : {}),
              };
              return submit(draft, total, crypto.randomUUID(), {
                [method]: total,
              });
            },
          }
        : undefined,
    ...session,
    checkoutMismatch,
    scale: counterScale(session.scaleEnabled, window.electronAPI?.hardware),
    displayCheck: check,
    sellerClient,
    branchCountry: local.get("country_setting"),
    shop: /\bsandbox\b/i.test(session.shop)
      ? session.shop
      : session.shop + " · Sandbox",
    locale,
    t,
    browseReceipts: session.canPreview
      ? async ({ page, sort, number, customer, day, id, product, history }) => {
          verifyReceiptScope();
          const result = await new Promise((resolve, reject) =>
            client.get(
              {
                url: "sales",
                timeout: 20000,
                quietStatuses: [0, 403, 404, 500, 502, 503, 504],
                data: {
                  branch: session.branch,
                  receipt_picker: "true",
                  counter_copy: "true",
                  ...(session.registerId
                    ? { receipt_register: session.registerId }
                    : {}),
                  ...(product ? { receipt_item: product } : {}),
                  ...(id
                    ? {
                        receipt_id: id,
                        limit: 1,
                        ...(history ? { receipt_history: "true" } : {}),
                      }
                    : {
                        include_summary: "true",
                        page,
                        limit: 10,
                        sort,
                        sales_id: number,
                        customer_name: customer,
                        business_day: day,
                      }),
                },
              },
              resolve,
              (xhr) => reject(Object.assign(Error(), { status: xhr?.status })),
            ),
          );
          verifyReceiptScope();
          const data = result?.data;
          if (product && data?.receiptItemFiltered !== true) throw Error();
          if (
            !data?.receiptZone ||
            !Array.isArray(data.list) ||
            data.current_page !== (page || 1) ||
            !Number.isInteger(data.total) ||
            !Number.isInteger(data.total_pages)
          )
            throw Error();
          return data;
        }
      : undefined,
    savedPreview: session.canPreview
      ? (options) =>
          savedPreview({
            ...options,
            locale,
            reviewCorrection: (id) =>
              correction.reviewCorrection(
                id,
                options.saved.sale_number,
                options.total,
              ),
            saveCorrection: correction.saveCorrection,
            async readPayment() {
              return readTender(
                options.saved._id,
                options.saved.sale_number,
                options.total,
                "preview",
                options.credit,
              );
            },
          })
      : undefined,
    pendingPoints: session.pointsReview
      ? async () => {
          check();
          const result = await post("sales/keyboard-points-pending", {
            ...shift,
            expectedBranch: session.branch,
            expectedUser: session.user,
          });
          check();
          return result.pending;
        }
      : undefined,
    recoverPoints: session.pointsReview
      ? async (saleId) => {
          check();
          const result = await post("sales/keyboard-points-recovery", {
            saleId,
            ...shift,
            expectedBranch: session.branch,
            expectedUser: session.user,
          });
          check();
          return result.completed === true;
        }
      : undefined,
    allowDeferred: false,
    async creditMinimum(customer, total) {
      check();
      const result = await post("sales/keyboard-credit-minimum", {
        ...shift,
        customer,
        total,
        expectedBranch: session.branch,
        expectedUser: session.user,
        currency: session.currency,
        digits: session.digits,
      });
      check();
      return result.data.minimum;
    },
    ...(session.canReviewShift && session.registerId
      ? {
          canCollectCredit: session.canCollectCredit === true,
          async reviewBalance(number) {
            check();
            const response = await post("sales/keyboard-credit-review", {
              ...shift,
              number,
              expectedBranch: session.branch,
              expectedUser: session.user,
              currency: session.currency,
              digits: session.digits,
            }).catch((error) => {
              if (error.status === 409)
                throw Error(
                  t(
                    "lang_modern_return_load",
                    "Could not check this receipt. Open Sales history to review it.",
                  ),
                );
              throw error;
            });
            check();
            return response.data;
          },
          async settleBalance(
            { id, number, revision, total },
            request,
            allocation,
            amount,
            received,
          ) {
            check();
            const key = cashPrefix + id;
            if (allocation || amount !== total) throw Error();
            const verifyOnly =
              checkingCredit.has(request) || localStorage.getItem(key) !== null;
            if (!verifyOnly)
              localStorage.setItem(
                key,
                JSON.stringify({ number, total, received, source: "credit" }),
              );
            checkingCredit.add(request);
            try {
              if (!verifyOnly) {
                const { data } = await post(
                  "sales/keyboard-credit-cash",
                  {
                    ...shift,
                    id,
                    number,
                    revision,
                    total,
                    received,
                    expectedBranch: session.branch,
                    expectedUser: session.user,
                    currency: session.currency,
                    digits: session.digits,
                  },
                  request,
                );
                if (
                  data?.id !== id ||
                  data.number !== number ||
                  data.total !== total ||
                  (received !== undefined &&
                    (data.received !== received ||
                      data.change !== expectedChange(received, total)))
                )
                  throw Error();
              } else {
                // A retry only reads proof from the receipt and the receiving register.
                await cashRecovery.verify({ id, number, total, received });
              }
              cashRecovery.clear({ id });
              checkingCredit.delete(request);
              return {};
            } catch (error) {
              if (
                !verifyOnly &&
                error.response?.submission_outcome === "not_saved"
              ) {
                checkingCredit.delete(request);
                cashRecovery.clear({ id });
                throw Error(
                  t(
                    "lang_modern_return_load",
                    "Could not check this receipt. Open Sales history to review it.",
                  ),
                );
              }
              error.uncertain = true;
              throw error;
            }
          },
        }
      : {}),
    ...(session.canHold
      ? {
          hold(draft, total, key) {
            return submit(draft, total, key, null);
          },
          cashRecovery,
          async reviewCounts(info, quantities) {
            check();
            const result = await post("sales/keyboard-held-counts/" + info.id, {
              ...shift,
              expectedBranch: session.branch,
              expectedUser: session.user,
              currency: session.currency,
              digits: session.digits,
              revision: info.cashRevision,
              total: info.savedTotal ?? info.total,
              quantities,
            });
            check();
            const data = result?.data;
            if (
              data?.id !== info.id ||
              data.revision !== info.cashRevision ||
              !(data.total > 0) ||
              data.lines?.length !== info.items.length ||
              data.lines.some(
                (line, i) =>
                  line.item_quantity !== quantities[i] ||
                  !Number.isFinite(line.total_amount),
              )
            )
              throw Error();
            return {
              ...info,
              pricing: true,
              savedTotal: info.savedTotal ?? info.total,
              total: data.total,
              quantities,
              items: info.items.map((line, i) => ({
                ...line,
                ...data.lines[i],
              })),
            };
          },
          async settleHold({
            id,
            number,
            cashRevision,
            total,
            received,
            quantities,
          }) {
            check();
            const key = cashPrefix + id;
            if (!cashRevision || localStorage.getItem(key) !== null)
              throw Error();
            localStorage.setItem(
              key,
              JSON.stringify({ number, total, received }),
            );
            try {
              const result = await post("sales/keyboard-held-cash/" + id, {
                ...shift,
                expectedBranch: session.branch,
                expectedUser: session.user,
                currency: session.currency,
                digits: session.digits,
                revision: cashRevision,
                total,
                received,
                quantities,
              });
              check();
              if (
                result?.data?._id !== id ||
                !result.data.sale_number ||
                (received !== undefined &&
                  (result.data.cash_received !== received ||
                    result.data.change_due !== expectedChange(received, total)))
              )
                throw Error();
              localStorage.removeItem(key);
              return result.data;
            } catch (error) {
              if (error.status === 409 || error.status === 403)
                localStorage.removeItem(key);
              throw error;
            }
          },
          async previewHold(id) {
            check();
            const response = await new Promise((resolve, reject) =>
              client.get(
                {
                  url: "sales/getLatestSales",
                  data: {
                    type: "hold",
                    holdId: id,
                    expectedBranch: session.branch,
                    ...(session.salesTeamEnabled === true
                      ? { seller: "1" }
                      : {}),
                  },
                  timeout: 15000,
                },
                resolve,
                () => reject(Error(t("lang_desktop_retry", "Try again"))),
              ),
            );
            check();
            const [sale] =
              response?.data === 0 ? [] : JSON.parse(response.data);
            if (
              sale?.sales_document_id !== id ||
              sale.sale_process !== "Hold" ||
              !Array.isArray(sale.items) ||
              sale.items.some(
                (item) =>
                  !item.item_name || !Number.isFinite(item.item_quantity),
              )
            ) {
              throw Error("Invalid parked sale");
            }
            return {
              id,
              number: sale.sales_id,
              customer: historyCustomer(sale, t),
              salesperson:
                session.salesTeamEnabled === true &&
                typeof sale.seller_name === "string"
                  ? sale.seller_name.trim()
                  : "",
              editCounts: sale.cashReview?.editCounts === true,
              cashRevision:
                sale.items.length > 0 &&
                sale.cashReview?.currency === session.currency &&
                sale.cashReview.digits === session.digits
                  ? sale.cashReview.revision
                  : null,
              currencyCode: sale.currencyCode,
              currencyDigits: sale.currencyDigits,
              items: sale.items,
              total: sale.total_amount,
              orderDiscount: sale.order_discount,
              parkedAt: sale.parked_at,
              note:
                typeof sale.sale_note === "string" ? sale.sale_note.trim() : "",
            };
          },
          async parked(search = "", before = "") {
            check();
            const response = await new Promise((resolve, reject) =>
              client.get(
                {
                  url: "sales/getLatestSales",
                  data: {
                    type: "hold",
                    search,
                    before,
                    expectedBranch: session.branch,
                  },
                  timeout: 15000,
                },
                resolve,
                () => reject(Error(t("lang_desktop_retry", "Try again"))),
              ),
            );
            check();
            const entries =
              response?.data === 0 ? [] : JSON.parse(response.data);
            if (!Array.isArray(entries)) throw Error("Invalid parked sales");
            const rows = entries.filter(
              (row) =>
                row.sale_process === "Hold" &&
                /^[a-f0-9]{24}$/i.test(row.sales_document_id),
            );
            const next = response.nextBefore;
            if (
              next &&
              (next !== rows.at(-1)?.sales_document_id ||
                (before && next >= before))
            )
              throw Error("Invalid parked page");
            return { rows, next };
          },
          resumeClassic(id) {
            check();
            location.assign(
              "dashboard.html#/sales/" + encodeURIComponent(id) + "/hold",
            );
          },
        }
      : {}),
    ...(session.canFind && session.canReadAccount === true
      ? {
          async readPreviousDue(customer_id) {
            check();
            const response = await new Promise((resolve, reject) =>
              client.get(
                {
                  url: "customers/transactionDetails",
                  data: {
                    history: "checkout",
                    customer_id,
                    branch: [session.branch],
                  },
                  timeout: 10000,
                  quietStatuses: [403, 408, 409, 500, 502, 503, 504],
                },
                resolve,
                (xhr) => {
                  const status = xhr?.status || 0;
                  reject(
                    Object.assign(Error("Account unavailable"), {
                      status,
                      retryable: !status || status === 408 || status >= 500,
                    }),
                  );
                },
              ),
            );
            check();
            const data = response?.data;
            if (
              response?.type !== "success" ||
              data?.currencyCode !== session.currency ||
              data.currencyDigits !== session.digits ||
              !Number.isFinite(data.pending) ||
              !Number.isFinite(data.wallet) ||
              data.pending < 0
            )
              throw Error("Account unavailable");
            // Informational only. This lookup never authorizes a payment.
            return data.pending + Math.max(0, -data.wallet);
          },
        }
      : {}),
    ...(session.canFind
      ? {
          async findCustomers(query, page = 1) {
            check();
            const response = await new Promise((resolve, reject) =>
              client.get(
                {
                  url: "customers/getCustomersAjaxList",
                  data: {
                    query,
                    page,
                    picker: "1",
                    expectedBranch: session.branch,
                    limit: 12,
                  },
                  timeout: 15000,
                },
                resolve,
                () => reject(Error(t("lang_desktop_retry", "Try again"))),
              ),
            );
            check();
            return {
              matches: response.suggestions,
              more: response.more === true,
            };
          },
        }
      : {}),
    ...(session.canCreate
      ? {
          customerFields: session.customerFields ?? [
            "phone",
            "email",
            "address",
          ],
          async createCustomer(data, fields) {
            check();
            const result = await post("customers", {
              ...data,
              checkout_form: { branch: session.branch, fields },
            });
            const id = result?.data?._id || result?.data?.id;
            if (
              !id ||
              !result.data?.name ||
              owner().branch !== session.branch ||
              owner().user !== session.user
            )
              throw Object.assign(
                Error("Check the customer list before trying again."),
                { uncertain: true },
              );
            return { id, name: result.data.name };
          },
        }
      : {}),
    ...(session.canReviewShift && session.registerId
      ? {
          openRegister() {
            check();
            // One-use navigation context, scoped to this tab and open shift.
            // Storage denial must not prevent access to the shared count.
            try {
              sessionStorage.setItem(
                "posnic.register.fromSale.v1",
                JSON.stringify({
                  branch: session.branch,
                  user: session.user,
                  shift: session.registerId,
                  at: Date.now(),
                }),
              );
            } catch {}
            location.assign("dashboard.html#/registers");
          },
          async readShift() {
            check();
            const view = await catalogue({
              kind: "register-summary",
              expectedUser: session.user,
              expectedBranch: session.branch,
            });
            check();
            if (
              view.registerId !== session.registerId ||
              view.registerName !== session.registerName ||
              view.user !== session.user ||
              view.branch !== session.branch ||
              view.currency !== session.currency ||
              view.digits !== session.digits
            )
              throw Error("Session changed");
            return view;
          },
        }
      : {}),
    ...(session.saleGuidesAvailable === true && {
      async loadSaleGuides(availability = false) {
        check();
        const result = await new Promise((resolve, reject) =>
          client.get(
            {
              url: "sales/keyboard-preview",
              timeout: 2500,
              quietStatuses: [403, 404, 409, 500, 502, 503],
              data: {
                kind: "sale-guides",
                availability,
                locale,
                register_id,
                fallback: languagePacks(locale).find(
                  (code) =>
                    code !== locale && /^[a-z]{2,3}(-[A-Z]{2})?$/.test(code),
                ),
                expectedUser: session.user,
                expectedBranch: session.branch,
              },
            },
            resolve,
            reject,
          ),
        );
        check();
        if (result.branch !== session.branch || result.user !== session.user)
          throw Error();
        if (availability) return result.available === true;
        if (!Array.isArray(result.guides)) throw Error();
        return result.guides;
      },
    }),
    ...(session.basketDetailsAvailable === true && {
      async loadBasketFields() {
        check();
        const response = await new Promise((resolve, reject) =>
          client.get(
            {
              url: "sales/keyboard-preview",
              timeout: 2500,
              quietStatuses: [403, 404, 409, 500, 502, 503],
              data: {
                kind: "basket-details",
                register_id,
                expectedUser: session.user,
                expectedBranch: session.branch,
              },
            },
            resolve,
            reject,
          ),
        );
        check();
        return response.branch === session.branch &&
          response.user === session.user
          ? response.fields
          : [];
      },
    }),
    async loadDenominations() {
      check();
      const result = await new Promise((resolve, reject) =>
        client.get(
          {
            url: "setting/getDenomAll",
            timeout: 10000,
          },
          resolve,
          reject,
        ),
      );
      check();
      if (!Array.isArray(result.data)) throw Error("Missing denomination list");
      return result.data.length
        ? result.data.map((row) => row.denom_value)
        : client.currencyDenominations(session.currencySymbol);
    },
    customers: [],
    bindings,
    classic: () => location.assign("dashboard.html#/sales/new"),
    // Search fields and exact numeric matching apply even when every tile fits.
    async products(query) {
      const result = await fetchPage({
        kind: "search",
        query,
        suggest: "true",
      });
      return {
        items: result.catalog,
        truncated: result.truncated,
        suggested: result.suggested === true,
      };
    },
    // Even a single page needs new prices after a checkout correction.
    firstPage: {
      products: session.catalog,
      offset: 0,
      next: session.next ?? null,
    },
    async loadTiles(offset) {
      const page = await fetchPage({ offset });
      return {
        products: page.catalog,
        offset: page.offset,
        previous: page.previous,
        next: page.next ?? null,
      };
    },
    // A label can be reassigned or shared after this till opens.
    lookupFirst: (query) =>
      fetchPage({ kind: "barcode", query, firstUnit: "true" }),
    lookup: async (query) =>
      (await fetchPage({ kind: "barcode", query })).catalog,
    preview(draft) {
      check();
      return post("sales/keyboard-preview", {
        ...draft,
        ...shift,
        counter_money: { currency: session.currency, digits: session.digits },
      });
    },
    authorizeCheckoutDiscount:
      session.checkoutApproval === true ? authorizeCheckoutDiscount : undefined,
    async pay(
      draft,
      total,
      key,
      lines,
      approval,
      merchandise,
      wallet,
      credit,
      allocation,
    ) {
      check();
      if (wallet) {
        const reviewed = walletPayment(
          draft,
          total,
          wallet,
          session.currency,
          session.digits,
        );
        if (!reviewed || credit || allocation || merchandise !== total)
          throw Error(t("lang_wallet_check_again", "Check wallet again"));
        return submit(reviewed.draft, total, key, reviewed.payments, approval);
      }
      if (credit && (allocation || !draft.customer_id || total !== merchandise))
        throw Error("Use Classic for this payment.");
      if (credit) {
        const paid = credit.cash;
        return submit(
          {
            ...draft,
            counter_credit: true,
            partial_check: paid > 0,
            partial_balance: paid,
            unpaid: paid === 0,
          },
          total,
          key,
          paid ? { Cash: paid } : {},
          approval,
        );
      }
      // Coupon review compares merchandise. Only the tender includes a collected tip.
      return submit(
        draft,
        merchandise ?? total,
        key,
        allocation || { Cash: total },
        approval,
      );
    },
  });
  if (location.hash === "#return")
    root.querySelector("#find-return:enabled")?.click();
}
start(window.PosnicPro).catch((error) => {
  document.querySelector("#notice").textContent = error.message;
});
