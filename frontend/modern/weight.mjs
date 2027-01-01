import { fitsStock } from "./units.mjs";
// Measurements arrive in kg. Bill in the catalog unit without rounding away stock.
const factors = new Map([
  ["kg", 1],
  ["kgs", 1],
  ["kilogram", 1],
  ["kilograms", 1],
  ["g", 1000],
  ["gm", 1000],
  ["gram", 1000],
  ["grams", 1000],
  ["tonne", 0.001],
  ["tonnes", 0.001],
]);
export function decimalValue(text, locale, digits) {
  const format = new Intl.NumberFormat(locale, { useGrouping: false });
  const separator = format
    .formatToParts(1.1)
    .find((part) => part.type === "decimal").value;
  let raw = text.trim().replace(separator, ".");
  // Some runtimes choose Latin digits for generic Arabic even when the
  // operator's keyboard produces Arabic-Indic or Persian digits.
  if (/^(ar|fa|ur)(-|$)/i.test(format.resolvedOptions().locale)) {
    raw = raw
      .replace("٫", ".")
      .replace(/[٠-٩۰-۹]/g, (digit) => String(digit.charCodeAt(0) & 15));
  }
  for (let n = 0; n <= 9; n++)
    raw = raw.replaceAll(format.format(n), String(n));
  if (!/^\d+(?:\.\d+)?$/.test(raw) || (raw.split(".")[1]?.length || 0) > digits)
    return NaN;
  return Number(raw);
}
// Match keyboard.mjs even when the keyboard's digits differ from the
// outlet's default numbering system. Unicode decimal sets run from 0 to 9
// in order, with some sets adjacent. Leave barcode and money input alone.
const decimalDigit = /\p{Nd}/u;
export function quantityValue(text, locale) {
  const normalized = text.replace(/\p{Nd}/gu, (digit) => {
    if (digit <= "9") return digit;
    const point = digit.codePointAt(0);
    let start = point;
    while (decimalDigit.test(String.fromCodePoint(start - 1))) start--;
    return String((point - start) % 10);
  });
  return decimalValue(normalized.replace("٫", "."), locale, 3);
}

export function toQuantity(kg, unit, whole, t = (_, text) => text) {
  const factor = factors.get(unit.trim().toLowerCase());
  if (!factor)
    throw Error(
      t(
        "lang_set_a_weight_unit_kg_g_or_tonnes_for_this",
        "Set a weight unit (kg, g or tonnes) for this product.",
      ),
    );
  if (!(kg > 0 && kg <= 100000) || kg !== Number(kg.toFixed(3)))
    throw Error(
      t(
        "lang_invoice_qty_invalid",
        "Enter a positive quantity with up to 3 decimal places.",
      ),
    );
  const value = kg * factor;
  const qty = Number(value.toFixed(3));
  if (qty <= 0 || qty > 100000 || Math.abs(qty - value) > 1e-7)
    throw Error(
      t("lang_enter_a_valid_quantity", "Enter a valid quantity.") +
        " · " +
        unit,
    );
  if (whole && !Number.isInteger(qty))
    throw Error(
      t("lang_quantity_whole_unit", "This unit needs a whole number."),
    );
  return qty;
}

