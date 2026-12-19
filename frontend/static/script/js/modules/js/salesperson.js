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
    mount.replaceChildren(select, input, message);
    mount.hidden = false;
    select.add(new Option("Loading salespeople…", ""));
    function apply(p) {
      selected = p;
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
      generation++;
      input.value = "";
      pending = !mode;
      apply(mode === "self" ? people.find((p) => p.self) : null);
    }
    function error(text) {
      pending = false;
      invalid = true;
      message.textContent = text;
      select.value = "";
      selected = null;
    }
    function scan(code) {
      code = String(code || "").trim();
      if (!code) return;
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
          error("Unknown or inactive seller. Choose again.");
        }
      };
      client.post(
        { url: "sales-team/resolve", data: JSON.stringify({ code }) },
        function (res) {
          if (id !== generation) return;
          const p = people.find((x) => x.id === res.data?.id);
          if (!p) return reject();
          select.disabled = false;
          pending = false;
          selectPerson({
            ...p,
            badge: res.data.via === "badge" ? code : undefined,
          });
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
    };
    input.onkeydown = (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        scan(input.value);
      }
    };
    input.onchange = () => {
      if (input.value.trim()) scan(input.value);
    };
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
      select.focus();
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
