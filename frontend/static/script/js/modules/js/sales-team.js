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
  function personForm(person) {
    const account = state.accounts
      .map((a) => option(a.id, a.name, person.user))
      .join("");
    return (
      '<div class="col-lg-4"><h5>' +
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
      "</form></div>"
    );
  }
  function personActions(p) {
    const download = p.active ? button("download", "Download QR", p.id) : "";
    const print = p.active ? button("print", "Print badge", p.id) : "";
    if (state.managedInCloud) return download + print;
    const edit = button("edit", "Edit", p.id);
    if (!p.active) return edit + button("toggle", "Activate", p.id);
    return download + edit +
      '<button type="button" class="btn btn-sm btn-outline-secondary" data-do="more" popovertarget="actions-' + esc(p.id) + '" aria-expanded="false">More ▾</button>' +
      '<div class="team-menu" id="actions-' + esc(p.id) + '" popover="auto">' +
      print + button("badge", "Replace QR", p.id) +
      button("toggle", "Deactivate", p.id, "btn-outline-danger") + "</div>";
  }
  function people(person = {}) {
    return (
      '<div class="row team-directory">' +
      (state.managedInCloud ? '<div class="col-12">' : personForm(person) + '<div class="col-lg-8">') +
      '<h5><lang class="lang_salespeople">Salespeople</lang></h5><input class="form-control mb-2" type="search" id="team-filter" aria-label="Find salesperson" data-t-aria-label="lang_find_salesperson" placeholder="Name or code" data-t-placeholder="lang_name_or_code">' +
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
            personActions(p) +
            "</div></div>",
        )
        .join("") || (state.managedInCloud ? '<p class="team-empty"><lang class="lang_no_salespeople_synced_yet">No salespeople synced yet.</lang></p>' : '<p class="team-empty"><lang class="lang_add_a_salesperson_to_issue_your_first_badg">Add a salesperson to issue your first badge.</lang></p>')) +
      "</div></div>"
    );
  }
  function download(href, filename) {
    const link = document.createElement("a");
    link.href = href;
    link.download = filename;
    link.click();
  }
  async function downloadBadge(person) {
    const img = new Image();
    img.src = person.image;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = 720;
    canvas.height = 900;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, 720, 900);
    ctx.fillStyle = "#3458cb";
    ctx.fillRect(0, 0, 720, 14);
    ctx.textAlign = "center";
    ctx.font = "bold 28px sans-serif";
    ctx.fillText("SALES TEAM", 360, 83);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(img, 80, 100, 560, 560);
    ctx.fillStyle = "#16203a";
    ctx.font = "bold 46px sans-serif";
    ctx.fillText(person.name, 360, 715, 660);
    ctx.fillStyle = "#3458cb";
    ctx.font = "bold 38px monospace";
    ctx.fillText(person.code, 360, 782, 660);
    ctx.fillStyle = "#536078";
    ctx.font = "26px sans-serif";
    ctx.fillText("Scan at checkout", 360, 853);
    const png = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
    if (!png) throw new Error("Could not create the badge. Try again.");
    const url = URL.createObjectURL(png);
    download(url, "sales-badge-" + person.code + ".png");
    setTimeout(() => URL.revokeObjectURL(url), 60000);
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
  // Examples only. Nothing is assigned until the owner explicitly saves a plan.
  const starters = [
    { name: "Sales commission", method: "percent", rate: 2, hint: () => "2% of net sales" },
    { name: "Per bill", method: "bill", amount: 10, hint: () => amount(1000) + " per bill" },
    { name: "Per unit", method: "item", amount: 5, hint: () => amount(500) + " per unit" },
    { name: "Monthly target", method: "target", target: 100000, bonus: 2000,
      hint: () => amount(200000) + " at " + amount(10000000) },
    { name: "Progressive slabs", method: "slab", flat: false, from1: 50000, from2: 100000, from3: 200000,
      rate1: 1, rate2: 2, rate3: 3, hint: () => "1%, 2%, then 3%" },
    { name: "Commission + bonus", method: "combined", rate: 2, target: 100000, bonus: 1000,
      hint: () => "2% + " + amount(100000) + " at target" },
  ];
  function planHistory() {
    return (
      '<h5><lang class="lang_plan_history">Plan history</lang></h5>' +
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
            (state.managedInCloud ? "" : button("copy", "Use as template", x.id)) +
            "</div>",
        )
        .join("") || "Tracking only")
    );
  }
  function plans(p = {}) {
    if (state.managedInCloud) return planHistory();
    const active = state.people.filter((x) => x.active);
    const templates = '<h5><lang class="lang_starter_plans">Starter plans</lang></h5><p><lang class="lang_choose_an_example_to_edit_staff_earn_incen">Choose an example to edit. Staff earn incentives only after you assign and save a plan.</lang></p>' +
      '<div class="team-starters">' + starters.map((s, index) =>
        '<button type="button" data-do="starter" ' + (active.length ? "" : "disabled ") + 'data-id="' + index + '"><strong>' + s.name + '</strong><small>' + s.hint() + '</small></button>'
      ).join("") + "</div>";
    if (!active.length)
      return (templates +
        '<p><lang class="lang_add_an_active_salesperson_before_assigning">Add an active salesperson before assigning an incentive plan.</lang></p>' +
        button("people", "Open people")
      );
    const m = p.method || "percent";
    return (templates +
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
      '<p>Saving replaces the selected staff’s plan from that month until the next dated plan. Manual incentives replace that month only. Earlier dates can change historical estimates.</p>' +
      planHistory() +
      "</div></div>"
    );
  }
  function rules() {
    const modes = [
      ["optional", "No default · optional"],
      ["self", "Logged-in employee when eligible"],
      ["required", "Always ask · required"],
    ];
    if (state.managedInCloud) {
      const label = modes.find(([key]) => key === state.mode)?.[1];
      return '<h5><lang class="lang_default_salesperson">Default salesperson</lang></h5><p>' + esc(label || "No rule synced yet.") + "</p>";
    }
    return (
      '<form data-save="rules">' +
      select(
        "mode",
        "Default salesperson",
        modes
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
      (rows.length ? '<div class="team-columns" aria-hidden="true"><span><lang class="lang_salesperson">Salesperson</lang></span><span><lang class="lang_bills">Bills</lang></span><span><lang class="lang_net_sales_2">Net sales</lang></span><span><lang class="lang_incentive">Incentive</lang></span></div>' : "") +
      (rows.map((r) =>
        '<details class="team-row"><summary>' +
        '<span><strong>' + esc(r.name) + '</strong><small>' + esc(r.code) + '</small></span>' +
        '<span><small><lang class="lang_bills">Bills</lang></small>' + r.bills + '</span>' +
        '<span><small><lang class="lang_net_sales_2">Net sales</lang></small>' + amount(r.net) + '</span>' +
        '<strong><small><lang class="lang_incentive">Incentive</lang></small>' + amount(r.incentive) + '</strong></summary>' +
        '<div class="team-breakdown"><p>Sales ' + amount(r.sales) + ' · Returns ' + amount(r.returns) + '</p>' +
        r.groups.map((g) =>
          '<section><strong>' + esc(g.origin) + ' · ' + describe(g) + '</strong>' +
          '<p>Eligible net ' + amount(g.start.net) + ' → ' + amount(g.end.net) + ' · Incentive ' + amount(g.amount) + '</p>' +
          g.details.map((d) =>
            '<div class="team-bill"><span>' + esc(d.bill) + ' ' + esc(d.returnId) +
            '</span><span>' + esc(d.cashier) + '</span><strong>' + amount(d.amount) + '</strong></div>'
          ).join("") + '</section>'
        ).join("") + '</div></details>'
      ).join("") || '<p class="team-empty"><lang class="lang_no_credited_sales_in_this_month">No credited sales in this month.</lang></p>')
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
  async function exportPdf(report) {
    await PosnicPro.lazy.load("jspdf");
    const Pdf = window.jspdf?.jsPDF || window.jsPDF;
    if (!Pdf) throw Error("The PDF library did not load. Try again.");
    const doc = new Pdf({ unit: "pt", format: "a4", compress: true });
    const currency = PosnicPro.local.get("currencySign") || "";
    const columns = [32, 235, 315, 394, 475, 563];
    const totals = { bills: 0, sales: 0, returns: 0, net: 0, incentive: 0 };
    const accent = "#284ebc", ink = "#16203a", muted = "#526078";
    let page = 0, y;
    // The bundled PDF fonts cover Latin text only. Let the browser shape
    // local scripts and currency symbols, keeping numeric columns searchable.
    function label(value, x, top, width, size = 10, color = ink, bold = false, right = false) {
      const text = String(value);
      if (!text) return;
      if (/^[ -~]+$/.test(text)) {
        doc.setFont("helvetica", bold ? "bold" : "normal");
        doc.setFontSize(size);
        doc.setFontSize(Math.min(size, size * width / doc.getTextWidth(text)));
        doc.setTextColor(color);
        doc.text(text, x, top, { align: right ? "right" : "left" });
        return;
      }
      const canvas = document.createElement("canvas");
      canvas.width = width * 4;
      canvas.height = size * 8;
      const ctx = canvas.getContext("2d");
      ctx.scale(4, 4);
      ctx.font = (bold ? "bold " : "") + size + "px sans-serif";
      ctx.fillStyle = color;
      ctx.textAlign = right ? "right" : "left";
      ctx.fillText(text, right ? width : 0, size * 1.4, width);
      doc.addImage(canvas, "PNG", right ? x - width : x, top - size * 1.4, width, size * 2);
    }
    function header() {
      if (page++) doc.addPage();
      label("POSNIC   /   SALES TEAM", 32, 40, 245, 10, accent, true);
      label(report.period, 563, 40, 140, 12, ink, true, true);
      label("Monthly incentive report", 32, 75, 410, 22, ink, true);
      label(report.filter ? "Filtered by " + report.filter : "All salespeople", 32, 98, 330, 10, muted);
      if (currency) label("Amounts in " + currency, 563, 98, 175, 10, muted, false, true);
      doc.setFillColor("#edf2ff");
      doc.rect(26, 115, 543, 28, "F");
      ["Salesperson", "Bills", "Sales", "Returns", "Net sales", "Incentive"].forEach((s, i) =>
        label(s, columns[i], 133, 68, 10, ink, true, i > 0));
      label("Estimates only. Review returns before paying incentives.", 32, 812, 420, 9, muted);
      label("Page " + page, 563, 812, 86, 9, muted, false, true);
      y = 143;
    }
    function row(r, total = false) {
      if (y + 41 > 778) header();
      if (total) {
        doc.setFillColor("#edf2ff");
        doc.rect(26, y, 543, 41, "F");
      }
      label(total ? "Total" : r.name, 32, y + (total ? 24 : 17), 160, 11, ink, true);
      if (!total) label(r.code, 32, y + 31, 160, 9, muted);
      Object.keys(totals).forEach((key, index) => {
        if (!total) totals[key] += r[key];
        const value = key === "bills" ? r[key] : (r[key] / 100).toFixed(2);
        label(value, columns[index + 1], y + 24, index ? 72 : 32, 10,
          key === "incentive" ? accent : ink, total || key === "incentive", true);
      });
      y += 41;
      doc.setDrawColor("#dce2ee");
      doc.line(26, y, 569, y);
    }
    header();
    report.rows.forEach((person) => row(person));
    row(totals, true);
    if (report.exceptions.length)
      label("Review unmatched returns in Posnic before using this report.", 32, y + 16, 520, 10, "#a23b19", true);
    doc.save("sales-team-" + report.period + ".pdf");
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
      lastReport = { ...result, filter: body.q?.trim() || "" };
      exporter.innerHTML = button("pdf", "Export PDF") + button("csv", "Export CSV");
      target.innerHTML = summary(result);
    } catch (e) {
      if (token === sequence) target.textContent = e.message;
    }
  }
  function render(value) {
    const el = panel();
    sequence++;
    const notice = state.managedInCloud && tab !== "report"
      ? '<p class="alert alert-info" role="note">This till syncs Sales Team settings. To make changes, open your shop in a browser and go to <strong><lang class="lang_manage_title">Manage</lang> &rarr; <lang class="lang_module_salesteam">Sales Team</lang></strong>.</p>'
      : "";
    el.innerHTML = notice + { people, plans, rules, report: reports }[tab](value);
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
    if (act === "starter") {
      const form = panel().querySelector('[data-save="plan"]');
      if (!form) return;
      const preset = starters[Number(id)];
      form.elements.namedItem("name").value = preset.name;
      form.elements.namedItem("method").value = preset.method;
      document.getElementById("team-fields").innerHTML = fields(preset.method, preset);
      form.dispatchEvent(new Event("input", { bubbles: true }));
      panel().querySelectorAll("[data-do=starter]").forEach(el =>
        el.setAttribute("aria-pressed", String(el === b)));
      form.elements.namedItem("name").focus({preventScroll: true});
      return;
    }
    if (act === "more") {
      const menu = b.nextElementSibling;
      if (menu.matches(":popover-open")) return menu.hidePopover();
      menu.ontoggle = () => b.setAttribute("aria-expanded", String(menu.matches(":popover-open")));
      menu.showPopover({ source: b });
      const position = () => {
        const rect = b.getBoundingClientRect();
        if (rect.bottom < 0 || rect.top > innerHeight) return menu.hidePopover();
        menu.style.left = Math.max(8, Math.min(rect.right - menu.offsetWidth, innerWidth - menu.offsetWidth - 8)) + "px";
        menu.style.top = Math.max(8, rect.bottom + menu.offsetHeight + 12 < innerHeight
        ? rect.bottom + 5 : rect.top - menu.offsetHeight - 5) + "px";
      };
      const lifetime = new AbortController();
      menu.addEventListener("beforetoggle", () => lifetime.abort(), { once: true });
      window.addEventListener("scroll", position, { capture: true, signal: lifetime.signal });
      window.addEventListener("resize", position, { signal: lifetime.signal });
      position();
      menu.querySelector("button").focus({ preventScroll: true });
      return;
    }
    b.closest(".team-menu")?.hidePopover();
    if (act === "people") {
      hasher.setHash("settings/salesteam");
    }
    if (act === "edit") render(state.people.find((p) => p.id === id));
    if (act === "copy") render(state.plans.find((p) => p.id === id));
    if (act === "csv") csv();
    if (act === "pdf") {
      b.disabled = true;
      try { await exportPdf(lastReport); }
      finally { b.disabled = false; }
    }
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
    if (act === "print" || act === "download") {
      const p = await request("badge", { id });
      if (act === "download") return downloadBadge(p);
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
      if (b?.dataset.do === "more") e.preventDefault();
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
      if (e.target.closest('[data-save="plan"]') && !["ids", "month"].includes(e.target.name))
        el.querySelectorAll("[data-do=starter]").forEach(control => control.setAttribute("aria-pressed", "false"));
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
