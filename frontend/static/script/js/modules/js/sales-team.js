/* Sales Team lives inside the same Manage shell as Workforce. */
PosnicPro.salesTeam = (function () {
  const methods = {
    percent: "Percentage of net sales",
    bill: "Fixed amount per bill",
    item: "Fixed amount per unit",
    slab: "Slab-based commission",
    target: "Target bonus",
    profit: "Percentage of gross profit",
    category: "Category commission",
    product: "Fixed amount per product unit",
    manual: "Manual incentive",
    combined: "Commission + target bonus",
  };
  let state,
    tab = "people",
    sequence = 0,
    month,
    lastReport,
    previewTimer,
    filterTimer;
  const panel = () => document.getElementById("team-panel");
  const esc = (v) =>
    String(v ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  const amount = (v) =>
    esc(PosnicPro.local.get("currencySign") || "") +
    " " +
    (v / 100).toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  const option = (value, label, chosen) =>
    '<option value="' +
    esc(value) +
    '" ' +
    (value === chosen ? "selected" : "") +
    ">" +
    esc(label) +
    "</option>";
  const button = (action, label, id = "", css = "btn-outline-primary") =>
    '<button type="button" class="btn btn-sm ' +
    css +
    ' mr-1 mb-1" data-do="' +
    action +
    '" data-id="' +
    esc(id) +
    '">' +
    label +
    "</button>";
  const field = (name, label, value = "", type = "text", attrs = "") =>
    '<label class="d-block mb-3">' +
    label +
    '<input required class="form-control" name="' +
    name +
    '" type="' +
    type +
    '" value="' +
    esc(value) +
    '" ' +
    attrs +
    "></label>";
  const select = (name, label, html) =>
    '<label class="d-block mb-3">' +
    label +
    '<select name="' +
    name +
    '" class="form-control">' +
    html +
    "</select></label>";
  const save = (t) =>
    '<button type="submit" class="btn btn-primary mb-1">' + t + "</button>";
  const request = (path, params, post = false) =>
    new Promise((resolve, reject) => {
      const fail = (r) =>
        reject(
          Error(
            r?.responseJSON?.message ||
              r?.message ||
              "Unable to load Sales Team. Check permissions and branch.",
          ),
        );
      PosnicPro[post ? "post" : "get"](
        {
          url: "sales-team/" + path,
          data: post ? JSON.stringify(params) : params,
        },
        (r) =>
          r?.status === false || r?.type === "error"
            ? fail(r)
            : resolve(r.data),
        fail,
      );
    });
  const notify = (e) => PosnicPro.alert("error", e.message);
  function people(person = {}) {
    const account = state.accounts
      .map((a) => option(a.id, a.name, person.user))
      .join("");
    return (
      '<div class="row team-directory"><div class="col-lg-4"><h5>' +
      (person.id ? "Edit salesperson" : "Add salesperson") +
      "</h5>" +
      '<form data-save="person"><input type="hidden" name="id" value="' +
      esc(person.id) +
      '">' +
      field("name", "Name", person.name, "text", 'maxlength="80"') +
      field(
        "code",
        "Badge code",
        person.code,
        "text",
        'maxlength="16" ' + (person.id ? "readonly" : ""),
      ) +
      select(
        "user",
        "Link billing account (optional)",
        option("", "No login") + account,
      ) +
      '<p class="text-muted"><lang class="lang_linking_keeps_existing_billing_permissions">Linking keeps existing billing permissions.</lang></p>' +
      save(person.id ? "Save changes" : "Add salesperson") +
      "</form></div>" +
      '<div class="col-lg-8"><h5><lang class="lang_salespeople">Salespeople</lang></h5><input class="form-control mb-2" type="search" id="team-filter" aria-label="Find salesperson" data-t-aria-label="lang_find_salesperson" placeholder="Name or code" data-t-placeholder="lang_name_or_code">' +
      (state.people
        .map(
          (p) =>
            '<div class="team-person" data-person="' +
            esc(p.name + " " + p.code) +
            '"><div class="team-identity"><strong>' +
            esc(p.name) +
            '</strong><small>' + esc(p.code) + ' · ' +
            (p.active ? (p.user ? "Linked account" : "No login") : "Inactive") +
            '</small></div><div class="team-actions">' +
            (p.active ? button("print", "Print badge", p.id) : "") +
            button("edit", "Edit", p.id) +
            (p.active
              ? '<details><summary class="btn btn-sm btn-outline-secondary">More ▾</summary><div>' +
                button("badge", "Replace QR", p.id) +
                button("toggle", "Deactivate", p.id, "btn-outline-danger") +
                "</div></details>"
              : button("toggle", "Activate", p.id)) +
            "</div></div>",
        )
        .join("") || '<p class="team-empty">Add a salesperson to issue your first badge.</p>') +
      "</div></div>"
    );
  }
  function fields(method, p = {}) {
    const num = (k, t, d = 0, max = 100000000) =>
      field(k, t, p[k] ?? d, "number", 'min="0" step="0.01" max="' + max + '"');
    let html = "";
    if (method === "slab") {
      html += select(
        "flat",
        "Calculation",
        option("no", "Progressive · each band", p.flat ? "yes" : "no") +
          option("yes", "Flat · highest reached rate", p.flat ? "yes" : "no"),
      );
      html += '<small><lang class="lang_zero_commission_up_to_the_first_threshold">Zero commission up to the first threshold.</lang></small>';
      for (let i = 1; i <= 3; i++)
        html +=
          '<div class="row"><div class="col-7">' +
          num("from" + i, "Above", [0, 50000, 100000, 200000][i]) +
          '</div><div class="col-5">' +
          num("rate" + i, "Rate (%)", i, 100) +
          "</div></div>";
    }
    if (["category", "product"].includes(method))
      html += field(
        "match",
        method === "category" ? "Category name or ID" : "Product SKU or ID",
        p.match,
      );
    if (["percent", "category", "profit", "combined"].includes(method))
      html += num("rate", "Rate (%)", 2, 100);
    if (["bill", "manual", "product", "item"].includes(method))
      html += num(
        "amount",
        method === "manual"
          ? "This month only · per person"
          : "Amount per " + (method === "bill" ? "bill" : "unit"),
      );
    if (["combined", "target"].includes(method))
      html +=
        num("target", "Net sales target", 200000) + num("bonus", "Bonus", 3000);
    return html;
  }
  function plans(p = {}) {
    const active = state.people.filter((x) => x.active);
    if (!active.length)
      return (
        '<p><lang class="lang_add_an_active_salesperson_before_assigning">Add an active salesperson before assigning an incentive plan.</lang></p>' +
        button("people", "Open people")
      );
    const m = p.method || "percent";
    return (
      '<div class="row"><div class="col-md-6"><form data-save="plan">' +
      field("name", "Plan name", p.name || "", "text", 'maxlength="80"') +
      field("month", "Effective month", p.month || state.month, "month") +
      '<fieldset class="mb-3"><legend class="h6"><lang class="lang_assign_to">Assign to</lang></legend>' +
      active
        .map(
          (x) =>
            '<label class="d-block"><input name="ids" type="checkbox" value="' +
            x.id +
            '" ' +
            (p.ids?.includes(x.id) ? "checked" : "") +
            "> " +
            esc(x.name) +
            " · " +
            esc(x.code) +
            "</label>",
        )
        .join("") +
      "</fieldset>" +
      select(
        "method",
        "Incentive method",
        Object.entries(methods)
          .map(([k, v]) => option(k, v, m))
          .join(""),
      ) +
      '<div id="team-fields">' +
      fields(m, p) +
      "</div>" +
      button("preview", "Preview") +
      save("Save plan") +
      "</form></div>" +
      '<div class="col-md-6"><h5><lang class="lang_calculation_preview">Calculation preview</lang></h5><div id="team-preview" class="border rounded p-3 mb-3">Choose staff and preview recorded sales for the effective month. Net sales exclude taxes and account for discounts and returns.</div>' +
      '<p>Saving replaces the selected staff’s plan from that month until the next dated plan. Manual incentives replace that month only. Earlier dates can change historical estimates.</p><h5><lang class="lang_plan_history">Plan history</lang></h5>' +
      (state.plans
        .slice()
        .reverse()
        .map(
          (x) =>
            '<div class="border-bottom py-2"><b>' +
            esc(x.name) +
            "</b> · " +
            x.month +
            "<br>" +
            methods[x.method] +
            "<br>" +
            esc(
              x.ids
                .map((id) => state.people.find((p) => p.id === id)?.code)
                .join(", "),
            ) +
            " " +
            button("copy", "Use as template", x.id) +
            "</div>",
        )
        .join("") || "Tracking only") +
      "</div></div>"
    );
  }
  function rules() {
    return (
      '<form data-save="rules">' +
      select(
        "mode",
        "Default salesperson",
        [
          ["optional", "No default · optional"],
          ["self", "Logged-in employee when eligible"],
          ["required", "Always ask · required"],
        ]
          .map(([k, v]) => option(k, v, state.mode))
          .join(""),
      ) +
      "<p>Scanning another badge asks for confirmation. A schedule is a suggestion. Cashier and register ownership stay unchanged.</p>" +
      save("Save rules") +
      "</form>"
    );
  }
  function describe(g) {
    const p = g.plan;
    if (!p) return "Tracking only";
    let text = methods[p.method];
    if (p.rate !== undefined) text += " · " + p.rate + "%";
    if (p.amount !== undefined) text += " · " + amount(p.amount * 100);
    if (p.target)
      text += " · " + amount(p.bonus * 100) + " at " + amount(p.target * 100);
    if (p.match) text += " · " + esc(p.match);
    if (p.method === "slab")
      text +=
        " · " +
        (p.flat ? "Flat" : "Progressive") +
        " · " +
        [1, 2, 3]
          .map((i) => p["rate" + i] + "% above " + amount(p["from" + i] * 100))
          .join(", ");
    if (p.method === "profit") text += " · Cost " + amount(g.end.cost);
    if (p.method === "category") text += " · Eligible " + amount(g.end.matched);
    if (p.method === "product" || p.method === "item")
      text +=
        " · Units " +
        Number((p.method === "item" ? g.end.qty : g.end.matched).toFixed(4));
    return esc(p.name) + " · " + text;
  }
  function summary(data) {
    const rows = data.rows,
      sum = (k) => rows.reduce((n, r) => n + r[k], 0);
    return (
      (data.exceptions.length
        ? '<div class="alert alert-warning">Review unmatched returns on ' +
          esc(data.exceptions.join(", ")) +
          "</div>"
        : "") +
      '<div class="team-totals">' +
      [["Bills", sum("bills")], ["Sales", amount(sum("sales"))], ["Returns", amount(sum("returns"))],
       ["Net sales", amount(sum("net"))], ["Estimated incentive", amount(sum("incentive"))]]
        .map(([label, value]) => '<div><small>' + label + '</small><strong>' + value + '</strong></div>').join("") +
      '</div>' +
      (rows.length ? '<div class="team-columns" aria-hidden="true"><span>Salesperson</span><span>Bills</span><span>Net sales</span><span>Incentive</span></div>' : "") +
      (rows.map((r) =>
        '<details class="team-row"><summary>' +
        '<span><strong>' + esc(r.name) + '</strong><small>' + esc(r.code) + '</small></span>' +
        '<span><small>Bills</small>' + r.bills + '</span>' +
        '<span><small>Net sales</small>' + amount(r.net) + '</span>' +
        '<strong><small>Incentive</small>' + amount(r.incentive) + '</strong></summary>' +
        '<div class="team-breakdown"><p>Sales ' + amount(r.sales) + ' · Returns ' + amount(r.returns) + '</p>' +
        r.groups.map((g) =>
          '<section><strong>' + esc(g.origin) + ' · ' + describe(g) + '</strong>' +
          '<p>Eligible net ' + amount(g.start.net) + ' → ' + amount(g.end.net) + ' · Incentive ' + amount(g.amount) + '</p>' +
          g.details.map((d) =>
            '<div class="team-bill"><span>' + esc(d.bill) + ' ' + esc(d.returnId) +
            '</span><span>' + esc(d.cashier) + '</span><strong>' + amount(d.amount) + '</strong></div>'
          ).join("") + '</section>'
        ).join("") + '</div></details>'
      ).join("") || '<p class="team-empty">No credited sales in this month.</p>')
    );
  }
  function reports() {
    return (
      '<form data-save="report" class="mb-3">' +
      field("month", "Month", month, "month") +
      '<label>Salesperson<input type="search" class="form-control" name="q" placeholder="Name or code" data-t-placeholder="lang_name_or_code"></label> ' +
      save("Run report") +
      '<span id="team-export"></span></form><div id="team-result"></div>'
    );
  }
  function csv() {
    const rows = [
      [
        "Month",
        "Code",
        "Salesperson",
        "Bills",
        "Sales",
        "Returns",
        "Net",
        "Estimated incentive",
      ],
    ];
    for (const r of lastReport.rows)
      rows.push([
        lastReport.period,
        r.code,
        r.name,
        r.bills,
        ...["sales", "returns", "net", "incentive"].map((k) =>
          (r[k] / 100).toFixed(2),
        ),
      ]);
    const cell = (x) =>
      '"' +
      (typeof x === "string" &&
      /^\s*[=+@-]/.test(x) &&
      !/^[-]\d+\.\d\d$/.test(x)
        ? "'"
        : "") +
      String(x).replaceAll('"', '""') +
      '"';
    const a = document.createElement("a");
    a.href = URL.createObjectURL(
      new Blob(
        ["\ufeff", rows.map((r) => r.map(cell).join(",")).join("\r\n")],
        { type: "text/csv;charset=utf-8" },
      ),
    );
    a.download = "sales-team-" + lastReport.period + ".csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  function formData(form) {
    const fields = new FormData(form),
      body = Object.fromEntries(fields);
    if (form.dataset.save === "plan") {
      body.ids = fields.getAll("ids");
      body.flat = body.flat === "yes";
      form
        .querySelectorAll("input[type=number]")
        .forEach((el) => (body[el.name] = el.valueAsNumber));
    }
    return body;
  }
  async function saveAction(body) {
    const token = ++sequence;
    const updated = await request(
      "manage",
      { ...body, revision: state.revision },
      true,
    );
    if (token !== sequence) return;
    Object.assign(state, updated);
    render();
    PosnicPro.alert("success", "Sales Team saved.");
  }
  async function runReport(form) {
    clearTimeout(filterTimer);
    const token = ++sequence;
    const body = formData(form);
    month = body.month;
    const target = document.getElementById("team-result");
    const exporter = document.getElementById("team-export");
    exporter.replaceChildren();
    target.textContent = "Calculating…";
    try {
      const result = await request("report", body);
      if (token !== sequence) return;
      lastReport = result;
      exporter.innerHTML = button("csv", "Export CSV");
      target.innerHTML = summary(result);
    } catch (e) {
      if (token === sequence) target.textContent = e.message;
    }
  }
  function render(value) {
    const el = panel();
    sequence++;
    el.innerHTML = { people, plans, rules, report: reports }[tab](value);
    document
      .querySelectorAll("#team-nav button")
      .forEach((b) => {
        b.classList.toggle("active", b.dataset.team === tab);
        b.setAttribute("aria-pressed", String(b.dataset.team === tab));
      });
    if (tab === "report") runReport(el.querySelector("form"));
  }
  async function action(b) {
    const { do: act, id } = b.dataset;
    if (act === "people") {
      hasher.setHash("settings/salesteam");
    }
    if (act === "edit") render(state.people.find((p) => p.id === id));
    if (act === "copy") render(state.plans.find((p) => p.id === id));
    if (act === "csv") csv();
    if (act === "preview") {
      const form = b.closest("form");
      if (!form.reportValidity()) return;
      clearTimeout(previewTimer);
      const token = ++sequence,
        result = await request("preview", formData(form), true);
      if (sequence === token)
        document.getElementById("team-preview").innerHTML = summary(result);
    }
    if (
      ["toggle", "badge"].includes(act) &&
      window.confirm("The old QR badge will stop working. Continue?")
    )
      await saveAction({ action: act, id });
    if (act === "print") {
      const p = await request("badge", { id });
      const frame = document.createElement("iframe");
      frame.style.cssText = "position:absolute;width:0;height:0;border:0";
      document.body.append(frame);
      const doc = frame.contentDocument;
      doc.body.style.cssText = "font:20px sans-serif;text-align:center";
      const img = doc.createElement("img");
      img.onload = () => {
        frame.contentWindow.print();
        setTimeout(() => frame.remove(), 60000);
      };
      doc.body.append(
        img,
        doc.createElement("br"),
        doc.createTextNode(p.name + " · " + p.code),
      );
      img.src = p.image;
    }
  }
  async function load(section) {
    tab = section;
    clearTimeout(filterTimer);
    const el = panel(),
      token = ++sequence;

    state = null;
    el.textContent = "Loading Sales Team…";
    document.getElementById("team-nav").onclick = (e) => {
      const b = e.target.closest("[data-team]");
      if (!b) return;
      const next = b.dataset.team;
      if (tab !== next) hasher.setHash("settings/salesteam" + (next === "people" ? "" : next));
    };
    el.onclick = (e) => {
      const b = e.target.closest("[data-do]");
      if (b) action(b).catch(notify);
    };
    el.oninput = (e) => {
      const reportForm = e.target.closest('[data-save="report"]');
      if (reportForm) {
        const revision = ++sequence;
        clearTimeout(filterTimer);
        document.getElementById("team-export").replaceChildren();
        document.getElementById("team-result").textContent = reportForm.checkValidity()
          ? "Updating report…" : "Choose a month.";
        filterTimer = setTimeout(() => {
          if (revision === sequence && reportForm.isConnected && reportForm.checkValidity())
            runReport(reportForm);
        }, 300);
        return;
      }
      if (e.target.id === "team-filter")
        el.querySelectorAll("[data-person]").forEach(
          (row) =>
            (row.hidden = !row.dataset.person
              .toLowerCase()
              .includes(e.target.value.toLowerCase().trim())),
        );
      if (e.target.closest('[data-save="plan"]')) {
        const form = e.target.closest("form");
        const revision = ++sequence;
        clearTimeout(previewTimer);
        document.getElementById("team-preview").textContent =
          "Select staff and enter plan values to preview.";
        previewTimer = setTimeout(() => {
          if (
            revision !== sequence ||
            !form.isConnected ||
            !form.checkValidity() ||
            !form.querySelector("[name=ids]:checked")
          )
            return;
          action(form.querySelector("[data-do=preview]")).catch(notify);
        }, 550);
      }
    };
    el.onchange = (e) => {
      if (e.target.name === "method")
        document.getElementById("team-fields").innerHTML = fields(
          e.target.value,
        );
    };
    el.onsubmit = (e) => {
      e.preventDefault();
      const form = e.target,
        action = form.dataset.save;
      if (action === "report") return runReport(form);
      if (
        action === "plan" &&
        !window.confirm(
          "Apply this plan from the selected month? This can change earlier estimates.",
        )
      )
        return;
      saveAction({ action, ...formData(form) }).catch(notify);
    };
    try {
      const data = await request("manage", {});
      if (token !== sequence) return;
      state = data;
      month = data.month;
      render();
    } catch (e) {
      if (token === sequence) el.textContent = e.message;
    }
  }
  return { load };
})();
