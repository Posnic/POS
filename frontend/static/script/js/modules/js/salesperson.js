// Shared by Classic and Modern. The sale API validates the selection again.
(function (host) {
  host.salespersonPicker = function (mount, client, previous, focusItems, translate, view) {
    const t = typeof translate === "function" ? translate :
      (key, text) => host.PosnicPro?.i18n?.t?.(key, text) || text;
    let generation = 0,
      pending = true,
      queuedBadge,
      mode,
      selected,
      people = [],
      invalid = false;
    const input = document.createElement("input");
    input.placeholder = "Scan badge or type code";
    input.setAttribute("aria-label", input.placeholder);
    if (!view) input.className = "form-control";
    input.autocomplete = "off";
    const message = document.createElement("small");
    message.setAttribute("role", "status");
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "seller-trigger";
    trigger.setAttribute("aria-haspopup", "dialog");
    trigger.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M9 3h6v4H9zM8 18c0-4 8-4 8 0"/><circle cx="12" cy="12" r="2"/></svg><span aria-live="polite"><lang class="lang_seller">Seller</lang></span>';
    const caption = trigger.querySelector("span");
    if (view) caption.textContent = t("lang_seller", "Seller");
    const picker = document.createElement("dialog");
    picker.className = "seller-picker";
    picker.setAttribute("aria-label", "Salesperson");
    picker.innerHTML = '<header><strong><lang class="lang_salesperson">Salesperson</lang></strong><button type="button" aria-label="Close salesperson selector" data-t-aria-label="lang_close_salesperson_selector">×</button></header><p><lang class="lang_scan_a_badge_in_item_search_or_enter_a_cod">Scan a badge in item search or enter a code below.</lang></p>';
    const clear = document.createElement("button");
    clear.type = "button";
    clear.className = "seller-clear";
    clear.textContent = "Leave unassigned";
    clear.hidden = true;
    clear.onclick = () => {
      selectPerson(null);
      close();
      focusItems?.();
    };
    function choose(person) {
      if (pending || !mode || !picker.open) return;
      input.value = "";
      selectPerson(person);
      close();
      focusItems?.();
    }
    // Classic keeps its native control. Modern supplies the roster view only.
    function classicRoster() {
      const select = document.createElement("select");
      select.className = "form-control";
      select.setAttribute("aria-label", "Salesperson");
      const entry = document.createElement("div");
      const applyCode = document.createElement("button");
      applyCode.type = "button";
      applyCode.textContent = "Apply";
      applyCode.onclick = () => scan(input.value);
      entry.append(input, applyCode);
      picker.append(entry, select, message, clear);
      select.add(new Option("Loading salespeople…", ""));
      select.setAttribute("title", "Salesperson");
      select.onchange = () => choose(people.find((x) => x.code === select.value));
      input.onkeydown = (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          e.stopPropagation();
          scan(input.value);
        }
      };
      return {
        set selected(person) { select.value = person?.code || ""; },
        set disabled(value) { select.disabled = value; },
        load() {
          select.replaceChildren(
            new Option(
              mode === "required"
                ? "Choose salesperson"
                : "Salesperson · Unassigned",
              "",
            ),
          );
          people.forEach((p) =>
            select.add(
              new Option(
                p.name +
                  " · " +
                  p.code +
                  (p.self ? " (Me)" : "") +
                  (p.scheduled ? " · Scheduled" : ""),
                p.code,
              ),
            ),
          );
        },
      };
    }
    // Only an explicit scan in this dialog can be cancelled by dismissing it.
    // An item-field badge remains authoritative even if checkout opens the dialog.
    let dialogScan;
    function scanInDialog(code) {
      scan(code);
      if (pending && mode) dialogScan = generation;
    }
    const control = view
      ? view({ picker, input, message, clear, choose, scan: scanInDialog, t })
      : classicRoster();
    control.disabled = true;
    const close = () => {
      if (!picker.open) return;
      if (view && pending && dialogScan === generation) {
        generation++;
        pending = false;
        control.disabled = false;
        if (invalid) error(t("lang_choose_seller", "Choose salesperson"));
        else apply(selected);
      }
      input.value = "";
      control.close?.();
      picker.close();
    };
    picker.querySelector("button").onclick = close;
    if (view) picker.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !event.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        input.value = "";
        close();
      }
    });
    picker.onclick = (e) => {
      if (e.target !== picker) return;
      const r = picker.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close();
    };
    picker.oncancel = (event) => {
      event.preventDefault();
      close();
    };
    function openPicker() {
      if (!mount.isConnected || mount.hidden) return;
      if (!picker.open) picker.showModal();
      if (view) {
        control.open();
        input.focus();
        return;
      }
      const r = trigger.getBoundingClientRect();
      picker.style.left = Math.max(8, Math.min(innerWidth - picker.offsetWidth - 8, r.right - picker.offsetWidth)) + "px";
      picker.style.top = Math.max(8, r.bottom + 8 + picker.offsetHeight < innerHeight ? r.bottom + 8 : r.top - picker.offsetHeight - 8) + "px";
      input.focus();
    }
    trigger.onclick = openPicker;
    mount.replaceChildren(trigger, picker);
    mount.hidden = false;
    function clearPrompt() {
      delete trigger.dataset.tTitle;
      delete trigger.dataset.enTitle;
    }
    function apply(p) {
      selected = p;
      const required = mode === "required" ? " *" : "";
      caption.textContent = p?.name || t("lang_seller", "Seller") + required;
      if (!view && !p) {
        // Translate only the role. A later locale change must never restore
        // an old caption or tooltip over an assigned name and badge.
        const role = document.createElement("lang");
        role.className = "lang_seller";
        role.textContent = "Seller";
        caption.replaceChildren(role, required);
        trigger.title = "Name, code or badge";
        trigger.dataset.tTitle = "lang_seller_query";
        host.PosnicPro?.i18n?.apply?.(trigger);
      } else {
        clearPrompt();
        trigger.title = p ? p.name + " · " + p.code : t("lang_seller_query", "Name, code or badge");
      }
      if (p) {
        const badge = document.createElement("small");
        badge.textContent = p.code;
        caption.append(badge);
      }
      clear.hidden = !p || mode === "required";
      trigger.classList.toggle("assigned", !!p);
      trigger.classList.remove("invalid");
      control.selected = p;
      invalid = false;
      message.textContent = "";
    }
    function selectPerson(p) {
      // Picking the current name must not replace a scanned badge with a code.
      if (selected?.badge && p && selected.id === p.id && !p.badge) {
        apply(selected);
        return;
      }
      if (
        selected &&
        selected.code !== p?.code &&
        !host.confirm(
          t("lang_seller_replace", "Replace {previous} with {next}?").replace(
            /\{(previous|next)\}/g,
            (_, field) => {
              const name = field === "previous" ? selected.name : p?.name || t("lang_seller_none", "Unassigned");
              return view ? "\u2068" + name + "\u2069" : name;
            },
          ),
        )
      ) {
        apply(selected);
        return;
      }
      apply(p);
    }
    function reset() {
      close();
      queuedBadge = null;
      generation++;
      input.value = "";
      pending = !mode;
      apply(mode === "self" ? people.find((p) => p.self) : null);
    }
    function error(text) {
      pending = false;
      invalid = true;
      clear.hidden = !mode || mode === "required";
      caption.textContent = t("lang_seller_check", "Check seller");
      clearPrompt();
      trigger.title = text;
      trigger.classList.remove("assigned");
      trigger.classList.add("invalid");
      message.textContent = text;
      control.selected = null;
      selected = null;
    }
    function scan(code) {
      code = String(code || "").trim();
      if (!mount.contains(trigger)) return;
      if (!code) {
        message.textContent = "Enter a code or choose a salesperson.";
        input.focus();
        return;
      }
      if (!mode) {
        if (invalid) {
          openPicker();
          return;
        }
        queuedBadge = code;
        caption.textContent = t("lang_checking", "Checking...");
        message.textContent = t("lang_checking", "Checking...");
        return;
      }
      const id = ++generation;
      pending = true;
      clear.hidden = true;
      caption.textContent = t("lang_checking", "Checking...");
      trigger.classList.remove("assigned", "invalid");
      control.disabled = true;
      input.value = "";
      message.textContent = t("lang_checking", "Checking...");
      const reject = () => {
        if (id === generation) {
          control.disabled = false;
          if (!mount.contains(trigger)) return;
          error(t("lang_seller_invalid", "Unknown or inactive seller. Choose again."));
          // A simultaneous product choice must keep its focus. The invalid
          // selection still blocks checkout until corrected through valid().
          if (!control.reportBadgeError?.(message.textContent)) openPicker();
        }
      };
      client.post(
        { url: "sales-team/resolve", data: JSON.stringify({ code }) },
        function (res) {
          if (id !== generation || !mount.contains(trigger)) return;
          const p = people.find((x) => x.id === res.data?.id);
          if (!p) return reject();
          control.disabled = false;
          pending = false;
          selectPerson({
            ...p,
            badge: res.data.via === "badge" ? code : undefined,
          });
          close();
          focusItems?.();
        },
        reject,
      );
    }
    input.autofocus = true;
    client.get(
      { url: "sales-team/lookup", data: {} },
      function (res) {
        if (!mount.contains(trigger)) return;
        if (!res.data?.people) return error(t("lang_seller_unavailable", "Sales Team unavailable. Reload the sale."));
        ({ people, mode } = res.data);
        const browsing = view && picker.open;
        control.load(people, mode);
        control.disabled = false;
        const earlyScan = queuedBadge;
        reset();
        if (previous) {
          const prior = people.find((p) => p.id === previous.id);
          apply(prior);
          if (previous.id && !prior)
            error(t("lang_seller_inactive", "Previous salesperson is inactive. Choose again."));
        }
        if (earlyScan) scan(earlyScan);
        else if (browsing) openPicker();
      },
      () => error(t("lang_seller_unavailable", "Sales Team unavailable. Reload the sale.")),
    );
    function valid() {
      if (
        !pending &&
        !invalid &&
        !input.value.trim() &&
        (mode !== "required" || selected)
      )
        return true;
      message.textContent = pending
        ? t("lang_checking", "Checking...")
        : t("lang_choose_a_valid_salesperson_before_payment", "Choose a valid salesperson before payment.");
      openPicker();
      return false;
    }
    return {
      reset() {
        previous = null;
        reset();
        control.disabled = !mode;
      },
      scan,
      valid,
      value: () =>
        pending || invalid || input.value.trim()
          ? "!invalid"
          : selected?.badge || selected?.code || "",
      label: () => selected?.name || t("lang_seller_none", "Unassigned"),
    };
  };
})(window);
