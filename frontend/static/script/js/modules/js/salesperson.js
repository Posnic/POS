// Shared by Classic and Modern. The sale API validates the selection again.
(function (host) {
  host.salespersonPicker = function (mount, client, previous, focusItems, translate) {
    const text = translate || ((key, english) => host.PosnicPro?.i18n?.t?.(key, english) || english);
    const personLabel = text("lang_salesperson", "Salesperson");
    let generation = 0,
      pending = true,
      queuedBadge,
      mode,
      selected,
      people = [],
      invalid = false;
    const select = document.createElement("select");
    select.className = "form-control";
    select.setAttribute("aria-label", personLabel);
    const input = document.createElement("input");
    input.placeholder = "Scan badge or type code";
    input.setAttribute("aria-label", input.placeholder);
    input.className = "form-control";
    input.autocomplete = "off";
    const message = document.createElement("small");
    message.setAttribute("role", "status");
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "seller-trigger";
    trigger.setAttribute("aria-haspopup", "dialog");
    trigger.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M9 3h6v4H9zM8 18c0-4 8-4 8 0"/><circle cx="12" cy="12" r="2"/></svg><span aria-live="polite"><lang class="lang_seller">Seller</lang></span>';
    const caption = trigger.querySelector("span");
    const picker = document.createElement("dialog");
    picker.className = "seller-picker";
    picker.setAttribute("aria-label", personLabel);
    picker.innerHTML = '<header><strong><lang class="lang_salesperson">Salesperson</lang></strong><button type="button" aria-label="Close salesperson selector" data-t-aria-label="lang_close_salesperson_selector">×</button></header><p><lang class="lang_scan_a_badge_in_item_search_or_enter_a_cod">Scan a badge in item search or enter a code below.</lang></p>';
    if (translate) {
      for (const label of picker.querySelectorAll("lang"))
        label.textContent = translate(label.className, label.textContent);
      picker.querySelector("button").setAttribute("aria-label", translate("lang_close_salesperson_selector", "Close salesperson selector"));
      input.placeholder = translate("lang_code", "Code");
      input.setAttribute("aria-label", input.placeholder);
    }
    const entry = document.createElement("div");
    const applyCode = document.createElement("button");
    applyCode.type = "button";
    applyCode.textContent = text("lang_apply", "Apply");
    applyCode.onclick = () => scan(input.value);
    entry.append(input, applyCode);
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
    picker.append(entry, select, message, clear);
    const close = () => { if (picker.open) picker.close(); };
    picker.querySelector("button").onclick = close;
    picker.onclick = (e) => {
      if (e.target !== picker) return;
      const r = picker.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close();
    };
    picker.onclose = () => { input.value = ""; };
    function openPicker() {
      if (!mount.isConnected || mount.hidden) return;
      if (!picker.open) picker.showModal();
      const r = trigger.getBoundingClientRect();
      picker.style.left = Math.max(8, Math.min(innerWidth - picker.offsetWidth - 8, r.right - picker.offsetWidth)) + "px";
      picker.style.top = Math.max(8, r.bottom + 8 + picker.offsetHeight < innerHeight ? r.bottom + 8 : r.top - picker.offsetHeight - 8) + "px";
      input.focus();
    }
    trigger.onclick = openPicker;
    mount.replaceChildren(trigger, picker);
    mount.hidden = false;
    select.add(new Option("Loading salespeople…", ""));
    function apply(p) {
      selected = p;
      const label = text("lang_seller", "Seller");
      caption.textContent = p?.name || label + (mode === "required" ? " *" : "");
      if (p) {
        const badge = document.createElement("small");
        badge.textContent = p.code;
        caption.append(badge);
      }
      clear.hidden = !p || mode === "required";
      trigger.title = p ? p.name + " · " + p.code : "Scan a salesperson badge or choose a seller";
      trigger.classList.toggle("assigned", !!p);
      trigger.classList.remove("invalid");
      select.value = p?.code || "";
      invalid = false;
      message.textContent = "";
    }
    function selectPerson(p) {
      if (
        selected &&
        selected.code !== p?.code &&
        !host.confirm(
          "Replace " +
            selected.name +
            " with " +
            (p?.name || "Unassigned") +
            "?",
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
      caption.textContent = "Check seller";
      trigger.title = text;
      trigger.classList.remove("assigned");
      trigger.classList.add("invalid");
      message.textContent = text;
      select.value = "";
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
        caption.textContent = "Checking…";
        message.textContent = "Checking salesperson…";
        return;
      }
      const id = ++generation;
      pending = true;
      clear.hidden = true;
      caption.textContent = "Checking…";
      trigger.classList.remove("assigned", "invalid");
      select.disabled = true;
      input.value = "";
      message.textContent = "Checking salesperson…";
      const reject = () => {
        if (id === generation) {
          select.disabled = false;
          if (!mount.contains(trigger)) return;
          error("Unknown or inactive seller. Choose again.");
          openPicker();
        }
      };
      client.post(
        { url: "sales-team/resolve", data: JSON.stringify({ code }) },
        function (res) {
          if (id !== generation || !mount.contains(trigger)) return;
          const p = people.find((x) => x.id === res.data?.id);
          if (!p) return reject();
          select.disabled = false;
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
    select.setAttribute("title", personLabel);
    select.disabled = true;
    select.onchange = () => {
      input.value = "";
      selectPerson(people.find((x) => x.code === select.value));
      close();
      focusItems?.();
    };
    input.onkeydown = (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        scan(input.value);
      }
    };
    input.autofocus = true;
    client.get(
      { url: "sales-team/lookup", data: {} },
      function (res) {
        if (!mount.contains(select)) return;
        if (!res.data?.people) return error("Reload Sales Team.");
        ({ people, mode } = res.data);
        select.disabled = false;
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
        const earlyScan = queuedBadge;
        reset();
        if (previous) {
          const prior = people.find((p) => p.id === previous.id);
          apply(prior);
          if (previous.id && !prior)
            error("Previous salesperson is inactive. Choose again.");
        }
        if (earlyScan) scan(earlyScan);
      },
      () => error("Sales Team unavailable. Reload the sale."),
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
        ? "Checking salesperson…"
        : "Choose a valid salesperson.";
      openPicker();
      return false;
    }
    return {
      reset() {
        previous = null;
        reset();
        select.disabled = !mode;
      },
      scan,
      valid,
      applyCode,
      value: () =>
        pending || invalid || input.value.trim()
          ? "!invalid"
          : selected?.badge || selected?.code || "",
      label: () => selected?.name || "Unassigned",
    };
  };
})(window);