export function mountWeight(
  root,
  {
    on,
    signal,
    scale,
    locale,
    digits,
    money,
    price,
    remaining,
    t = (_, text) => text,
  },
) {
  const dialog = document.createElement("dialog");
  dialog.id = "weigh";
  dialog.setAttribute("aria-labelledby", "weight-title weight-name");
  dialog.innerHTML = `<h2 id="weight-title">Weigh product</h2>
        <p id="weight-name"></p>
        <div class="weight-source">
          <button id="manual" aria-pressed="true">Manual</button>
          <button id="scale" aria-pressed="false">Scale</button>
        </div>
        <label for="requested">Requested amount (optional)</label>
        <input dir="ltr" id="requested" inputmode="decimal" autocomplete="off" aria-describedby="weight-target">
        <div id="weight-target"></div>
        <label for="measured">Measured weight (kg)</label>
        <input dir="ltr" id="measured" inputmode="decimal" autocomplete="off" aria-describedby="weight-feedback">
        <div id="weight-feedback" aria-live="polite"></div>
        <button id="retry-weight" hidden>Retry price</button>
        <div class="total"><span id="weight-line"></span> <strong id="weight-total"></strong></div>
        <footer><button id="cancel-weight">Cancel</button>
        <button class="primary" id="set-weight" disabled>Add to sale</button></footer>`;
  root.append(dialog);
  const get = (id) => dialog.querySelector("#" + id);
  const amount = get("requested"),
    input = get("measured"),
    apply = get("set-weight");
  const feedback = get("weight-feedback"),
    total = get("weight-total"),
    target = get("weight-target");
  const number = new Intl.NumberFormat(locale, {
    maximumFractionDigits: 3,
    useGrouping: false,
  });
  const hasScale = !!scale?.isAvailable();
  const manual = t("lang_manual", "Manual"),
    stable = t("lang_stable_scale_weight", "Stable scale weight");
  const title = t("lang_weight", "Weight");
  get("manual").textContent = manual;
  get("scale").textContent = t("lang_desktop_scales", "Weighing scale");
  get("scale").title = stable;
  get("scale").disabled = !hasScale;
  dialog.querySelector(".weight-source").hidden = !hasScale;
  dialog.querySelector("[for=requested]").textContent =
    t("lang_weigh_for_a_requested_amount", "Weigh for a requested amount") +
    " · " +
    t("lang_optional_2", "Optional");
  dialog.querySelector("[for=measured]").textContent = t(
    "lang_measured_weight_kg",
    "Measured weight (kg)",
  );
  get("retry-weight").textContent = t("lang_retry", "Retry");
  get("cancel-weight").textContent = t("lang_cancel", "Cancel");
  get("weight-line").textContent = t("lang_line_total", "Line total");
  function release(state) {
    try {
      state.unsubscribe?.();
    } catch {
      /* An offline bridge must not trap the cashier. */
    }
    state.unsubscribe = null;
  }
  let current;
  function stop() {
    const state = current;
    if (!state) return;
    current = null;
    clearTimeout(state.delay);
    clearTimeout(state.expire);
    release(state);
    state.resolve(state.result);
  }
  function cancel() {
    if (dialog.open) dialog.close();
    stop();
  }
  function updateTarget(state, requested) {
    if (state.rate > 0)
      target.textContent =
        title + " ≈ " + number.format(requested / state.rate) + " kg";
  }
  function forgetEnter() {
    if (current) current.enterUntil = 0;
  }
  function check() {
    const state = current;
    if (!state) return;
    const revision = ++state.revision;
    forgetEnter();
    state.pricing = false;
    state.startPrice = null;
    clearTimeout(state.delay);
    apply.disabled = true;
    get("retry-weight").hidden = true;
    apply.textContent = state.edit
      ? t("lang_updatebtn_title", "Update")
      : state.addLabel;
    total.textContent = "—";
    feedback.textContent = target.textContent = "";
    const requested = amount.value.trim()
      ? decimalValue(amount.value, locale, digits)
      : null;
    if (requested !== null) {
      if (!(requested > 0 && requested <= 1e9)) {
        feedback.textContent = t(
          "lang_enter_a_valid_amount",
          "Enter a valid amount.",
        );
        return;
      }
      if (!state.rateRequested && state.sample > 0) {
        // One estimate only when the cashier requests an amount.
        // Always price the actual reading separately.
        state.rateRequested = true;
        state
          .quote(state.item, state.sample)
          .then((value) => {
            if (current !== state) return;
            state.rate = (value * state.factor) / state.sample;
            // An estimate must never restart the actual weight quote.
            const latest = decimalValue(amount.value, locale, digits);
            if (latest > 0 && latest <= 1e9) updateTarget(state, latest);
          })
          .catch(() => {
            if (current === state) state.rateRequested = false;
          });
      }
      updateTarget(state, requested);
    }
    if (state.auto && !state.fresh) {
      feedback.textContent = t("lang_waiting", "Waiting") + " · " + stable;
      return;
    }
    if (!input.value) return;
    let quantity;
    try {
      const kg = state.auto
        ? state.reading
        : quantityValue(input.value, locale);
      quantity = toQuantity(kg, state.item.selectedUnit, state.item.whole, t);
      if (
        quantity > state.before &&
        !fitsStock(
          quantity - state.before,
          state.item.factor || 1,
          state.stock(state.item),
          state.before,
        )
      )
        throw Error(
          t(
            "lang_measured_weight_exceeds_available_stock",
            "Measured weight exceeds available stock.",
          ),
        );
    } catch (error) {
      feedback.textContent = error.message;
      return;
    }
    feedback.textContent = t("lang_item_price_calculating", "Checking price…");
    state.pricing = true;
    state.startPrice = async () => {
      state.startPrice = null;
      try {
        const value = await state.quote(state.item, quantity);
        if (current !== state || state.revision !== revision) return;
        if (!(value > 0 && Number.isFinite(value)))
          throw Error("Check the selling price.");
        total.textContent = money(value);
        const mismatch =
          requested !== null && money(requested) !== money(value);
        feedback.textContent = mismatch
          ? t("lang_requested", "Requested") +
            " " +
            money(requested) +
            " · " +
            t("lang_confirm_actual_amount", "Confirm actual amount")
          : state.auto
            ? stable
            : "";
        if (mismatch)
          apply.textContent = t("lang_accept", "Accept") + " " + money(value);
        state.mismatch = mismatch;
        state.quantity = quantity;
        state.pricing = false;
        apply.disabled = false;
        if (
          performance.now() < state.enterUntil &&
          document.activeElement === input &&
          dialog.open &&
          !document.hidden
        )
          acceptWeight();
      } catch (error) {
        if (current !== state || state.revision !== revision) return;
        state.pricing = false;
        forgetEnter();
        feedback.textContent = error.message;
        get("retry-weight").hidden = false;
      }
    };
    state.delay = setTimeout(state.startPrice, 180);
  }
  function source(auto) {
    const state = current;
    if (!state || (auto && !hasScale) || state.auto === auto) return;
    state.auto = auto;
    const epoch = ++state.epoch;
    release(state);
    clearTimeout(state.expire);
    state.fresh = false;
    input.readOnly = auto;
    input.value = "";
    get("manual").setAttribute("aria-pressed", String(!auto));
    get("scale").setAttribute("aria-pressed", String(auto));
    check();
    if (!auto) {
      input.focus();
      return;
    }
    input.focus();
    const reading = (value, lifetime = 2500) => {
      lifetime = Math.min(2500, lifetime);
      if (current !== state || state.epoch !== epoch) return;
      const same = state.fresh && state.reading === value;
      state.reading = value;
      state.fresh = Number.isFinite(value) && value > 0 && lifetime > 0;
      clearTimeout(state.expire);
      if (state.fresh) {
        state.until = performance.now() + lifetime;
        state.expire = setTimeout(() => {
          if (current !== state || state.epoch !== epoch) return;
          state.fresh = false;
          input.value = "";
          check();
        }, lifetime);
      }
      if (same) return;
      input.value = state.fresh ? number.format(value) : "";
      check();
    };
    try {
      state.unsubscribe = scale.startMonitoring(reading, { stableOnly: true });
    } catch {
      source(false);
      feedback.textContent =
        t("lang_desktop_scales", "Weighing scale") +
        " · " +
        t("lang_unavailable", "Unavailable");
    }
  }
  on(get("retry-weight"), "click", () => {
    input.focus();
    check();
  });
  on(get("manual"), "click", () => source(false));
  on(get("scale"), "click", () => source(true));
  on(input, "input", check);
  on(amount, "input", check);
  function acceptWeight() {
    forgetEnter();
    if (current.mismatch) apply.focus();
    else apply.click();
  }
  on(input, "blur", forgetEnter);
  on(window, "blur", forgetEnter);
  on(document, "visibilitychange", forgetEnter);
  on(input, "keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing) return;
    e.preventDefault();
    if (e.repeat || !current) return;
    if (!apply.disabled) return acceptWeight();
    if (!current.pricing) return;
    // Flush the typing delay once. A slow reply must not add an item unexpectedly.
    current.enterUntil = performance.now() + 2500;
    if (current.startPrice) {
      clearTimeout(current.delay);
      current.startPrice();
    }
  });
  on(apply, "keydown", (event) => {
    if (event.repeat && (event.key === "Enter" || event.key === " "))
      event.preventDefault();
  });
  on(apply, "click", () => {
    if (!current || apply.disabled || !dialog.open) return;
    if (
      current.auto &&
      (!current.fresh || performance.now() >= current.until)
    ) {
      current.fresh = false;
      input.value = "";
      check();
      return;
    }
    current.result = current.quantity;
    cancel();
  });
  on(get("cancel-weight"), "click", cancel);
  on(dialog, "cancel", (event) => {
    event.preventDefault();
    cancel();
  });
  on(dialog, "close", () => {
    if (!dialog.open) stop();
  });
  on(window, "pagehide", cancel);
  on(document, "visibilitychange", () => {
    if (document.hidden && current?.auto) cancel();
  });
  signal.addEventListener("abort", cancel, { once: true });
  return (
    item,
    before = 0,
    {
      stock = remaining,
      quote = price,
      addLabel = t("lang_add_to_sale", "Add to sale"),
    } = {},
  ) =>
    new Promise((resolve) => {
      if (current || signal.aborted) return resolve();
      const state = (current = {
        item,
        before,
        stock,
        quote,
        addLabel,
        edit: before > 0,
        resolve,
        revision: 0,
        epoch: 0,
      });
      const unit = item.selectedUnit;
      get("weight-title").textContent = before
        ? t("lang_exchange_weight", "Edit weight")
        : title;
      get("weight-name").textContent =
        item.name + " · " + money(item.price) + " / " + unit;
      amount.value = "";
      dialog.showModal();
      source(hasScale && !before);
      const factor = factors.get(unit.trim().toLowerCase());
      if (!factor) {
        feedback.textContent = t(
          "lang_set_a_weight_unit_kg_g_or_tonnes_for_this",
          "Set a weight unit (kg, g or tonnes) for this product.",
        );
        return;
      }
      if (before) {
        input.value = number.format(before / factor);
        input.select();
        check();
      }
      state.factor = factor;
      const available = stock(item) / (item.factor || 1) + before;
      state.sample = Math.min(1, Math.floor((available + 1e-10) * 1000) / 1000);
    });
}
