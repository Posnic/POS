// Shared by Classic and Modern. The sale API validates the selection again.
(function (host) {
  host.salespersonPicker = function (mount, client, previous, focusItems) {
    let generation = 0,
      pending = true,
      mode,
      selected,
      people = [],
      invalid = false;
    const select = document.createElement("select");
    select.className = "form-control";
    select.setAttribute("aria-label", "Salesperson");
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
    trigger.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M9 3h6v4H9zM8 18c0-4 8-4 8 0"/><circle cx="12" cy="12" r="2"/></svg><span aria-live="polite">Seller</span>';
    const caption = trigger.querySelector("span");
    const picker = document.createElement("dialog");
    picker.className = "seller-picker";
    picker.setAttribute("aria-label", "Salesperson");
    picker.innerHTML = '<header><strong>Salesperson</strong><button type="button" aria-label="Close salesperson selector">×</button></header><p>Scan a badge in item search or enter a code below.</p>';
    const entry = document.createElement("div");
    const applyCode = document.createElement("button");
    applyCode.type = "button";
    applyCode.textContent = "Apply";
    applyCode.onclick = () => scan(input.value);
    entry.append(input, applyCode);
    picker.append(entry, select, message);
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
      caption.textContent = p?.name || (mode === "required" ? "Seller *" : "Seller");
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
      generation++;
      input.value = "";
      pending = !mode;
      apply(mode === "self" ? people.find((p) => p.self) : null);
    }
    function error(text) {
      pending = false;
      invalid = true;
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
      if (!code || !mount.contains(trigger)) return;
      if (!mode) {
        message.textContent = "Wait for Sales Team, then scan again.";
        return;
      }
      const id = ++generation;
      pending = true;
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
    select.setAttribute("title", "Salesperson");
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
        reset();
        if (previous) {
          const prior = people.find((p) => p.id === previous.id);
          apply(prior);
          if (previous.id && !prior)
            error("Previous salesperson is inactive. Choose again.");
        }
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
        reset();
        select.disabled = false;
      },
      scan,
      valid,
      value: () =>
        pending || invalid || input.value.trim()
          ? "!invalid"
          : selected?.badge || selected?.code || "",
      label: () => selected?.name || "Unassigned",
    };
  };
})(window);
