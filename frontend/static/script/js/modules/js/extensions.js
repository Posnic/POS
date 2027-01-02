/* The host owns session headers and endpoint selection. Extension frames
 * receive data and command results only, never credentials or arbitrary URLs. */
(function () {
  "use strict";
  // Keep the POS searchable choice local to this standalone module.
  // A local choice never invokes the underlying action. Only Enter or a
  // pointer selection commits, so Escape can always preserve the old value.
  function categoryChoice(host, container, changed) {
    const id = "px-category",
      label = "Category";
    const get = (selector) => host.querySelector(selector);
    const trigger = get("button"),
      input = get("input"),
      panel = get("section");
    const list = get("[role=listbox]"),
      empty = get("[role=status]");
    const caption = get("label");
    caption.textContent = label;
    caption.htmlFor = trigger.id = id;
    caption.id = id + "-label";
    trigger.setAttribute("aria-labelledby", caption.id + " " + id);
    input.placeholder = "Search";
    input.setAttribute("aria-label", input.placeholder + " · " + label);
    list.id = id + "-options";
    list.setAttribute("aria-label", label);
    for (const node of [trigger, input]) node.setAttribute("aria-controls", list.id);
    let entries = [],
      shown = [],
      selected,
      index;
    function close(focus = false) {
      panel.hidden = true;
      trigger.setAttribute("aria-expanded", "false");
      input.setAttribute("aria-expanded", "false");
      input.removeAttribute("aria-activedescendant");
      if (focus) trigger.focus();
    }
    function highlight(next) {
      const option = list.children[next];
      if (!option) return;
      list.children[index]?.removeAttribute("data-highlight");
      index = next;
      option.dataset.highlight = "";
      input.setAttribute("aria-activedescendant", option.id);
      option.scrollIntoView({ block: "nearest" });
    }
    function filter() {
      const query = input.value.trim().toLowerCase();
      shown = entries.filter(([, text]) => text.toLowerCase().includes(query));
      list.replaceChildren(
        ...shown.map(([value, text], i) => {
          const option = document.createElement("div");
          option.id = list.id + "-" + i;
          option.setAttribute("role", "option");
          option.setAttribute("aria-selected", value === selected);
          option.textContent = text;
          return option;
        }),
      );
      empty.textContent = shown.length ? "" : "No results";
      input.removeAttribute("aria-activedescendant");
      index = -1;
      if (shown.length)
        highlight(
          query
            ? 0
            : Math.max(
                0,
                shown.findIndex(([value]) => value === selected),
              ),
        );
    }
    function open() {
      input.value = "";
      panel.hidden = false;
      trigger.setAttribute("aria-expanded", "true");
      input.setAttribute("aria-expanded", "true");
      input.focus();
      filter();
    }
    function choose(i) {
      if (!shown[i]) return;
      const [value, text] = shown[i];
      close(true);
      if (selected === value) return;
      selected = value;
      trigger.textContent = text;
      changed();
    }
    const on = (node, type, listener) => node.addEventListener(type, listener);
    on(trigger, "click", () => (panel.hidden ? open() : close(true)));
    on(trigger, "keydown", (event) => {
      if (["ArrowDown", "ArrowUp"].includes(event.key)) {
        event.preventDefault();
        open();
      }
    });
    on(input, "input", filter);
    on(input, "keydown", (event) => {
      if (event.key === "Tab") {
        close(true);
        return;
      }
      if (event.isComposing || !["ArrowDown", "ArrowUp", "Enter", "Escape"].includes(event.key))
        return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") close(true);
      else if (event.key === "Enter") choose(index);
      else highlight(index + (event.key === "ArrowDown" ? 1 : -1));
    });
    on(list, "mousedown", (event) => event.preventDefault());
    on(list, "click", (event) => choose([...list.children].indexOf(event.target)));
    on(host, "focusout", (event) => {
      if (event.relatedTarget && !host.contains(event.relatedTarget)) close();
    });
    on(container, "click", (event) => {
      if (!host.contains(event.target)) close();
    });
    return {
      get value() {
        return selected;
      },
      set(items) {
        close();
        entries = items;
        selected = items[0]?.[0];
        trigger.textContent = items[0]?.[1] || "";
        trigger.disabled = !entries.length;
      },
    };
  }

  // Host-owned paths only. Names, versions and repository data stay text nodes.
  function extensionIcon(name) {
    var paths = {
      marketplace: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
      installed: "M12 2 3 7v10l9 5 9-5V7zM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5",
      installation: "M12 15V3M7 8l5-5 5 5M4 14v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5",
      recovery: "M3 4v6h6M3 10a9 9 0 1 1 2 8M12 7v5l3 2",
      updates: "M21 4v6h-6M3 20v-6h6M21 10a9 9 0 0 0-16-4M3 14a9 9 0 0 0 16 4",
      github: "M9 19c-5 1.5-5-2.5-7-3m14 6v-3.87a3.37 3.37 0 0 0-.94-2.61c3.14-.35 6.44-1.54 6.44-7A5.44 5.44 0 0 0 20 4.77 5.07 5.07 0 0 0 19.91 1S18.73.65 16 2.48a13.38 13.38 0 0 0-7 0C6.27.65 5.09 1 5.09 1A5.07 5.07 0 0 0 5 4.77a5.44 5.44 0 0 0-1.5 3.78c0 5.42 3.3 6.61 6.44 7A3.37 3.37 0 0 0 9 18.13V22",
      zip: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M9 3h1M10 6h1M9 9h1M10 12h1M9 15h3v3H9z",
      link: "M14 4h6v6M20 4 10 14M10 5H5a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h13a1 1 0 0 0 1-1v-5",
      repo: "M5 18V5a2 2 0 0 1 2-2h12v14H7a2 2 0 1 0 0 4h12v-4M9 7h6",
      shield: "M12 2 4 5v6q0 7 8 11 8-4 8-11V5zM8.5 11.5l2.5 2.5 5-5",
      alert: "M12 8v5m0 3v.2M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0",
      lock: "M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3M12 14v3"
    };
    var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    var path = document.createElementNS(svg.namespaceURI, "path");
    path.setAttribute("d", paths[name]);
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("class", "px-glyph px-" + name + "-glyph");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("width", "18");
    svg.setAttribute("height", "18");
    svg.append(path);
    return svg;
  }
  function sourceHeader(summary, name, label, description) {
    var copy = document.createElement("span");
    var title = document.createElement("strong");
    var detail = document.createElement("small");
    title.textContent = label;
    detail.textContent = description;
    copy.append(title, detail);
    summary.append(extensionIcon(name), copy);
  }
  var generation = 0,
    menuGeneration = 0,
    githubExpiry,
    branchEvents,
    mounted = null;
  // Only host sale lines may supply identity and price. Never use extension HTML
  // or the receipt queue for a product ticket.
  async function productLabel(workspace, input, stillCurrent) {
    const line = workspace?.presentation === 'compact' &&
      workspace.lines?.find(row => row.productId === input?.productId);
    if (!line || !/^[a-f0-9]{24}$/i.test(line.productId) || !Number.isFinite(line.sellingPrice) || line.sellingPrice < 0)
      throw Error(PosnicPro.i18n.t('lang_product_ticket_product_price', 'Select a product with a valid price in the current sale.'));
    const item = await new Promise((resolve, reject) => {
      PosnicPro.get('items/' + line.productId, result => resolve(result?.type === 'success' ? result.data : null),
        () => reject(Error(PosnicPro.i18n.t('lang_product_ticket_connection', 'Cannot load this product. Check the shop connection.'))));
    });
    const code = String(item?.barcode_id ?? '').trim();
    if (!item) throw Error(PosnicPro.i18n.t('lang_product_ticket_unavailable', 'This product is unavailable in the current shop.'));
    if (!code) throw Error(PosnicPro.i18n.t('lang_product_ticket_missing_code', 'Add a barcode to this item in Inventory before printing a ticket.'));
    if (!/^[ -~]{1,80}$/.test(code)) throw Error(PosnicPro.i18n.t('lang_product_ticket_invalid_code', 'This barcode cannot be printed as Code 128.'));
    const settings = PosnicPro.printSettings;
    if (!settings) throw Error(PosnicPro.i18n.t('lang_product_ticket_settings', 'Print settings are unavailable.'));
    await settings.ready();
    if (!stillCurrent()) throw Error(PosnicPro.i18n.t('lang_product_ticket_changed', 'The sale or shop changed. Reopen the ticket.'));
    const profile = settings.documentProfile('product-label');
    const desktop = Boolean(window.electronAPI?.printer);
    if (desktop && (!profile || profile.paperSize !== 'custom' || profile.landscape))
      throw Error(PosnicPro.i18n.t('lang_product_ticket_profile', 'In Devices & Printing → Product labels, choose a printer and the custom width and height of one label. Use portrait orientation.'));
    const width = desktop ? profile.widthMm : 50;
    const height = desktop ? profile.heightMm : 30;
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 30 || height < 22 || width > 150 || height > 150)
      throw Error(PosnicPro.i18n.t('lang_product_ticket_size', 'Choose a single label between 30 × 22 mm and 150 × 150 mm.'));
    const canvas = document.createElement('canvas');
    // JsBarcode identifiers must stay the same in every language.
    let format = 'CODE128';
    if (/^\d{13}$/.test(code)) format = 'EAN13';
    if (/^\d{8}$/.test(code)) format = 'EAN8';
    const draw = type => window.JsBarcode(canvas, code, {format:type, width:3, height:100, displayValue:false, margin:0, marginLeft:36, marginRight:36});
    try { draw(format); } catch (_) { draw('CODE128'); }
    if (canvas.width / 3 > (width - 4) * 4) throw Error(PosnicPro.i18n.t('lang_product_ticket_barcode_width', 'This barcode needs a wider label to scan reliably.'));
    const label = document.createElement('article');
    label.style.cssText = 'box-sizing:border-box;width:'+ width +'mm;height:'+ height +'mm;padding:1mm 2mm;display:grid;grid-template-rows:24% 26% 35% 15%;align-items:center;text-align:center;font-family:Arial,sans-serif;color:black;background:white;break-inside:avoid';
    function text(value, size, bold) {
      const el = document.createElement('div');
      el.style.cssText = 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;line-height:1;font-size:'+size+'mm;font-weight:'+(bold?'bold':'normal');
      el.textContent = value;
      label.appendChild(el);
    }
    text(item.name || line.description, Math.min(3.6, height * .14), true);
    const price = (PosnicPro.local.get('currencySign') || '') + line.sellingPrice.toFixed(2);
    const size = Math.min(4.6, height * .18, (width - 4) / price.length);
    if (size < 2.4) throw Error(PosnicPro.i18n.t('lang_product_ticket_price_width', 'Choose a wider label for this price.'));
    text(price, size, true);
    const img = document.createElement('img');
    img.src = canvas.toDataURL('image/png');
    img.style.cssText = 'display:block;width:100%;height:100%;min-width:0;min-height:0;image-rendering:pixelated';
    label.appendChild(img);
    text(code, Math.min(2.8, height * .11, (width-4)/code.length), false);
    const html = '<style>@page{size:'+width+'mm '+height+'mm;margin:0}html,body{margin:0;padding:0}</style>' + label.outerHTML;
    const target = {...profile, copies:1};
    return PosnicExtensionFrame.showDocument({title:PosnicPro.i18n.t('lang_product_ticket', 'Product ticket'), orderId:width+' × '+height+' mm', html,
      onPrint: desktop ? async save => {
        if (!stillCurrent()) throw Error(PosnicPro.i18n.t('lang_product_ticket_changed', 'The sale or shop changed. Reopen the ticket.'));
        return settings.printDocument('product-label', html, save, target);
      } : undefined});
  }
  async function exportReport(input) {
    if (!['csv','xls','pdf','print'].includes(input.format) || !Array.isArray(input.rows) || input.rows.length > 30 || typeof input.range !== 'string' || input.range.length > 120)
      throw Error('Invalid extension report.');
    const rows = input.rows.map(row => {
      if (!Array.isArray(row) || row.length !== 3 || row.some(cell => typeof cell !== 'string' || cell.length > 150)) throw Error('Invalid report cells.');
      return row.map(cell => /^[=+@\-\t\r]/.test(cell) ? "'" + cell : cell);
    });
    const root = document.createElement('div'); root.id='extension-report-'+crypto.randomUUID(); root.hidden=true;
    const table=document.createElement('table'); table.setAttribute('data-export-include','');
    [['Type','Currency','Amount'],...rows].forEach((row,index)=>{const tr=document.createElement('tr');row.forEach(cell=>{const td=document.createElement(index?'td':'th');td.textContent=cell;tr.appendChild(td)});table.appendChild(tr)});
    root.appendChild(table); document.body.appendChild(root);
    const meta={title:PosnicPro.i18n.t('lang_basket_review_report', 'Basket Review report'),range:input.range,filename:'basket-review-report'};
    try {
      if (input.format==='csv'||input.format==='xls') PosnicPro.reportExport[input.format](root.id,meta);
      else {
        await PosnicPro.lazy.load('jspdf');
        const C=(window.jspdf&&window.jspdf.jsPDF)||window.jsPDF||window.jspdf;
        if(typeof C!=='function')throw Error('PDF tools unavailable.');
        const doc=PosnicPro.reportExport._buildDoc(root.id,meta,C);
        if(!doc)throw Error('Report unavailable.');
        if(input.format==='pdf')doc.save(meta.filename+'.pdf');
        else await PosnicPro.printPdfDocument(doc,meta.filename,'Allow pop-ups to print the report.');
      }
      return {exported:true};
    } finally {root.remove()}
  }
  function close() {
    generation++;
    branchEvents?.abort();
    branchEvents = null;
    clearTimeout(githubExpiry);
    if (mounted) mounted.destroy();
    mounted = null;
  }
  function request(path, body, key) {
    return new Promise(function (resolve, reject) {
      PosnicPro.request(
        {
          url: "extensions/v1" + path,
          method: body ? "POST" : "GET",
          data: body ? JSON.stringify(body) : undefined,
          idempotencyKey: key,
          quietStatuses: path === '/installation/updates' && !body ? [0, 403, 404, 409, 500, 502, 503] : undefined,
        },
        resolve,
        function (xhr) {
          var detail = xhr?.responseJSON?.error;
          if (path.endsWith("/connector") && !detail?.code) {
            detail = {
              code: "EXTENSION_CONNECTION_FAILED",
              outcomeUnknown: true,
              message: "The connector response was lost. Check the original action before trying again.",
            };
          }
          var error = new Error(
            (detail && detail.message) ||
              "Unable to reach Posnic. Check the connection and retry.",
          );
          if (detail?.outcomeUnknown === true) error.outcomeUnknown = true;
          error.code = (detail && detail.code) || "EXTENSION_CONNECTION_FAILED";
          if (error.message === "extension_install_not_configured" || error.code === "extension_install_not_configured")
            error.message = "Extension installation is not configured on this host. Ask your administrator to finish setup.";
          reject(error);
        },
      );
    });
  }
  function extensionText(key, fallback) {
    return PosnicPro.i18n?.t?.(key, fallback) || fallback;
  }
  function show(title) {
    close();
    PosnicPro.HideSideBarModal();
    $(".page_loader,#osk-container").hide();
    $("#extensions,.page-title-box").show();
    $(".dashboard_img_menu").hide();
    document.querySelector("#extensions .crumbbar_padding").style.display = "";
    document.querySelector("#extensions .contentbar").style.padding = "0 10px 10px";
    document.getElementById("extensions_title").textContent = title;
    document.getElementById("extensions_status").textContent = "Loading…";
    document.getElementById("extensions_content").replaceChildren();
    return generation;
  }
  function status(value) {
    document.getElementById("extensions_status").textContent = value;
  }
  function watchExtensionBranch(checkBranch) {
    branchEvents ??= new AbortController();
    const { signal } = branchEvents;
    for (const event of ["storage", "focus", "pageshow"])
      window.addEventListener(event, checkBranch, { signal });
    // The branch picker changes local storage in this window, which does
    // not receive a browser storage event for its own write.
    if (window.jQuery) {
      const page = window.jQuery(document);
      const changed = () => { checkBranch(); };
      page.on("posnic:branch-changed", changed);
      signal.addEventListener("abort", () => page.off("posnic:branch-changed", changed), { once: true });
    }
  }
  function stockReview(body, current) {
    const t = (key, fallback) => PosnicPro.i18n?.t?.("lang_extension_stock_" + key, fallback) || fallback;
    const endpoint = "/installation/stock-recovery";
    const el = (tag, text, css) => {
      const node = document.createElement(tag);
      node.textContent = text;
      if (css) node.className = css;
      return node;
    };
    const button = (text, click, primary) => {
      const control = el("button", text, "btn mb-2 " + (primary ? "btn-primary" : "btn-light"));
      control.type = "button";
      control.onclick = click;
      return control;
    };
    const entry = button(t("open", "Review stock sync"), () => load());
    entry.classList.add("mr-2");
    const back = () => PosnicPro.extensions.showDataTablePage("recovery", null, "stock");
    const pending = t("pending", "Waiting for confirmation");
    const refresh = t("refresh", "Refresh stock");
    let view = 0;
    let invalidated = false;
    function checkBranch() {
      if (invalidated || !body.isConnected) return false;
      try {
        current();
        return true;
      } catch {
        invalidated = true;
        ++view;
        const notice = el("p", t("branch_changed", "The branch changed. Reopen stock review for the current branch."), "px-stock-tip");
        notice.setAttribute("role", "alert");
        notice.dir = "auto";
        notice.tabIndex = -1;
        body.replaceChildren(notice, button(t("back", "Back to Recovery"), back));
        notice.focus();
        return false;
      }
    }
    async function load(after) {
      const version = ++view;
      if (!checkBranch()) return;
      if (version === 1) {
        watchExtensionBranch(checkBranch);
      }
      const heading = el("h5", t("heading", "Stock sync"));
      heading.tabIndex = -1;
      const message = el("p", t("checking", "Checking this till…"), "px-stock-tip");
      message.setAttribute("role", "status");
      const exit = button(t("back", "Back to Recovery"), back);
      body.classList.add("px-cash");
      body.replaceChildren(heading, message, exit);
      heading.focus();
      try {
        if (view !== version || !checkBranch()) return;
        const data = await request(endpoint + (after ? "?after=" + encodeURIComponent(after) : ""));
        if (view !== version || !checkBranch()) return;
        const items = data.items;
        const header = el("div", "", "px-stock-head");
        const title = el("div", "");
        header.append(title);
        heading.before(header);
        title.append(heading, el("bdi", data.branch));
        heading.focus();
        const controls = el("div", "", "d-flex flex-wrap");
        header.append(button(refresh, () => load()));
        controls.append(exit);
        body.append(controls);
        const edits = data.names || [];
        if (!items.length && !edits.length) {
          message.textContent = t("empty", "No pending extension stock changes on this till.");
          return;
        }
        message.textContent = !items.length ? t("compare", "Compare the names and quantities with the shop records. Do not repeat a sale.") : t("help", "Check the original sales and stock records before retrying. Requesting sync does not change quantities or repeat a sale.");
        const list = el("ul", "", "list-unstyled");
        body.insertBefore(list, controls);
        if (edits.length) {
          const format = new Intl.NumberFormat(document.documentElement.lang || undefined, { maximumFractionDigits: 3 });
          const waiting = t("matching", "Waiting for a matching sync. Refresh after reconnecting.");
          list.before(el("h6", t("names", "Item name conflicts")));
          for (const edit of edits) {
            const row = el("li", "", "px-stock-row");
            const info = el("div", "", "px-stock-info");
            const compare = (label, name, quantity) => {
              const line = el("div", label + " ");
              line.append(el("bdi", name, "font-weight-bold"), " · ", el("bdi", format.format(quantity)));
              info.append(line);
            };
            compare(t("balance", "On this till"), edit.localName, edit.localQuantity);
            compare(t("cloud", "In the cloud"), edit.cloudName, edit.cloudQuantity);
            const state = el("p", edit.approved ? waiting : t("overwrite", "If approved, the next matching sync replaces this till’s name and quantity with the cloud values."));
            state.setAttribute("role", "status");
            info.append(state);
            row.append(info);
            if (data.canReview && !edit.approved) {
              const cancel = button(t("cancel", "Cancel"), () => {
                cancel.replaceWith(choose);
                confirm.remove();
                choose.focus();
              });
              const confirm = button(t("confirm", "Discard local name"), async () => {
                if (confirm.disabled || !row.isConnected || view !== version) return;
                confirm.disabled = cancel.disabled = true;
                try {
                  if (view !== version || !checkBranch()) return;
                  const reply = await request(endpoint, { action: "use_cloud_name", id: edit.id, revision: edit.revision });
                  if (view !== version || !checkBranch()) return;
                  if (!reply.approved) throw new Error();
                  state.textContent = waiting;
                } catch {
                  if (view !== version || !checkBranch()) return;
                  state.textContent = t("approval_unknown", "Approval unconfirmed. Refresh stock before trying again.");
                }
                state.tabIndex = -1;
                state.focus();
                cancel.remove();
                confirm.remove();
              }, true);
              const choose = button(t("use", "Use cloud name"), () => {
                choose.replaceWith(cancel, confirm);
                cancel.focus();
              });
              row.append(choose);
            }
            list.append(row);
          }
        }
        for (const item of items) {
          const row = el("li", "", "px-stock-row");
          const line = el("div", "", "px-stock-info");
          line.append(el("bdi", item.name || item.id, "font-weight-bold me-2"));
          const quantity = item.quantity == null ? "—" : new Intl.NumberFormat(document.documentElement.lang || undefined, { maximumFractionDigits: 3 }).format(item.quantity);
          const value = el("span", t("balance", "On this till") + " ");
          value.append(el("bdi", quantity));
          row.append(line, value);
          const state = el("p", item.state === "review"
            ? t("review", "Stock needs review. Compare this till with the shop records. Keep the queue and contact your administrator.")
            : item.state === "retry" ? t("retry", "The last upload failed. Check the connection before retrying.")
              : item.state === "queued" ? t("queued", "Queued for sync") : pending, "mb-2");
          state.setAttribute("role", "status");
          line.append(state);
          if (data.canRetry && ["retry", "pending"].includes(item.state)) {
            const sync = button(t("request", "Request sync"), async () => {
              if (sync.disabled || !row.isConnected) return;
              sync.disabled = true;
              try {
                if (view !== version || !checkBranch()) return;
                const reply = await request(endpoint, { id: item.id, revision: item.revision });
                if (view !== version || !checkBranch()) return;
                if (reply.queued !== true) throw new Error();
                state.textContent = t("requested", "Sync requested. Refresh stock to check for confirmation.");
              } catch {
                if (view !== version || !checkBranch()) return;
                state.textContent = t("changed", "Sync request unconfirmed. Refresh stock and check the branch before trying again.");
              }
            }, true);
            sync.setAttribute("aria-label", t("request", "Request sync") + " · " + (item.name || item.id));
            row.append(sync);
          }
          list.append(row);
        }
        if (data.more) controls.prepend(button(t("next", "Next items"), () => load(items.at(-1).id)));
      } catch {
        if (view !== version || !checkBranch()) return;
        message.textContent = t("failed", "Stock review unavailable. Check the branch, connection and item permissions.");
        exit.before(button(refresh, () => load(after)));
      }
    }
    return entry;
  }
  function recoveryAmount(entry, value, locale) {
    const digits = entry.currencyDigits;
    const minor = String(value).padStart(digits + 1, "0");
    const exact = digits ? minor.slice(0, -digits) + "." + minor.slice(-digits) : minor;
    return new Intl.NumberFormat(locale, { style: "currency", currency: entry.currencyCode,
      currencyDisplay: "code", minimumFractionDigits: digits, maximumFractionDigits: digits })
      .format(exact);
  }

  function paymentRecovery(body, item, current, terminal) {
    const amount = (entry, value) => recoveryAmount(entry, value, locale);
    const t = (key, fallback) => PosnicPro.i18n?.t?.("lang_extension_cash_" + key, fallback) || fallback;
    const endpoint = terminal ? "/installation/terminal-recovery" : "/installation/cash-recovery";
    const openLabel = terminal ? t("terminal_open", "Review terminal sales") : t("open", "Review cash sales");
    const reviewLabel = terminal ? t("terminal_title", "Review terminal sale") : t("title", "Review cash sale");
    const el = (tag, text, css) => {
      const node = document.createElement(tag);
      if (css) node.className = css;
      node.textContent = text;
      return node;
    };
    const action = (text, fn, primary) => {
      const button = el("button", text, "btn mb-2 " + (primary ? "btn-primary" : "btn-light"));
      button.type = "button";
      button.style.cssText = "white-space:normal;min-height:44px;margin-inline-end:.5rem;max-width:100%";
      button.onclick = fn;
      return button;
    };
    const back = () => PosnicPro.extensions.showDataTablePage("recovery", null, item.id);
    let branchName = "";
    const screen = (text) => {
      const heading = el("h5", text);
      heading.tabIndex = -1;
      body.classList.add("px-cash");
      const context = el("div", "", "mb-3");
      if (branchName) context.append(el("bdi", branchName), " · ");
      context.append(el("bdi", item.id));
      body.replaceChildren(heading, context);
      heading.focus();
    };
    const stop = (text) => {
      screen(t("check", "Check the original sale"));
      const alert = el("p", text, "alert alert-warning");
      alert.setAttribute("role", "alert");
      body.append(alert, action(t("back", "Back to Recovery"), back));
    };
    const paymentWarning = () => terminal ? t("terminal_unknown", "Check the sales journal and terminal receipt. Do not take another payment.") : t("unknown", "Payment status is uncertain. Check the sale and till records before continuing. Do not collect cash again.");
    const uncertain = () => stop(paymentWarning());
    let invalidated = false;
    function checkBranch() {
      if (invalidated || !body.isConnected) return false;
      try {
        current();
        return true;
      } catch {
        // Ignore this view's replies even if the operator switches back.
        invalidated = true;
        branchName = "";
        const notice = el("p", t("branch_changed", "The branch changed. Check the original branch before continuing.") + " " + paymentWarning(), "alert alert-warning");
        notice.setAttribute("role", "alert");
        notice.tabIndex = -1;
        notice.dir = "auto";
        body.replaceChildren(notice, action(t("back", "Back to Recovery"), back));
        notice.focus();
        return false;
      }
    }
    const locale = document.documentElement.lang || undefined;
    function detail(entry, tender) {
      if (!checkBranch()) return;
      screen(reviewLabel);
      const summary = el("dl", "");
      function field(label, value) {
        const dd = el("dd", "");
        dd.append(el("bdi", value));
        const row = el("div", "");
        row.append(el("dt", label), dd);
        summary.append(row);
      }
      field(t("sale", "Sale reference"), entry.saleId);
      field(t("created", "Started"), new Date(entry.createdAt).toLocaleString(locale));
      field(t("due", "Sale total"), amount(entry, entry.valueMinor));
      body.append(summary);
      const received = t("received", "Cash received");
      if (!terminal && tender === undefined && !entry.resume) {
        const label = el("label", received + " (" + entry.currencyCode + ")", "d-block");
        const input = el("input", "", "form-control mt-1");
        input.type = "text";
        input.inputMode = "decimal";
        input.autocomplete = "off";
        input.maxLength = 20;
        label.append(input);
        const error = el("p", "", "text-danger");
        error.id = "px-cash-error";
        input.setAttribute("aria-describedby", error.id);
        input.oninput = () => { input.removeAttribute("aria-invalid"); error.textContent = ""; };
        error.setAttribute("role", "alert");
        const review = () => {
          const formatter = new Intl.NumberFormat(locale, { useGrouping: false });
          const decimal = formatter.formatToParts(1.1).find(part => part.type === "decimal").value;
          let raw = input.value.trim();
          for (let i = 0; i < 10; ++i) raw = raw.split(formatter.format(i)).join(String(i));
          const parts = raw.split(decimal);
          const digits = entry.currencyDigits;
          const value = Number(parts[0] + (parts[1] || "").padEnd(digits, "0"));
          if (parts.length > 2 || !parts.every(part => /^[0-9]+$/.test(part)) ||
              (parts[1] || "").length > digits || !Number.isSafeInteger(value) || value < entry.valueMinor) {
            error.textContent = t("invalid", "Enter at least the sale total using the currency precision shown, without grouping separators.");
            input.setAttribute("aria-invalid", "true");
            input.focus();
            return;
          }
          detail(entry, value);
        };
        body.append(el("p", t("verify", "Verify cash already received with the cashier. Do not take another payment.")),
          label, error, action(t("review", "Review amount"), review, true),
          action(t("cancel", "Cancel"), back));
        input.focus();
        return;
      }
      if (terminal) {
        const split = entry.method === "split";
        if ((!split && entry.method !== "card") || !Number.isSafeInteger(entry.cardMinor) ||
            entry.cardMinor <= 0 || (split && (!Number.isSafeInteger(entry.cashMinor) || entry.cashMinor <= 0 ||
              !Number.isSafeInteger(entry.tenderMinor) || entry.tenderMinor < entry.cashMinor)) ||
            entry.cardMinor + (split ? entry.cashMinor : 0) !== entry.valueMinor) return uncertain();
        if (entry.provider === "dojo")
          field(t("provider", "Payment provider"), t("dojo_capture", "Dojo · Capture recorded locally"));
        field(t("terminal_card", "Card payment"), amount(entry, entry.cardMinor));
        if (split) field(t("terminal_cash", "Cash payment"), amount(entry, entry.cashMinor));
      }
      if (entry.resume || terminal) tender = entry.tenderMinor;
      if (!terminal || entry.method === "split") {
        field(received, amount(entry, tender));
        field(t("change", "Change due"), amount(entry, tender - (terminal ? entry.cashMinor : entry.valueMinor)));
      }
      const label = el("label", "", "px-attest mb-3");
      const check = document.createElement("input");
      check.type = "checkbox";
      label.append(check, " " + (terminal ? t("terminal_verified", "I checked the approved terminal receipt and any cash received. Do not charge again.") : t("verified", "I verified the sale and cash received. No new payment is needed.")));
      const submit = action(terminal || entry.resume ? t("resume", "Finish interrupted sale") : t("record", "Record cash sale"), async () => {
        if (!check.checked || check.disabled || submit.disabled) return;
        if (!checkBranch()) return;
        submit.disabled = check.disabled = cancel.disabled = true;
        const note = el("p", t("saving", "Checking the sale…"));
        note.setAttribute("role", "status");
        body.append(note);
        try {
          const result = await request(endpoint, {
            id: item.id, paymentId: entry.paymentId, confirmation: entry.confirmation,
            ...(terminal ? { receiptVerified: true } : { cashReceived: true, tenderMinor: tender }),
          });
          if (!checkBranch()) return;
          if (result.status !== "paid" || result.saleId !== entry.saleId ||
              (!terminal && result.changeMinor !== tender - entry.valueMinor)) return uncertain();
          screen(terminal ? t("terminal_saved", "Terminal sale recorded") : t("saved", "Cash sale recorded"));
          body.append(summary, el("p", t("reconcile", "Match the saved sale to the original basket before re-enabling the extension. Do not check out this basket again.")),
            action(t("back", "Back to Recovery"), back));
        } catch { if (checkBranch()) uncertain(); }
      }, true);
      const cancel = action(t("cancel", "Cancel"), back);
      submit.disabled = true;
      check.onchange = () => { submit.disabled = check.disabled || !check.checked; };
      body.append(label, submit, cancel);
    }
    return action(openLabel, async () => {
      try {
        if (!checkBranch()) return;
        watchExtensionBranch(checkBranch);
        screen(terminal ? t("saving", "Checking the sale…") : t("loading", "Checking cash sales…"));
        const data = await request(endpoint + "?id=" + encodeURIComponent(item.id));
        if (!checkBranch()) return;
        branchName = data.branch;
        screen(openLabel);
        if (!data.items.length) body.append(el("p", terminal ? t("terminal_empty", "No authorized terminal sales to finish. Check any uncertain payment with the provider.") : t("empty", "No eligible cash sales found. Check the original sale before assuming it was paid.")));
        if (data.needsReview) body.append(el("p", t("more", "Some records need separate review. Check the till journal."), "alert alert-warning"));
        for (const entry of data.items) {
          const row = el("div", "", "border-top pt-3 pb-2");
          row.append(el("strong", amount(entry, entry.valueMinor), "d-block"),
            el("span", new Date(entry.createdAt).toLocaleString(locale), "d-block"),
            el("bdi", entry.saleId, "d-block mb-2"),
            action(reviewLabel, () => detail(entry)));
          body.append(row);
        }
        body.append(action(t("back", "Back to Recovery"), back));
      } catch {
        if (checkBranch()) stop(terminal ? t("terminal_unavailable", "Terminal recovery is unavailable. Check your branch and sales permissions.") : t("unavailable", "Cash recovery is unavailable. Check your branch and sales permissions."));
      }
    });
  }

  async function installationControls(run, marketplace, recovery, directory, recoveryId, uploadOnly) {
    var openingBranch = String(PosnicPro.local.get("branch_id_set") || "");
    var state = await request("/installation/status");
    if (run !== generation) return;
    if (openingBranch !== String(PosnicPro.local.get("branch_id_set") || "")) {
      status("The shop changed. Reopen Extensions before installing.");
      return;
    }
    var section = document.createElement("section");
    section.className = "card mt-3";
    section.style.maxWidth = "640px";
    section.style.width = "100%";
    var body = document.createElement("div");
    body.className = "card-body";
    section.append(body);
    var heading = document.createElement("h5");
    heading.textContent = recovery ? extensionText("lang_extension_recovery", "Recovery") : marketplace ? "Explore extensions" : state.safeMode ? "Extension safe mode" : "Install or update an extension";
    if (state.safeMode && !document.getElementById("extensions_safe_notice")) {
      var warning = document.createElement("p");
      warning.textContent = "Extensions and connectors are paused. Review any queued installation before restarting normally from the Posnic tray menu.";
      body.append(warning);
    }
    body.append(heading);
    var note = document.createElement("p");
    note.setAttribute("role", "status");
    body.append(note);
    document.getElementById("extensions_content").append(section);
    var issue = state.unavailableReason === "queue"
      ? "Posnic cannot read the installation queue. Leave it in place and ask your administrator to check it before restarting normally."
      : state.unavailableReason === "status"
        ? "Posnic could not check the pending installation. Reopen Extensions to try again."
        : state.unavailableReason === "configuration"
          ? "Posnic cannot access the extension setup. Ask your administrator to check the package folder and signing key."
          : "";
    if (!state.available && !recovery) {
      note.textContent = issue || "Extension installation is not configured on this host. Contact your installation administrator.";
      return;
    }
    if (state.busy && !recovery) {
      note.textContent = state.pending
        ? state.pending.id +
          " " +
          state.pending.version +
          " is ready to install. Finish any open sale, then right-click the Posnic icon beside the Windows clock and choose Restart App. Clicking X only hides Posnic; it does not restart it."
        : "An installation is queued for another shop on this host.";
      if (state.withdrawal) note.textContent = state.withdrawal.id + " " + state.withdrawal.version +
        " is queued for all approving branches. You can withdraw your approval before restart.";
      if (state.queueStatus === "recovering") {
        note.textContent = "An interrupted installation needs recovery. Restart Posnic to resume it before changing approvals.";
        return;
      }
      if (state.queueStatus === "waiting-network")
        note.textContent = "Waiting for assignment confirmation. Check the till’s connection and pairing, then restart Posnic. The queued version has not been applied.";
      if (state.queueStatus === "waiting-kit")
        note.textContent = "The offline setup kit could not be verified. Restore a valid signed kit and restart Posnic.";
      if (state.queueStatus === "waiting-setup")
        note.textContent = "Finish setting up this till and its extension source, then restart Posnic to confirm the assignment.";
      if (state.queueStatus === "waiting-checkout") {
        var guidance = "Resolve pending payments before restarting Posnic. Do not charge again.";
        note.textContent = PosnicPro.i18n?.t?.("lang_extension_checkout_pending", guidance) || guidance;
      }
      var waiting = state.queueStatus === "waiting-network" || state.queueStatus === "waiting-kit";
      if (waiting || state.queueStatus === "waiting-checkout" || state.queueStatus === "waiting-setup" || state.queueStatus === "review-required") {
        var explanation = note.textContent;
        note.replaceChildren();
        var queued = state.pending || state.withdrawal;
        var installed = queued && (directory || []).find(function (item) {
          return item.id === queued.id && item.installed !== false && item.version;
        });
        note.className = "alert alert-warning";
        if (queued) {
          var blockedRelease = document.createElement("strong");
          blockedRelease.className = "d-block mb-2";
          blockedRelease.textContent = queued.id + " " + queued.version + " · Installation paused";
          note.append(blockedRelease);
        }
        if (installed) {
          var previous = document.createElement("span");
          previous.className = "d-block mb-2";
          previous.textContent = "Installed in this branch · " + installed.version;
          note.append(previous);
        }
        var mismatch = state.queueReason === "incompatible-host";
        if (mismatch) {
          var hint = "A selected package is incompatible with this version of Posnic. Choose a compatible release.";
          explanation = PosnicPro.i18n?.t?.("lang_extension_host_mismatch", hint) || hint;
        }
        if (mismatch || state.queueStatus !== "review-required") {
          var result = document.createElement("span");
          if (mismatch || state.queueStatus === "waiting-checkout") {
            result.className = "d-block";
            result.dir = "auto";
            result.style.textAlign = "start";
          }
          result.textContent = explanation;
          note.append(result);
        }
        else note.append("Release approval changed or could not be verified. The queued version has not been applied. " +
          (state.withdrawal ? "Withdraw your approval and review the release again." : "Cancel the queued installation and review the release again."));
      }
      if (waiting && state.pending && !state.safeMode && !state.sharedQueue) {
        var check = document.createElement("button");
        check.className = "btn btn-primary mr-2";
        check.textContent = state.queueStatus === "waiting-kit" ? "Check signed kit" : "Check connection";
        check.onclick = async function () {
          if (run !== generation || openingBranch !== String(PosnicPro.local.get("branch_id_set") || "")) {
            result.textContent = "The shop changed. Reopen Extensions.";
            return;
          }
          check.disabled = cancel.disabled = true;
          note.className = "alert alert-warning";
          blockedRelease.textContent = queued.id + " " + queued.version + " · Installation paused";
          result.textContent = "Checking the queued assignment…";
          try {
            var reply = await request("/installation/check-paused-assignment", state.pending);
            if (run !== generation || openingBranch !== String(PosnicPro.local.get("branch_id_set") || "")) {
              result.textContent = "The shop changed. Reopen Extensions.";
              return;
            }
            if (reply.state === "confirmed") {
              blockedRelease.textContent = queued.id + " " + queued.version + " · Pending restart";
              note.className = "alert alert-success";
            }
            result.textContent = reply.state === "confirmed"
              ? "Assignment confirmed. Finish open sales and choose Restart App from the Posnic tray menu. Posnic will check again before installation."
              : reply.state === "offline" ? "Still offline. Check the till’s connection and pairing before restarting."
              : reply.state === "missing-kit" ? "Kit unavailable. Reconnect the signed kit for this branch before restarting."
              : "The assignment could not be confirmed. Reopen Extensions and review the queued package.";
          } catch (error) {
            result.textContent = error.message;
          } finally {
            check.disabled = cancel.disabled = false;
          }
        };
        body.append(check);
      }
      if (state.pending || state.withdrawal) {
        var cancel = document.createElement("button");
        cancel.className = "btn btn-light";
        cancel.textContent = state.withdrawal ? "Withdraw branch approval" : "Cancel queued installation";
        cancel.onclick = async function () {
          if (run !== generation || openingBranch !== String(PosnicPro.local.get("branch_id_set") || "")) {
            note.textContent = "The shop changed. Reopen Extensions before installing.";
            return;
          }
          cancel.disabled = true;
          if (check) check.disabled = true;
          try {
            await request(state.withdrawal ? "/installation/withdraw-shared" : "/installation/cancel", state.withdrawal || {});
            if (run === generation) await PosnicPro.extensions.showDataTablePage("installation");
          } catch (error) {
            if (check) {
              check.disabled = false;
              note.className = "alert alert-warning";
              result.textContent = error.message;
            } else note.textContent = error.message;
            cancel.disabled = false;
          }
        };
        body.append(cancel);
      }
      return;
    }
    var pinnedBranch = openingBranch;
    if (recovery) {
      note.textContent = extensionText("lang_extension_recovery_guidance", "Disable a tool without deleting data or review a previous version. Complete open sales first.") + (state.safeMode ? "" : " " + extensionText("lang_extension_recovery_restart", "If startup fails, choose Restart without extensions."));
      var stopOnly = !state.available || state.busy;
      if (stopOnly) note.textContent = state.busy
        ? extensionText("lang_extension_recovery_busy", "An installation is pending. Finish open sales before disabling a tool. Check Install or update before restarting.")
        : extensionText("lang_extension_recovery_unavailable", "Installation is unavailable. You can still disable a tool and retain its data.");
      if (issue) note.textContent = issue + " " + extensionText("lang_extension_recovery_retention", "You can still disable a tool and retain its data.");
      var inventory = await request("/installation/recovery");
      current();
      if (!inventory.items.length) note.textContent = (issue ? issue + " " : "") +
        extensionText("lang_extension_recovery_empty", "No installed extensions need recovery in this shop.");
      if (inventory.canReviewStock) {
        section.style.maxWidth = "none";
        const review = stockReview(body, current);
        body.classList.add("px-cash");
        if (!inventory.items.length && !issue) note.textContent = PosnicPro.i18n?.t?.("lang_extension_stock_intro", "Review pending stock changes on this till, even after an extension is removed.") || "Review pending stock changes on this till, even after an extension is removed.";
        const summary = document.createElement("div");
        summary.className = "px-stock-row";
        const notice = document.createElement("div");
        notice.className = "px-stock-info";
        notice.setAttribute("role", "status");
        summary.append(notice, review);
        body.append(summary);
        request("/installation/stock-recovery").then(function (data) {
          current();
          if (!summary.isConnected) return;
          const pending = data.items.length > 0 || !!data.names?.length;
          const key = pending ? "lang_extension_stock_waiting" : "lang_extension_stock_empty";
          const text = pending ? "Stock changes are waiting for confirmation." : "No pending extension stock changes on this till.";
          notice.textContent = PosnicPro.i18n?.t?.(key, text) || text;
          if (pending) review.classList.replace("btn-light", "btn-primary");
        }).catch(function () {
          const text = "Open stock review to check sync status.";
          notice.textContent = PosnicPro.i18n?.t?.("lang_extension_stock_unknown", text) || text;
        });
        if (recoveryId === "stock") review.focus();
      }
      inventory.items.forEach(function (item) {
        var panel = document.createElement("div");
        panel.className = "border rounded p-3 mb-2";
        var title = document.createElement("strong");
        title.textContent = item.id + (item.version ? " · " + item.version : "");
        panel.setAttribute("role", "group");
        panel.setAttribute("aria-label", extensionText("lang_extension_recovery_for", "Recovery for {id}").replace("{id}", () => item.id));
        var message = document.createElement("p");
        message.setAttribute("role","status");
        message.textContent = item.enabled ? (state.safeMode ? extensionText("lang_extension_recovery_paused", "Paused · enabled on normal startup") : extensionText("lang_enabled", "Enabled")) : extensionText("lang_extension_recovery_disabled", "Disabled · data retained");
        panel.append(title,message);
        body.append(panel);
        function recoveryAction(label,action) {
          var button = document.createElement("button");
          button.className = "btn btn-light mr-2 mb-2";
          button.textContent = label;
          button.onclick = async function () {
            try {
              current();
              button.disabled = true;
              var staged = action === "repair" ?
                await request("/installation/updates",{id:item.id,repair:true}) :
                await request("/installation/recovery",{id:item.id,action:action});
              current();
              if (action === "disable") {
                await PosnicPro.extensions.showDataTablePage("recovery", null, item.id);
              } else if (staged.accessReview) {
                reviewAccess(staged,panel,button);
                button.focus();
              } else {
                await PosnicPro.extensions.showDataTablePage("installation");
              }
            } catch(error) {
              message.textContent = error.message;
              button.disabled = false;
            }
          };
          panel.append(button);
        }
        if (item.busy) {
          const required = item.requiredPackage;
          const label = (key, fallback) => PosnicPro.i18n?.t?.(key, fallback) || fallback;
          if (item.paymentReview && inventory.canRecoverCash === true) {
            const warning = document.createElement("div");
            warning.className = "alert alert-warning";
            warning.setAttribute("role", "alert");
            warning.style.overflowWrap = "anywhere";
            panel.append(warning);
            const history = [null];
            function renderPage(review) {
              const incomplete = review.more && (!review.next || review.items.length < 10);
              warning.textContent = !incomplete && review.items.every(entry => entry.cash)
                ? label("lang_extension_cash_unknown", "Payment status is uncertain. Check the sale and till records before continuing. Do not collect cash again.")
                : label("lang_extension_cash_terminal_unknown", "Check the sales journal and terminal receipt. Do not take another payment.");
              const locale = document.documentElement.lang || undefined;
              for (const entry of review.items) {
                const line = document.createElement("div");
                line.className = "mt-3 pt-2 border-top";
                const ref = document.createElement("bdi");
                ref.className = "d-block text-monospace mb-1";
                ref.style.fontSize = "0.8125rem";
                ref.dir = "ltr";
                ref.textContent = entry.saleId;
                const total = document.createElement("bdi");
                total.textContent = recoveryAmount(entry, entry.valueMinor, locale);
                total.className = "font-weight-bold";
                line.append(label("lang_extension_cash_sale", "Sale reference"), ref,
                  label("lang_extension_cash_due", "Sale total"), " ", total);
                warning.append(line);
              }
              if (incomplete) {
                const more = document.createElement("div");
                more.textContent = label("lang_extension_cash_more", "Some records need separate review. Check the till journal.");
                warning.append(more);
              }
              function navigate(text, cursor, forward) {
                const button = document.createElement("button");
                button.type = "button";
                button.className = "btn btn-light mt-2";
                button.style.minHeight = "44px";
                button.textContent = text;
                button.onclick = async () => {
                  try {
                    current();
                    warning.replaceChildren();
                    warning.setAttribute("aria-busy", "true");
                    const data = await request("/installation/recovery?review=" + encodeURIComponent(item.id) +
                      (cursor ? "&after=" + encodeURIComponent(cursor) : ""));
                    current();
                    if (!panel.isConnected) return;
                    const page = data.items.find(row => row.id === item.id)?.paymentReview;
                    if (!data.canRecoverCash || !page) return clearReview();
                    if (forward) history.push(cursor);
                    else history.pop();
                    renderPage(page);
                    panel.tabIndex = -1;
                    panel.focus();
                  } catch {
                    clearReview();
                  } finally {
                    warning.removeAttribute("aria-busy");
                  }
                };
                warning.append(button);
              }
              if (history.length > 1)
                navigate(label("lang_previous_page", "Previous page"), history[history.length - 2], false);
              if (review.next) navigate(label("lang_next_page", "Next page"), review.next, true);
            }
            renderPage(item.paymentReview);
            if (!branchEvents) {
              watchExtensionBranch(() => {
                try { current(); } catch { clearReview(); }
              });
            }
          } else message.textContent += " · " + (required?.mismatch
            ? label("lang_extension_recovery_hold", "Unfinished operation. Do not repeat the transaction.")
            : label("lang_extension_recovery_unfinished", "Unfinished operation. Check the original transaction before retrying."));
          if (required) {
            const detail = document.createElement("div");
            detail.className = "mb-3";
            if (required.mismatch) {
              const warning = document.createElement("strong");
              warning.className = "d-block";
              warning.textContent = label("lang_extension_recovery_mismatch", "The installed package differs. Restore the original approved package before resuming.");
              detail.append(warning);
            }
            const version = document.createElement("bdi");
            version.dir = "ltr";
            version.textContent = required.version;
            detail.append(label("lang_extension_recovery_required_version", "Required version"), " ", version);
            const identity = document.createElement("small");
            identity.className = "d-block";
            if (required.packageDigest) {
              const hash = document.createElement("bdi");
              hash.dir = "ltr";
              hash.className = "d-block text-monospace";
              hash.textContent = required.packageDigest;
              identity.append(label("lang_extension_recovery_digest", "Manifest SHA-256"), " ", hash);
            } else {
              identity.textContent = label("lang_extension_recovery_legacy", "Only the version was saved. Verify the original package before resuming.");
            }
            detail.style.overflowWrap = "anywhere";
            detail.append(identity);
            panel.append(detail);
          }
          function clearReview() {
            if (run !== generation || !panel.isConnected) return;
            note.textContent = label("lang_extension_cash_more", "Some records need separate review. Check the till journal.");
            body.replaceChildren(heading, note, refresh);
            refresh.onclick = () => PosnicPro.extensions.showDataTablePage("recovery");
            refresh.focus();
          }
          var refresh = document.createElement("button");
          refresh.className = "btn btn-light mr-2 mb-2";
          refresh.textContent = item.paymentReview ? label("lang_refresh", "Refresh") :
            label("lang_extension_recovery_refresh", "Refresh status");
          refresh.onclick = function () {
            try { current(); } catch { return clearReview(); }
            return PosnicPro.extensions.showDataTablePage("recovery", null, item.id);
          };
          panel.append(refresh);
        } else {
          if (!item.enabled && inventory.canRecoverCash === true)
            panel.append(paymentRecovery(body, item, current, false));
          if (!item.enabled && inventory.canRecoverTerminal === true)
            panel.append(paymentRecovery(body, item, current, true));
          if (item.enabled) recoveryAction(extensionText("lang_extension_recovery_disable", "Disable and retain data"),"disable");
          else if (!stopOnly && !state.safeMode) recoveryAction(extensionText("lang_extension_recovery_repair", "Check for repair"),"repair");
          if (!stopOnly) recoveryAction(extensionText("lang_extension_recovery_previous", "Review previous version"),"previous");
        }
        if (item.id === recoveryId) {
          panel.tabIndex = -1;
          panel.focus();
        }
      });
      return;
    }
    if (marketplace) {
      section.style.maxWidth = "none";
      heading.textContent = "Explore extensions";
      note.textContent = "Loading the signed catalogue…";
      section.classList.add("px-market");
      function element(tag, css, label) {
        var node = document.createElement(tag);
        node.className = css || "";
        if (label) node.textContent = label;
        return node;
      }
      function command(label, fn, css) {
        var button = element("button", css || "btn btn-light", label);
        button.type = "button";
        button.onclick = fn;
        return button;
      }
      function shortcut(label, target) {
        return command(label, async function () {
          current();
          await PosnicPro.extensions.showDataTablePage(target === "px-upload" ? "upload" : "installation");
          var panel = document.getElementById(target);
          if (panel) {
            panel.querySelector("input").focus();
          }
        });
      }
      var actions = element("div", "px-bar");
      actions.append(heading);
      if (state.github) actions.append(shortcut("Connect GitHub", "px-repository"));
      actions.append(shortcut("Upload ZIP", "px-upload"));
      var tools = element("div", "px-bar");
      var query = element("input", "form-control");
      query.type = "search";
      query.placeholder = "Search by extension, publisher or category";
      query.setAttribute("aria-label", "Search marketplace");
      var grid = element("div", "px-grid");
      var featured = element("div", "px-feature");
      featured.hidden = true;
      tools.append(query);
      body.append(actions, featured, tools, note, grid);
      try {
        var catalogue = await request("/installation/marketplace");
        current();
        var entries = catalogue.listings || [];
        var choices = catalogue.choices;
        function tillChoice(card, item, choice) {
          var assigned = choice && choice.assigned;
          var row = document.createElement("div");
          row.className = "border-top pt-2 mt-2";
          var info = document.createElement("p");
          info.className = "small mb-2";
          info.setAttribute("role","status");
          var tills = choices.tills || [];
          var selected = new Set();
          var picker;
          function tillName(till) { return till.name + " · " + till.id.slice(-6); }
          info.textContent = assigned ? "Assigned to " + choices.branch + (choice.targets ? " · " + choice.selectedCount + " selected" : " tills") + " · " + choice.version :
            "Offer this version to linked tills in " + choices.branch + ". Access still needs approval.";
          if (assigned && choice.selectionInvalid) {
            var selectionWarning = "The saved till selection is invalid. Stop future delivery, then select the tills again.";
            info.textContent = PosnicPro.i18n?.t?.("lang_extension_invalid_till_selection", selectionWarning) || selectionWarning;
          }
          if (assigned && !choice.selectionInvalid && (tills.length || choice.selectedCount)) {
            var delivery = document.createElement("details");
            delivery.className = "mb-2 small";
            var summary = document.createElement("summary");
            summary.textContent = "Till status";
            delivery.append(summary);
            tills.filter(function (t) {return !choice.targets || choice.targets.includes(t.id);}).forEach(function (t) {
              var report = (choice.reports || []).find(function (v) {return v.till === t.id;});
              var line = document.createElement("p");
              line.className = "my-1";
              var last = report && new Date(report.reportedAt);
              var stale = last && Date.now() - last.getTime() > 86400000;
              line.textContent = tillName(t) + " · " + (report ? (stale ? "Last reported " : "") + report.state.replace(/-/g," ") +
                (report.connector ? " · Connector process " + report.connector.replace(/-/g," ") : "") +
                " · " + last.toLocaleString() : "Awaiting report");
              if (stale) line.className += " text-muted";
              delivery.append(line);
            });
            if (choice.targets && choice.selectedCount > choice.targets.length)
              delivery.append(document.createTextNode("Some selected tills have not checked in recently or are no longer linked."));
            row.append(delivery);
          }
          var action = document.createElement("button");
          action.className = "btn btn-outline-primary mb-2";
          action.textContent = assigned ? "Stop future delivery" : "Assign to branch tills";
          describeListing(action, item);
          function confirmChoice(targeted) {
            var original = info.textContent;
            action.disabled = true;
            if (picker) picker.hidden = true;
            info.textContent = assigned ? "Stop delivery to " + choices.branch + "? Existing installations and required releases stay in place." :
              "Assign " + item.id + " " + item.version + " to all linked tills in " + choices.branch + "? Posnic requirements take priority.";
            if (targeted) info.textContent = "Assign " + item.id + " " + item.version + " in " + choices.branch + " only to " +
              tills.filter(function(t){return selected.has(t.id);}).map(tillName).join(", ") + "? Posnic requirements take priority.";
            var confirm = document.createElement("button");
            confirm.className = "btn btn-primary mr-2 mb-2";
            confirm.textContent = assigned ? "Confirm stop" : "Confirm assignment";
            describeListing(confirm, item);
            var cancel = document.createElement("button");
            cancel.className = "btn btn-light mb-2";
            cancel.textContent = "Cancel";
            cancel.onclick = function () {
              confirm.remove();
              cancel.remove();
              info.textContent = original;
              action.disabled = false;
              if (picker) {
                picker.hidden = false;
                picker.open = false;
              }
              if (picker && selected.size) heading.focus();
              else action.focus();
            };
            confirm.onclick = async function () {
              try {
                current();
                query.disabled = confirm.disabled = cancel.disabled = true;
                var saved = await request("/installation/till-choices", {
                  branchId:choices.branchId,id:item.id,assigned:!assigned,targets:targeted ? Array.from(selected) : null,
                  releaseId:assigned ? choice.releaseId : item.sha256,revision:choice ? choice.revision : 0
                });
                current();
                choices.items = choices.items.filter(function (v) {return v.id !== item.id;}).concat(saved);
                row.remove();
                if (saved.assigned || (item.compatible && !item.blocked && !item.quarantined)) {
                  var nextAction = tillChoice(card, item, saved);
                  if (nextAction.isConnected) nextAction.focus();
                }
                note.textContent = assigned ? "Future delivery stopped. Existing installations are unchanged." :
                  "Assignment saved. Eligible tills will check for this release at the next policy check.";
              } catch (error) {
                info.textContent = error.message;
                cancel.disabled = false;
              } finally { query.disabled = false; }
            };
            row.append(confirm,cancel);
            cancel.focus();
          }
          action.onclick = function(){confirmChoice(false);};
          row.prepend(info);
          row.append(action);
          if (!assigned && tills.length) {
            picker = document.createElement("details");
            var heading = document.createElement("summary");
            heading.textContent = "Choose specific tills";
            picker.append(heading);
            var search = document.createElement("input");
            search.type = "search";
            search.className = "form-control my-2";
            search.placeholder = "Find a till";
            search.setAttribute("aria-label","Find a till in " + choices.branch);
            var list = document.createElement("div");
            list.style.cssText = "max-height:190px;overflow:auto";
            var count = document.createElement("p");
            count.className = "my-2 small";
            count.setAttribute("role","status");
            var review = document.createElement("button");
            review.textContent = "Review selected tills";
            review.className = "btn btn-primary mb-2";
            review.onclick = function () {confirmChoice(true);};
            function refreshCount() {
              count.textContent = selected.size + " selected · up to 100";
              review.disabled = selected.size === 0 || selected.size > 100;
            }
            function filterTills() {
              list.textContent = "";
              var term = search.value.trim().toLowerCase();
              tills.filter(function(t){return tillName(t).toLowerCase().includes(term);}).forEach(function(t) {
                var label = document.createElement("label");
                label.className = "d-block py-1";
                var box = document.createElement("input");
                box.type = "checkbox";
                box.checked = selected.has(t.id);
                box.onchange = function(){
                  if (box.checked) selected.add(t.id); else selected.delete(t.id);
                  refreshCount();
                };
                label.append(box,document.createTextNode(" " + tillName(t)));
                list.append(label);
              });
              if (!list.childElementCount) list.textContent = "No matching tills.";
            }
            search.oninput = filterTills;
            picker.onkeydown = function (event) {
              var boxes = Array.from(list.querySelectorAll("input"));
              var index = boxes.indexOf(event.target);
              if (event.key === "Escape") {
                event.preventDefault();
                picker.open = false;
                heading.focus();
              } else if (event.key === "Enter" && index >= 0) {
                event.preventDefault();
                boxes[index].click();
              } else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && (index >= 0 || event.target === search)) {
                event.preventDefault();
                var next = index + (event.key === "ArrowDown" ? 1 : -1);
                (next < 0 ? search : boxes[next] || event.target).focus();
              }
            };
            picker.ontoggle = function(){
              if (picker.open) filterTills();
              action.hidden = picker.open || selected.size > 0;
              heading.textContent = !picker.open && selected.size ? "Review selection (" + selected.size + ")" : "Choose specific tills";
            };
            var clear = document.createElement("button");
            clear.textContent = "Clear";
            clear.className = "btn btn-light ml-2 mb-2";
            clear.onclick = function(){selected.clear();filterTills();refreshCount();search.focus();};
            picker.append(search,list,count,review,clear);
            row.append(picker);
            refreshCount();
          }
          card.append(row);
          return action;
        }
        if (choices) choices.items.forEach(function (v) {
          if (v.assigned && !entries.some(function (entry) {return entry.id === v.id;}))
            entries.push({id:v.id,displayName:v.id,version:v.version,withdrawn:true});
        });
        var category, categories = Array.from(new Set(entries.map(function (v) {
          return v.category;
        }).filter(Boolean))).sort();
        if (categories.length) {
          var host = element("div", "px-choice");
          host.innerHTML = '<label class="sr-only"></label><button type="button" class="btn btn-light" aria-haspopup="listbox"></button><section hidden><input class="form-control" role="combobox" aria-autocomplete="list"><div role="listbox"></div><div role="status"></div></section>';
          tools.append(host);
          category = categoryChoice(host, section, showListings);
          category.set([["", "All categories"]].concat(categories.map(function (v) { return [v, v]; })));
        }
        current();
        var clearFilters = command("Clear filters", function () {
          query.value = "";
          if (category) category.set([["", "All categories"]].concat(categories.map(function (v) {return [v,v];})));
          showListings();
          query.focus();
        });
        tools.append(clearFilters);
        function rollbackNotice(item) {
          return "Version " + item.version + " was rolled back in this branch. Choose a different release for installation or till delivery.";
        }
        function reviewLabel(item) {
          if (item.withdrawn) return "No longer listed";
          if (item.blocked) return "Blocked by publisher review";
          return item.review === "approved" ? "Approved by Posnic" :
            item.review === "unreviewed" ? "Not reviewed by Posnic" : "Posnic approval unavailable";
        }
        // Keep repeated controls identifiable when a screen reader moves directly
        // between buttons, including after the listing is filtered and restored.
        function describeListing(node, item, staged) {
          var status = staged && staged.archiveReview ? staged.archiveReview.status : item.review;
          var release = staged || item;
          var description = item.displayName + " (" + release.id + "), version " + release.version + ". " +
            reviewLabel(staged ? {review:status} : item) + ".";
          if (staged && staged.shared) description += " Approving only " + staged.shared.branch + ".";
          node.setAttribute("aria-description", description);
        }
        var pendingPackages = 0;
        var listingActions = new Map();
        var featuredPrimary;
        function openListingAction(controls, target) {
          if (!target?.isConnected || target.disabled) return;
          // Staging turns the card button into approval. Shortcuts can only
          // return to that review, never grant permissions or apply a change.
          if (target === controls.install && controls.review) {
            controls.review.focus();
            return;
          }
          target.focus();
          target.click();
        }
        function details(item) {
          var panel = element("dialog", "px-details");
          panel.setAttribute("aria-label", item.displayName);
          describeListing(panel, item);
          var close = command("Close", function () {panel.close();});
          panel.append(element("h4", "", item.displayName), element("p", "", item.description || item.id),
            element("strong", item.review === "approved" ? "text-success" : "px-warning", reviewLabel(item)));
          var rows = element("dl");
          function row(label, value) {
            rows.append(element("dt", "", label), element("dd", "", value || "Not specified"));
          }
          if (item.installedVersion) row("Installed version", item.installedVersion);
          if (item.quarantined) row("This branch", rollbackNotice(item));
          row("Publisher", item.publisher);
          row("Source", [item.source, item.visibility].filter(Boolean).join(" · "));
          row("Version", item.version);
          row("Compatibility", item.withdrawn ? "No longer listed" :
            item.compatible ? "Works with this version of Posnic" : "Requires a different version of Posnic");
          row("Posnic versions", item.posnicVersions === "*" ? "All versions" : item.posnicVersions);
          row("Access preview", item.permissions || "Review the verified package for requested permissions.");
          row("Requirements", item.requirements);
          row("Offline use", item.offline);
          row("ZIP download", item.allowDownload && item.compatible && !item.blocked ? "Available" : "Unavailable");
          row("Support", item.support);
          row("SHA-256", item.sha256);
          var buttons = element("div", "px-foot");
          var controls = listingActions.get(item);
          buttons.append(close);
          function offer(label, target, primary) {
            if (!target || target.disabled) return;
            buttons.append(command(label, function () {
              panel.close();
              openListingAction(controls, target);
            }, primary ? "btn btn-primary" : "btn btn-light"));
          }
          offer("Download ZIP", controls.download);
          offer("Manage", controls.manage, true);
          offer(controls.review ? "Return to access review" : "Verify and review access", controls.install, true);
          Array.from(buttons.children).forEach(function (control) { describeListing(control, item); });
          panel.append(rows, buttons);
          panel.onclose = function () {panel.remove();};
          section.append(panel);
          panel.showModal();
        }
        function showListings() {
          // Keep each review and selection bound to this exact listing for
          // this page only. Filtering must not discard work or repeat staging.
          grid.textContent = "";
          var term = query.value.trim().toLowerCase();
          clearFilters.hidden = !(term || (category && category.value));
          var spot = entries.find(function (v) { return v.featured && v.compatible && !v.blocked && !v.withdrawn && !v.quarantined && v.review === "approved"; });
          featured.hidden = !spot || !clearFilters.hidden;
          featured.replaceChildren();
          featuredPrimary = null;
          if (!featured.hidden) {
            var copy = element("div");
            featuredPrimary = command(spot.installed ? "Manage extension" : "Install extension", function () {
              var controls = listingActions.get(spot);
              if (controls) openListingAction(controls, controls.manage || controls.install);
            }, "btn btn-primary mr-2");
            if (listingActions.get(spot)?.review) featuredPrimary.textContent = "Continue access review";
            describeListing(featuredPrimary, spot);
            var viewDetails = command("View details", function () { details(spot); }, "btn btn-link");
            describeListing(viewDetails, spot);
            copy.append(element("small", "", "FEATURED INTEGRATION"), element("h3", "", spot.displayName),
              element("p", "", spot.description), featuredPrimary,
              viewDetails);
            var art = element("div", "px-art");
            art.setAttribute("aria-hidden", "true");
            art.innerHTML = '<svg viewBox="0 0 260 124" fill="none" stroke="currentColor" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"><circle cx="194" cy="61" r="60" fill="#c6ebe1" stroke="none"/><rect x="12" y="26" width="82" height="56" rx="7" fill="white"/><path d="M46 82v12h-18v5h52v-5h-18V82M29 65l14-12 11 5 24-20M68 38h10v10M112 50h37l-8-8m8 31h-37l8 8"/><rect x="166" y="19" width="68" height="86" fill="white" rx="8"/><path d="M180 36h39M180 47h21M183 87V75m16 12V65m16 22V57" /></svg>';
            featured.append(copy, art);
          }
          var filtered = entries.filter(function (item) {
            if (category && category.value && category.value !== item.category) return false;
            return [item.displayName, item.id, item.category, item.description, item.publisher].join(" ").toLowerCase().includes(term);
          });
          heading.textContent = "Explore extensions (" + filtered.length + ")";
          note.textContent = !entries.length ? "No marketplace releases have been published for this shop yet." :
            !filtered.length ? "No matching extensions." :
            !clearFilters.hidden ? filtered.length + (filtered.length === 1 ? " matching extension." : " matching extensions.") :
            "Review access before installing. Existing installations keep their settings.";
          filtered.forEach(function (item) {
            var existing = listingActions.get(item);
            if (existing) {
              grid.append(existing.card);
              return;
            }
            var card = element("article", "px-listing");
            card.setAttribute("aria-label", item.displayName);
            var top = element("div", "px-top");
            var icon = element("span", "px-icon", Array.from(item.displayName)[0].toUpperCase());
            icon.setAttribute("aria-hidden", "true");
            var summary = element("div");
            summary.append(element("h5", "", item.displayName), element("small", "",
              [item.category, item.publisher, item.version].filter(Boolean).join(" · ")));
            top.append(icon, summary);
            var trust = element("p", item.review === "approved" ? "small text-success" : "small px-warning",
              reviewLabel(item) + (item.withdrawn ? "" : !item.compatible ? " · Incompatible with this version of Posnic" : item.installedVersion ? " · Installed version " + item.installedVersion : item.installed ? " · Already in your extensions" : ""));
            if (item.quarantined) trust.append(element("span", "d-block px-warning mt-2", rollbackNotice(item)));
            var footer = element("div", "px-foot");
            footer.append(command("Details", function () {details(item);}, "btn btn-link"));
            var controls = {card:card};
            listingActions.set(item, controls);
            if (item.installed) {
              controls.manage = command("Manage", async function () {
                current();
                await PosnicPro.extensions.showDataTablePage("installed");
                var box = document.querySelector('#extensions_content input[aria-label="Search installed extensions"]');
                if (box) { box.value = item.id; box.dispatchEvent(new Event("input")); box.focus(); }
              });
              footer.append(controls.manage);
            }
            Array.from(footer.children).forEach(function (control) { describeListing(control, item); });
            card.append(top, element("p", "my-2", item.description || item.id), trust, footer);
            grid.append(card);
            if (choices) {
              var choice = choices.items.find(function (v) {return v.id === item.id;});
              if ((choice && choice.assigned) || (item.compatible && !item.blocked && !item.quarantined)) tillChoice(card,item,choice);
            }
            if (!item.compatible || item.blocked) return;
            function action(download) {
              // A ZIP download must never replace the approval instructions.
              var condition = element("p", "small");
              condition.setAttribute("role", "status");
              condition.tabIndex = -1;
              card.insertBefore(condition, footer);
              var button = document.createElement("button");
              button.className = download ? "btn btn-light mb-2" : "btn btn-primary mr-2 mb-2";
              button.textContent = download ? "Download ZIP" : "Install";
              describeListing(button, item);
              button.onclick = async function () {
                pendingPackages++;
                try {
                  current();
                  tools.inert = true;
                  query.disabled = true;
                  condition.textContent = "Downloading and verifying…";
                  condition.focus({ preventScroll: true });
                  button.disabled = true;
                  var result = await request("/installation/marketplace", {id:item.id,version:item.version,sha256:item.sha256,review:item.review,action:download?"download":"stage"});
                  current();
                  if (download) {
                    var binary = atob(result.zip);
                    var bytes = new Uint8Array(binary.length);
                    for (var n=0;n<binary.length;n++) bytes[n]=binary.charCodeAt(n);
                    var link = document.createElement("a");
                    link.href = URL.createObjectURL(new Blob([bytes],{type:"application/zip"}));
                    link.download = item.id+"-"+item.version+".zip";
                    link.click();
                    setTimeout(function () { URL.revokeObjectURL(link.href); }, 10000);
                    condition.textContent = "Signed ZIP verified. Download requested.";
                    button.disabled = false;
                  } else {
                    controls.review = reviewAccess(result,footer,button,condition);
                    describeListing(button, item, result);
                    describeListing(controls.review, item, result);
                    if (item === spot && featuredPrimary) featuredPrimary.textContent = "Continue access review";
                    controls.review.tabIndex = -1;
                    if (document.activeElement === condition) controls.review.focus();
                  }
                } catch (error) { condition.textContent = error.message; button.disabled=false; }
                finally {
                  pendingPackages--;
                  if (pendingPackages === 0) { query.disabled = false; tools.inert = false; }
                  if (document.activeElement === condition && (download || !controls.review) && !button.disabled)
                    button.focus({ preventScroll: true });
                }
              };
              footer.append(button);
              return button;
            }
            if (!item.installed && !item.quarantined) controls.install = action(false);
            if (item.allowDownload) controls.download = action(true);
          });
        }
        query.oninput = showListings;
        showListings();
      } catch (error) {
        tools.hidden = true;
        note.textContent = (navigator.onLine === false ? "You’re offline. Reconnect to browse." : error.message) +
          " Choose Upload ZIP to review a signed package you already have. ";
        note.append(command("Try again", function () {PosnicPro.extensions.showDataTablePage("marketplace");}, "btn btn-link"));
      }
      return;
    }
    section.className = "px-installer";
    section.style.maxWidth = "none";
    body.className = "px-install-body";
    if (!state.safeMode) heading.className = "px-hidden-heading";
    var layout = document.createElement("div");
    layout.className = "px-install-grid";
    var sources = document.createElement("div");
    sources.className = "px-sources";
    var catalogue = document.createElement("section");
    catalogue.className = "px-catalogue";
    var catalogueTitle = document.createElement("h5");
    catalogueTitle.append(extensionIcon("updates"), "Catalogue updates");
    var checkUpdates = document.createElement('button');
    checkUpdates.className = 'btn btn-primary mb-3';
    checkUpdates.textContent = 'Check for updates';
    checkUpdates.setAttribute('data-search-aliases', 'extension updates|update installed extensions');
    var updateResults = document.createElement('div');
    updateResults.setAttribute('aria-live', 'polite');
    updateResults.className = "px-versions";
    catalogue.append(catalogueTitle, updateResults, checkUpdates);
    var sidebar = document.createElement("div");
    sidebar.className = "px-sources";
    sidebar.append(catalogue);
    layout.append(sources, sidebar);
    var preferZip = uploadOnly || (!state.offlineKit && navigator.onLine === false);
    checkUpdates.onclick = async function () {
      checkUpdates.disabled = true;
      updateResults.textContent = 'Checking published updates…';
      try {
        var result = await request('/installation/updates');
        if (run !== generation || openingBranch !== String(PosnicPro.local.get('branch_id_set') || '')) return;
        updateResults.textContent = '';
        (result.updates || []).forEach(function (item) {
          var row = document.createElement('div');
          row.className = 'px-version';
          var title = document.createElement('div');
          var product = document.createElement('strong');
          product.textContent = item.displayName || item.id;
          var versionLabel = document.createElement('span');
          versionLabel.textContent = 'Installed ' + item.currentVersion;
          var availability = document.createElement('small');
          availability.className = item.version ? 'px-new-version' : 'px-current-version';
          availability.textContent = item.version ? 'Available ' + item.version :
            state.github ? 'No update in the catalogue' :
            item.published === false ? 'No published update' : 'Up to date';
          title.append(product, versionLabel, availability);
          row.append(title);
          if (item.quarantinedVersion) {
            title.textContent = (item.displayName || item.id) + " · Installed " + item.currentVersion;
            var blocked = document.createElement("p");
            blocked.className = "alert alert-warning mb-0";
            blocked.textContent = "Version " + item.quarantinedVersion + " was rolled back in this branch. Wait for a corrected release.";
            row.append(blocked);
          } else if (item.version && item.compatible) {
            var update = document.createElement('button');
            update.className = 'btn btn-primary';
            update.textContent = 'Update';
            update.onclick = async function () {
              if (run !== generation || openingBranch !== String(PosnicPro.local.get('branch_id_set') || '')) return;
              update.disabled = true;
              title.textContent = 'Downloading and verifying ' + item.id + '… Keep POSNIC open.';
              try {
                var staged = await request('/installation/updates', {id:item.id});
                current();
                if (staged && staged.accessReview) {
                  title.textContent = (item.displayName || item.id) + ' · ' + staged.version;
                  reviewAccess(staged, row, update);
                  update.focus();
                  return;
                }
                if (run === generation) await PosnicPro.extensions.showDataTablePage('installation');
              } catch (error) { title.textContent = error.message; update.disabled = false; }
            };
            row.append(update);
          } else if (item.version) {
            var hint = document.createElement('p');
            hint.textContent = 'Update POSNIC first from the desktop Updates screen.';
            row.append(hint);
          }
          updateResults.append(row);
        });
        if (!(result.updates || []).length) updateResults.textContent = 'No installed extensions to update.';
      } catch (error) { updateResults.textContent = error.message; }
      finally { checkUpdates.disabled = false; }
    };
    note.textContent = "";
    if (uploadOnly || (!state.offlineKit && navigator.onLine === false)) {
      checkUpdates.textContent = "Check online for updates";
      note.textContent = "Choose a signed ZIP from this device. Posnic checks the package and its permissions before installation.";
    } else if (!state.offlineKit) checkUpdates.onclick();
    else {
      checkUpdates.textContent = "Check online for updates";
      note.textContent = "Check the signed setup kit on this till. Installing a new extension requires access review.";
    }
    if (state.offlineKit) {
      var kit = document.createElement("button");
      kit.className = "btn btn-outline-primary my-2";
      kit.textContent = "Check offline setup kit";
      kit.onclick = async function () {
        try {
          current();
          kit.disabled = true;
          await request("/installation/offline-kit", {});
          current();
          await PosnicPro.extensions.showDataTablePage("installation");
        } catch (error) {
          note.textContent = error.message;
          kit.disabled = false;
        }
      };
      body.append(kit);
    }
    if (state.canRefreshAssignments && !state.safeMode) {
      var retryAssignments = document.createElement("button");
      retryAssignments.className = "btn btn-outline-primary my-2";
      retryAssignments.textContent = "Check branch assignments";
      retryAssignments.onclick = async function () {
        try {
          current();
          retryAssignments.disabled = true;
          retryAssignments.textContent = "Checking branch assignments…";
          var result = await request("/installation/refresh-assignments", {});
          current();
          var message = result.failed ? "Some assignments need attention. Check the list and connection before retrying." :
            result.checked ? "Branch assignments checked. Review any pending permissions." : "No assignments returned for this branch.";
          await PosnicPro.extensions.showDataTablePage("installation", message);
        } catch (error) {
          note.textContent = error.message;
          retryAssignments.disabled = false;
          retryAssignments.textContent = "Check branch assignments";
        }
      };
      body.append(retryAssignments);
    }
    if (state.assignments || state.canRefreshAssignments) {
      var assignments = document.createElement("div");
      body.append(assignments);
      request("/installation/assignments").then(function (result) {
        current();
        var dismissed = document.createElement("details");
        dismissed.className = "my-3";
        var dismissedTitle = document.createElement("summary");
        var hiddenCount = 0;
        dismissed.append(dismissedTitle);
        if (result.items.some(function (item) {
          return item.state === "expired" && !item.suggestion?.dismissed;
        })) {
          var notice = document.createElement("p");
          notice.className = "alert alert-warning";
          notice.setAttribute("role", "status");
          notice.textContent = "Offline kit expired. " + (state.offlineKit ?
            "Connect a new signed kit for this branch and select “Check offline setup kit”." :
            state.canRefreshAssignments && !state.safeMode ? "Select “Check branch assignments” to refresh this till." :
            "Contact your administrator to refresh this branch’s assignments.") +
            " Existing installations are unchanged.";
          assignments.append(notice);
        }
        result.items.forEach(function (item) {
          var row = document.createElement("div");
          row.className = "border rounded p-3 mb-2";
          var label = document.createElement("p");
          label.textContent = item.id + (item.version ? " " + item.version : "") + " · " + (item.mode === "required" ? "Required by Posnic" : item.ownerAssigned ? "Assigned by shop" : "Recommended") + " · " + (item.state === "expired" ? "Kit expired" : item.state.replace(/-/g, " "));
          var expiredKit = item.state === "expired";
          row.append(label);
          if (item.suggestion) {
            var suggestion = item.suggestion;
            var title = document.createElement("strong");
            title.textContent = item.id + (item.version ? " · " + item.version : "");
            row.prepend(title);
            label.className = "text-muted small mt-1 mb-2";
            label.setAttribute("role","status");
            label.textContent = suggestion.dismissed ? "Dismissed for this branch on this till." :
              expiredKit ? "Optional recommendation · Kit expired" :
              suggestion.canReview ? "Recommended by Posnic · Optional. Review the signed package before installing." :
              "Optional recommendation · A compatible signed release is needed for review. Check the connected marketplace.";
            function choiceButton(text, action) {
              var button = document.createElement("button");
              button.className = action === "review" ? "btn btn-primary mr-2 mb-1" : "btn btn-light mb-1";
              button.textContent = text;
              button.onclick = async function () {
                try {
                  current();
                  row.querySelectorAll("button").forEach(function(b){ b.disabled = true; });
                  var result = await request("/installation/recommendations", {
                    id:item.id,action:action,revision:suggestion.revision,
                    branchId:suggestion.branchId,releaseId:suggestion.releaseId
                  });
                  current();
                  if (action === "review") {
                    label.textContent = "Optional · Check permissions before applying.";
                    reviewAccess(result,row,button);
                    button.focus();
                    row.querySelectorAll("button").forEach(function(b){ b.disabled = false; });
                  } else {
                    await PosnicPro.extensions.showDataTablePage("installation");
                  }
                } catch (error) {
                  label.textContent = error.message;
                  row.querySelectorAll("button").forEach(function(b){ b.disabled = false; });
                }
              };
              row.append(button);
            }
            if (suggestion.dismissed) {
              choiceButton("Show again","restore");
              dismissed.append(row);
              hiddenCount++;
              return;
            }
            if (!expiredKit && suggestion.canReview) choiceButton("Review recommendation","review");
            choiceButton("Dismiss this version","dismiss");
          }
          if (item.state === "needs-approval") {
            var consent = document.createElement("button");
            consent.className = "btn btn-primary";
            consent.textContent = item.ownerAssigned ? "Review assigned extension" : "Review required extension";
            consent.onclick = async function () {
              try {
                current();
                consent.disabled = true;
                var staged = await request("/installation/assignments", {id:item.id});
                current();
                var permissions = reviewAccess(staged, row, consent);
                permissions.tabIndex = -1;
                permissions.focus({ preventScroll: true });
                row.scrollIntoView({ block: row.offsetHeight > window.innerHeight ? "start" : "nearest" });
              } catch (error) { label.textContent = error.message; consent.disabled = false; }
            };
            row.append(consent);
          }
          assignments.append(row);
        });
        if (hiddenCount) {
          dismissedTitle.textContent = "Dismissed recommendations (" + hiddenCount + ")";
          assignments.append(dismissed);
        }
      }).catch(function () { assignments.textContent = "Assignments unavailable. Your installed versions are unchanged."; });
    }
    body.append(layout);
    if (state.github) {
      var sourcePanel = document.createElement("section");
      sourcePanel.id = "px-repository";
      sourcePanel.className = "px-source";
      var summary = document.createElement("h5");
      sourceHeader(summary, "github", "Connect a GitHub repository", "Install approved releases from a public or private repository.");
      var instructions = document.createElement("p");
      instructions.className = "px-trust";
      var signInHint = "Read-only access. Sign in on GitHub. Never paste a key here.";
      var trustText = document.createElement("span");
      trustText.textContent = signInHint;
      instructions.append(extensionIcon("shield"), trustText);
      var repo = document.createElement("input");
      repo.type = "url";
      repo.setAttribute("aria-label", "GitHub repository URL");
      repo.className = "form-control mb-2";
      repo.placeholder = "https://github.com/owner/repository";
      repo.autocomplete = "off";
      var connect = document.createElement("button");
      connect.className = "btn btn-primary px-connect";
      connect.replaceChildren(extensionIcon("github"), "Connect with GitHub");
      var disconnect = document.createElement("button");
      disconnect.className = "btn btn-light ml-2";
      disconnect.textContent = "Disconnect";
      disconnect.hidden = true;
      var message = document.createElement("div");
      message.className = "px-connection-status";
      var accessWarning = document.createElement("strong");
      accessWarning.className = "px-access-warning";
      accessWarning.append(extensionIcon("alert"), "Repository access needs attention");
      accessWarning.hidden = true;
      message.setAttribute("role", "status");
      var results = document.createElement("div");
      var manifest = document.createElement("textarea");
      manifest.className = "form-control mb-2";
      manifest.rows = 3;
      manifest.maxLength = 64000;
      manifest.placeholder = "Optional extension manifest or lock JSON for this repository";
      manifest.setAttribute("aria-label", manifest.placeholder);
      var lockPreview = document.createElement("div");
      lockPreview.hidden = true;
      lockPreview.className = "px-lock-preview";
      function showManifestEditor() {
        lockPreview.hidden = true;
        manifest.hidden = false;
      }
      function previewLock(input) {
        if (!input.manifest || Object.keys(input.manifest.extensions).length !== 1) return;
        var id = Object.keys(input.manifest.extensions)[0];
        var entry = input.manifest.extensions[id];
        if (!entry.packageDigest || Object.keys(JSON.parse(manifest.value).extensions).length !== 1) return;
        var identity = document.createElement("span");
        var name = document.createElement("strong");
        name.textContent = id;
        var file = document.createElement("small");
        file.textContent = entry.version + " · " + entry.asset;
        identity.append(name, file);
        var edit = document.createElement("button");
        edit.className = "btn btn-link";
        edit.textContent = "View JSON";
        edit.onclick = function () {
          showManifestEditor();
          if (manifest.disabled) {
            manifest.readOnly = true;
            manifest.disabled = false;
          }
          manifest.focus();
        };
        lockPreview.replaceChildren(extensionIcon("lock"), identity, edit);
        manifest.hidden = true;
        lockPreview.hidden = false;
      }
      var saved = document.createElement("fieldset");
      saved.hidden = true;
      saved.className = "px-saved";
      var selectedUpdate;
      function markRepository(active) {
        saved.querySelectorAll("button").forEach(function (button) {
          button.setAttribute("aria-current", String(button === active));
          button.textContent = button === active ? "Selected" : "Use repository";
        });
      }
      repo.oninput = function () {
        markRepository(null);
        selectedUpdate = null;
        accessWarning.hidden = true;
        showManifestEditor();
        message.textContent = "";
      };
      async function loadSavedRepositories() {
        try {
          current();
          var data = await request("/installation/github-sources");
          current();
          (data.sources || []).forEach(function (source) {
            var row = document.createElement("div");
            row.className = "px-repo-option";
            var choose = document.createElement("button");
            choose.className = "btn btn-sm btn-outline-primary mr-2";
            choose.setAttribute("aria-label", "Check updates for " + source.id);
            choose.textContent = "Use repository";
            choose.onclick = function () {
              repo.value = "https://github.com/" + source.repository;
              selectedUpdate = {id:source.id, packageDigest:source.packageDigest};
              accessWarning.hidden = true;
              var pilot = /-(rc|pilot)\.\d+$/.test(source.version);
              markRepository(choose);
              message.textContent = pilot ? "For a private prerelease, paste the new version lock before connecting. Leave it blank to browse stable releases." : "";
              showManifestEditor();
              if (pilot) manifest.focus();
              else connect.focus();
            };
            var savedName = document.createElement("strong");
            savedName.textContent = source.repository;
            var savedDetail = document.createElement("small");
            savedDetail.textContent = source.id + " · " + source.version;
            var savedCopy = document.createElement("span");
            savedCopy.append(savedName, savedDetail);
            row.append(extensionIcon("repo"), savedCopy, choose);
            saved.append(row);
            saved.hidden = false;
          });
        } catch (error) { /* Manual entry remains available. */ }
      }
      var promptPanel = document.createElement("div");
      promptPanel.setAttribute("role", "status");
      sourcePanel.append(summary);
      var repoLabel = document.createElement("label");
      repoLabel.textContent = "Repository URL";
      repoLabel.htmlFor = repo.id = "px-repo-address";
      var manifestLabel = document.createElement("label");
      manifestLabel.htmlFor = manifest.id = "px-manifest";
      manifestLabel.textContent = "Manifest or version lock";
      var optional = document.createElement("small");
      optional.textContent = "Optional";
      manifestLabel.append(optional);
      manifest.placeholder = "Paste JSON to select specific versions";
      var fields = document.createElement("div");
      fields.className = "px-fields";
      // Only the host chooses the app. Never send the shop, repository or
      // device code to GitHub as part of an installation link.
      if (typeof state.githubAppSlug === "string" && /^[a-z0-9][a-z0-9-]{0,99}$/.test(state.githubAppSlug)) {
        var appAccess = document.createElement("p");
        appAccess.className = "px-app-access";
        appAccess.style.overflowWrap = "anywhere";
        var installApp = document.createElement("a");
        installApp.href = "https://github.com/apps/" + state.githubAppSlug + "/installations/new";
        installApp.target = "_blank";
        installApp.rel = "noopener noreferrer";
        installApp.textContent = "Set up repository access on GitHub";
        installApp.append(extensionIcon("link"));
        appAccess.append(installApp, state.githubAppSlug);
        fields.append(appAccess);
      }
      fields.prepend(saved, repoLabel, repo, manifestLabel, manifest, lockPreview, instructions, promptPanel, connect, disconnect, accessWarning, message);
      if (appAccess) appAccess.before(results);
      else fields.append(results);
      sourcePanel.append(fields);
      (preferZip ? sidebar : sources).append(sourcePanel);
      loadSavedRepositories();
      var connection, devicePrompt, githubGeneration = 0;
      function showDevicePrompt(wait) {
        var authorize = document.createElement("a");
        authorize.href = "https://github.com/login/device";
        authorize.target = "_blank";
        authorize.rel = "noopener noreferrer";
        authorize.textContent = "Open GitHub";
        authorize.className = "btn btn-outline-primary mb-2";
        var code = document.createElement("strong");
        code.textContent = devicePrompt;
        code.style.userSelect = "all";
        promptPanel.className = "mb-2";
        promptPanel.replaceChildren(authorize, document.createElement("br"),
          "Enter this one-time code only at github.com/login/device: ", code,
          ". Confirm the Posnic app and read-only access, then return here and choose Check authorization." +
          (wait ? " Wait " + Math.ceil(wait/1000) + " seconds before checking again." : ""));
      }
      function githubAuthorized() {
        // Authorization consumes the code, but the host keeps the original session deadline.
        devicePrompt = null;
        promptPanel.replaceChildren();
        promptPanel.className = "";
        trustText.textContent = "Connected to GitHub · Read-only access";
        connect.replaceChildren(extensionIcon("updates"), "Refresh releases");
      }
      function resetGitHub() {
        if (run === generation) clearTimeout(githubExpiry);
        connection = devicePrompt = null;
        trustText.textContent = signInHint;
        manifest.readOnly = false;
        if (!lockPreview.hidden) lockPreview.querySelector("button").textContent = "Edit JSON";
        promptPanel.replaceChildren();
        promptPanel.className = "";
        results.textContent = "";
        disconnect.hidden = true;
        saved.disabled = repo.disabled = manifest.disabled = false;
        connect.replaceChildren(extensionIcon("github"), "Connect with GitHub");
      }
      function githubCall(payload) {
        current();
        var attempt = githubGeneration;
        return request("/installation/github", payload).then(function (result) {
          current();
          return result;
        }).catch(function (error) {
          if (attempt === githubGeneration && error.code === "extension_github_reconnect") {
            resetGitHub();
            accessWarning.hidden = false;
            // The failed action may have removed the focused release button.
            // Keep the repository and lock, and respect focus moved elsewhere.
            connect.disabled = false;
            if (run === generation && sourcePanel.isConnected && document.activeElement === document.body)
              connect.focus();
          }
          throw error;
        });
      }
      function lockButton(label, lockfile) {
        var save = document.createElement("button");
        save.textContent = label;
        save.className = "btn btn-light ml-2";
        save.onclick = function () {
          var link = document.createElement("a");
          link.href = URL.createObjectURL(new Blob([JSON.stringify(lockfile, null, 2)], {type:"application/json"}));
          link.download = "posnic-extensions.lock.json";
          link.click();
          setTimeout(function () { URL.revokeObjectURL(link.href); }, 10000);
        };
        return save;
      }
      function renderReleases(assets, warnings, unresolved, emptyReason) {
        results.textContent = "";
        message.textContent = unresolved ? "No unique approved match for this manifest. Check the requested versions and release files." :
          warnings?.length ? "Other releases use the requested filename. Posnic could not verify their versions against your manifest." :
          manifest.value.trim() && assets.length ? "Releases matching this manifest" :
          assets.length ? "Recent release packages" :
          emptyReason === "unpublished" ? "Connected to GitHub. No published releases are visible. Refresh after the publisher releases a signed ZIP." :
          emptyReason === "prerelease" ? "Connected to GitHub. Only prereleases are visible in the latest 20 releases. For a private pilot, disconnect and add the approved version lock." :
          emptyReason === "no-zip" ? "Connected to GitHub. The latest 20 releases contain no eligible ZIP. Ask the publisher for a signed package up to 24 MB." :
          "Connected to GitHub. No matching release packages were found.";
        // Each refresh starts a fresh selection. Only use pins from verified
        // server responses for this repository, never pasted manifest fields.
        var pins = new Map();
        var progress;
        if (manifest.value.trim() && !selectedUpdate && assets.length > 1 &&
            assets.every(function (asset) { return asset.status === "approved"; })) {
          var group = document.createElement("div");
          group.className = "border rounded p-3 mb-2";
          progress = document.createElement("span");
          progress.setAttribute("role", "status");
          progress.textContent = "Verify all " + assets.length + " packages to save one lock for this repository.";
          group.append(progress);
          results.append(group);
        }
        function recordPin(asset, lockfile) {
          if (!progress || pins.has(asset.id)) return;
          var pin = lockfile.extensions[asset.id];
          if (!pin || pin.assetId !== asset.assetId || pin.sha256 !== asset.sha256) return;
          pins.set(asset.id, pin);
          progress.textContent = pins.size + " of " + assets.length + " packages verified.";
          if (pins.size !== assets.length) return;
          group.append(lockButton("Save repository lock", {
            schemaVersion: 1,
            extensions: Object.fromEntries(assets.map(function (a) { return [a.id, pins.get(a.id)]; }))
          }));
        }
        (warnings || []).concat(assets).forEach(function (asset) {
          var card = document.createElement("div");
          card.className = "px-release";
          var name = document.createElement("strong");
          name.textContent = asset.tag + " · " + asset.asset;
          var badge = document.createElement("p");
          var approved = asset.status === "approved";
          badge.className = approved ? "text-success" : "alert alert-warning mt-2";
          badge.textContent = approved ? "Approved by Posnic · " + asset.id + " " + asset.version :
            asset.status === "quarantined" ? "Rolled back in this branch · " + asset.id + " " + asset.version + ". Choose a different release." :
            asset.status === "blocked" ? "Blocked · This release was withdrawn or its file changed." :
            asset.status === "unreviewed" ? "Not reviewed by Posnic. Installation is unavailable." :
            "Approval unavailable. Check with your administrator before installing.";
          card.append(name, badge);
          if (approved && /-(rc|pilot)\.\d+$/.test(asset.version)) {
            var warning = document.createElement("p");
            warning.className = "alert alert-warning";
            warning.textContent = "Private prerelease. Use only on a till approved for this pilot.";
            card.append(warning);
          }
          results.append(card);
          if (!approved) return;
          if (asset.installedLock) {
            badge.textContent += " · Already installed in this branch";
            card.append(lockButton("Save version lock", asset.installedLock));
            recordPin(asset, asset.installedLock);
            return;
          }
          if (selectedUpdate) {
            badge.textContent += " · " + (asset.change === "newer" ? "Update from " + asset.installedVersion :
              asset.change === "current" ? "Same version as installed" : "Older version");
            if (asset.change !== "newer") return;
          }
          var stage = document.createElement("button");
          stage.textContent = "Verify and review access";
          stage.className = "btn btn-primary";
          var releaseDescription = badge.textContent + (warning ? ". " + warning.textContent : "");
          stage.setAttribute("aria-description", releaseDescription);
          card.append(stage);
          stage.onclick = async function () {
            if (connect.disabled) return;
            var attempt = githubGeneration;
            stage.disabled = connect.disabled = true;
            try {
              var staged = await githubCall({action:"stage",ref:connection,assetId:asset.assetId,sha256:asset.sha256});
              if (attempt !== githubGeneration) return;
              var reviewStatus = document.createElement("p");
              reviewStatus.setAttribute("role", "status");
              card.insertBefore(reviewStatus, stage);
              var permissions = reviewAccess(staged, card, stage, reviewStatus, releaseDescription);
              if (staged.lockfile) {
                card.append(lockButton("Save version lock", staged.lockfile));
                recordPin(asset, staged.lockfile);
              }
              permissions.tabIndex = -1;
              if (document.activeElement === document.body) permissions.focus();
            } catch (error) {
              if (attempt !== githubGeneration) return;
              message.textContent = error.message;
              if (error.code === "extension_github_selection_changed") {
                const returnFocus = results.contains(document.activeElement) || document.activeElement === document.body;
                results.replaceChildren();
                connect.disabled = false;
                if (returnFocus && sourcePanel.isConnected) connect.focus();
              } else stage.disabled = false;
            } finally {
              if (attempt === githubGeneration) connect.disabled = false;
            }
          };
        });
      }
      connect.onclick = async function () {
        var attempt = githubGeneration;
        connect.disabled = true;
        accessWarning.hidden = true;
        disconnect.disabled = false;
        try {
          if (!connection) {
            if (!/^https:\/\/github\.com\/[a-z0-9-]+\/[a-z0-9_.-]+\/?$/i.test(repo.value.trim())) {
              message.textContent = "Enter a GitHub repository URL without a key or file path.";
              return;
            }
            var input = {action:"start", repository:repo.value.trim()};
            if (selectedUpdate) input.update = selectedUpdate;
            if (manifest.value.trim()) {
              try {
                var documentInput = JSON.parse(manifest.value);
                var relevant = {};
                Object.keys(documentInput.extensions).forEach(function (id) {
                  var entry = documentInput.extensions[id];
                  if (entry.repository.toLowerCase().replace(/\/$/, "") !== repo.value.trim().toLowerCase().replace(/\/$/, "")) return;
                  if (!/^[a-z][a-z0-9.-]{2,99}$/.test(id) || Object.keys(entry).some(function (key) {
                    return ["repository","version","asset","tag","assetId","sha256","packageDigest"].indexOf(key) === -1;
                  })) throw Error();
                  relevant[id] = entry;
                });
                if (!Object.keys(relevant).length || documentInput.schemaVersion !== 1) throw Error();
                input.manifest = {schemaVersion:1,extensions:relevant};
              } catch (invalid) {
                message.textContent = "Check the JSON and matching repository. Do not include passwords or tokens.";
                return;
              }
            }
            saved.disabled = repo.disabled = manifest.disabled = true;
            manifest.scrollTop = 0;
            var requestedAt = Date.now();
            var start = await githubCall(input);
            previewLock(input);
            connection = start.ref;
            disconnect.hidden = false;
            devicePrompt = start.code;
            message.textContent = "";
            showDevicePrompt();
            if (document.activeElement === document.body) promptPanel.firstChild.focus();
            connect.textContent = "Check authorization";
            if (Number.isFinite(start.expiresInMs)) {
              githubExpiry = setTimeout(function () {
                if (run !== generation || attempt !== githubGeneration || !connection) return;
                var waiting = Boolean(devicePrompt);
                var lostFocus = results.contains(document.activeElement) ||
                  promptPanel.contains(document.activeElement) || document.activeElement === disconnect;
                githubGeneration++;
                resetGitHub();
                connect.disabled = false;
                message.textContent = waiting
                  ? "GitHub code expired. Choose Connect with GitHub to get a new code."
                  : "GitHub session expired. Reconnect to review releases.";
                if (lostFocus && sourcePanel.isConnected) connect.focus();
              }, Math.max(0, start.expiresInMs - (Date.now() - requestedAt)));
            }
          } else {
            results.textContent = "";
            message.textContent = "Checking GitHub releases…";
            var response = await githubCall({action:"list",ref:connection});
            if (attempt !== githubGeneration) return;
            message.textContent = "";
            if (response.retry) {
              showDevicePrompt(response.retry);
              connect.textContent = "Check authorization";
              return;
            }
            githubAuthorized();
            renderReleases(response.assets, response.warnings, response.unresolved, response.emptyReason);
          }
        } catch (error) {
          if (attempt !== githubGeneration) return;
          if (connection && error.code === "extension_github_list_retry") {
            githubAuthorized();
            message.textContent = "Authorization succeeded. " + error.message;
          } else message.textContent = error.message;
          if (!connection) saved.disabled = repo.disabled = manifest.disabled = false;
        } finally { if (attempt === githubGeneration) connect.disabled = false; }
      };
      disconnect.onclick = async function () {
        clearTimeout(githubExpiry);
        githubGeneration++;
        promptPanel.replaceChildren();
        connect.disabled = disconnect.disabled = true;
        results.textContent = message.textContent = "";
        try {
          await githubCall({action:"disconnect",ref:connection});
          message.textContent = "Disconnected. Revoke app permissions separately in GitHub settings.";
        } catch (error) { message.textContent = error.message; }
        resetGitHub();
        connect.disabled = false;
      };
    }
    var manual = document.createElement('section');
    var manualTitle = document.createElement('h5');
    manual.className = "px-source";
    sourceHeader(manualTitle, "zip", "Install from a ZIP file", "Signed packages only · Up to 24 MB");
    manual.id = "px-upload";
    manual.append(manualTitle);
    (state.github && !preferZip ? sidebar : sources).append(manual);
    var upload = document.createElement("div");
    upload.className = "px-upload-area";
    var label = document.createElement("label");
    var fileName = document.createElement("strong");
    fileName.textContent = "Choose a ZIP file";
    var fileDetail = document.createElement("span");
    fileDetail.textContent = "or drop it here";
    label.append(extensionIcon("installation"), fileName, fileDetail);
    label.htmlFor = "extension-package-upload";
    upload.append(label);
    var file = document.createElement("input");
    file.id = "extension-package-upload";
    file.type = "file";
    file.accept = ".zip";
    file.ondragenter = function () { upload.classList.add("px-dragging"); };
    file.ondragleave = file.ondrop = function () { upload.classList.remove("px-dragging"); };
    file.setAttribute("aria-label", "Signed extension package");
    upload.append(file);
    var hint = document.createElement("small");
    hint.textContent = "ZIP only · Maximum 24 MB";
    hint.className = "px-hidden-heading";
    hint.id = "extension-package-hint";
    upload.append(hint);
    var fileStatus = document.createElement("p");
    fileStatus.className = "px-file-status";
    fileStatus.id = "px-upload-status";
    file.setAttribute("aria-describedby", hint.id + " " + fileStatus.id);
    fileStatus.setAttribute("role", "status");
    manual.append(upload, fileStatus);
    var review = document.createElement("button");
    review.className = "btn btn-primary";
    review.textContent = "Verify package";
    review.disabled = true;
    manual.append(review);
    var help = document.createElement("small");
    help.textContent = "Review permissions before installing on restart.";
    help.className = "px-zip-help";
    manual.append(help);
    function validSelection() {
      var selected = file.files[0];
      return Boolean(selected && /\.zip$/i.test(selected.name) && selected.size > 0 && selected.size <= 24 * 1024 * 1024);
    }
    file.onchange = function () {
      var picked = file.files[0];
      fileName.textContent = picked ? picked.name : "Choose a ZIP file";
      fileDetail.textContent = picked ? "Choose another file" : "or drop it here";
      review.disabled = !validSelection();
      file.setAttribute("aria-invalid", String(Boolean(picked && review.disabled)));
      upload.classList.toggle("px-invalid", Boolean(picked && review.disabled));
      fileStatus.textContent = !file.files.length ? "Choose a signed ZIP package to continue." : validSelection() ? "Package selected. Ready to verify." : "Choose a non-empty ZIP file no larger than 24 MB.";
    };
    function current() {
      if (
        run !== generation ||
        pinnedBranch !== String(PosnicPro.local.get("branch_id_set") || "")
      )
        throw new Error(
          "The shop changed. Reopen Extensions before installing.",
        );
    }
    function reviewAccess(staged, panel, apply, reviewNote, releaseDescription) {
      reviewNote = reviewNote || note;
      if (!staged.accessReview || !Array.isArray(staged.accessReview.permissions))
        throw new Error("This package needs an access declaration. Ask its publisher for an updated package.");
      var permissionPanel = document.createElement("fieldset");
      permissionPanel.className = "border rounded p-3 my-3";
      var legend = document.createElement("legend");
      legend.textContent = staged.assignmentBranch ? "Access for " + staged.assignmentBranch : "Access for this shop";
      legend.className = "h6";
      permissionPanel.append(legend);
      if (staged.archiveReview) {
        var decision = document.createElement("p");
        var approved = staged.archiveReview.status === "approved";
        decision.className = approved ? "text-success" : "alert alert-warning";
        decision.textContent = approved ? "Approved by Posnic for this ZIP." :
          (staged.archiveReview.status === "unreviewed" ? "Not reviewed by Posnic. " : "Posnic approval unavailable. ") +
          "Installation requires Posnic approval for this ZIP.";
        permissionPanel.append(decision);
        releaseDescription = staged.id + " " + staged.version + ". " + decision.textContent;
      }
      if (staged.rollbackUnavailable && !staged.recovery) {
        var rollbackWarning = document.createElement("p");
        rollbackWarning.className = "alert alert-warning mb-3";
        rollbackWarning.setAttribute("role", "alert");
        rollbackWarning.textContent =
          "You won’t be able to restore the current version after this update. " +
          "If the update fails, disable the extension in Recovery to keep your records. " +
          "You’ll need a corrected package to resume.";
        permissionPanel.append(rollbackWarning);
      }
      var changes = staged.accessReview.changes;
      if (changes) {
        var baseline = document.createElement("p");
        baseline.className = changes.unavailable ? "alert alert-warning" : "small mb-2";
        baseline.textContent = changes.unavailable ?
          "Previous access could not be verified. Review every permission and destination before continuing." :
          "Compared with version " + changes.version + " in this branch. Select any optional access you want to allow again.";
        permissionPanel.append(baseline);
        if (changes.unavailable) changes = null;
      }
      function changeNote(parent, value, previousPurpose) {
        var line = document.createElement("strong");
        line.className = "d-block small font-weight-bold mt-1";
        line.textContent = value;
        parent.append(line);
        if (previousPurpose) {
          var old = document.createElement("small");
          old.className = "d-block text-muted";
          old.textContent = "Previous purpose · " + previousPurpose;
          parent.append(old);
        }
      }
      var reasons = {added:"New permission", ungranted:"Previously off", required:"Now required",
        optional:"Now optional", purpose:"Purpose changed"};
      var choices = staged.accessReview.permissions.map(function (permission) {
        var label = document.createElement("label");
        label.className = "d-block mb-2";
        var checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.checked = permission.required === true;
        checkbox.disabled = permission.required === true;
        checkbox.className = "mr-2";
        label.append(checkbox, document.createTextNode(permission.label + (permission.required ? " (required)" : "")));
        var purpose = document.createElement("small");
        purpose.className = "d-block text-muted";
        purpose.textContent = permission.purpose;
        label.append(purpose);
        var change = changes && changes.permissions.find(function (item) { return item.id === permission.id; });
        if (change) changeNote(label, change.reasons.map(function (reason) { return reasons[reason]; }).join(" · "), change.previousPurpose);
        permissionPanel.append(label);
        return { id: permission.id, checkbox: checkbox };
      });
      (staged.accessReview.destinations || []).forEach(function (destination) {
        var text = document.createElement("p");
        text.className = "small mb-1";
        text.textContent = destination.origin + " — " + destination.purpose;
        var update = changes && changes.destinations.find(function (item) { return item.origin === destination.origin; });
        if (update) changeNote(text, update.reason === "added" ? "New destination" : "Destination purpose changed", update.previousPurpose);
        permissionPanel.append(text);
      });
      if (changes) {
        changes.removed.forEach(function (label) { changeNote(permissionPanel, "No longer requested · " + label); });
        changes.removedOrigins.forEach(function (origin) { changeNote(permissionPanel, "Destination removed · " + origin); });
      }
      panel.insertBefore(permissionPanel, apply);
      reviewNote.textContent =
        (staged.archiveReview ? "Package signature verified for " : "Verified: ") +
        staged.id +
        " · " +
        staged.version +
        ". Apply this version to the current shop on the next restart?";
      if (staged.recovery) reviewNote.textContent = "Restore " + staged.id + " " + staged.version + " on restart? The replaced version will be blocked. Disabled extensions stay disabled.";
      apply.textContent = staged.recovery ? "Restore on next restart" : "Apply on next restart";
      var withdraw;
      var inventory;
      function renderImpact(currentApproved) {
        var shared = staged.shared;
        if (!shared || !Array.isArray(shared.branches) || !shared.branches.length) return;
        if (!inventory) {
          inventory = document.createElement("section");
          inventory.setAttribute("aria-label", "Affected installations");
          inventory.className = "mt-3";
          panel.insertBefore(inventory, permissionPanel);
        }
        var heading = document.createElement("strong");
        heading.textContent = "Affected installations at review";
        var list = document.createElement("ul");
        list.className = "mb-2 pl-4";
        list.style.maxHeight = "12rem";
        list.style.overflowY = "auto";
        list.tabIndex = 0;
        shared.branches.forEach(function (branch) {
          var item = document.createElement("li");
          var approved = branch.current ? currentApproved : branch.approved;
          item.textContent = branch.name + (branch.current ? " · This branch" : "") +
            (approved ? " · Approved" : " · Waiting for approval");
          list.append(item);
        });
        var hidden = shared.count - shared.branches.length;
        if (hidden > 0) {
          var other = document.createElement("li");
          other.textContent = hidden + (hidden === 1 ? " other installation" : " other installations") + " outside this view";
          list.append(other);
        }
        inventory.replaceChildren(heading, list);
      }
      function offerWithdrawal(revision) {
        if (withdraw) withdraw.remove();
        withdraw = document.createElement("button");
        withdraw.className = "btn btn-outline-secondary ml-2";
        withdraw.textContent = "Withdraw branch approval";
        withdraw.onclick = async function () {
          try {
            current();
            withdraw.disabled = true;
            await request("/installation/withdraw-shared", {
              id: staged.id, packageDigest: staged.packageDigest,
              sharedPlan: staged.shared.plan, expectedRevision: revision
            });
            current();
            reviewNote.textContent = "Branch approval withdrawn. Review the package again to approve it.";
            apply.disabled = true;
            renderImpact(false);
            withdraw.remove();
          } catch (error) {
            reviewNote.textContent = error.message;
            withdraw.disabled = false;
          }
        };
        panel.append(withdraw);
      }
      if (staged.shared) {
        renderImpact(staged.shared.approved);
        reviewNote.textContent = staged.id + " " + staged.version + " runs on a shared host. " +
          staged.shared.count + " branches must approve this exact release within 24 hours. " +
          "You are approving only " + staged.shared.branch + ". The last approval queues the update for restart.";
        apply.textContent = "Approve for this branch";
        if (staged.recovery) {
          reviewNote.textContent = "Each branch must approve the rollback separately.";
          var warning = document.createElement("div");
          warning.className = "alert alert-warning mt-3";
          var summary = document.createElement("strong");
          summary.textContent = "Restore " + staged.id + " " + staged.version + " for " + staged.shared.branch + "?";
          var detail = document.createElement("p");
          detail.className = "mb-0 mt-2";
          detail.textContent = (staged.shared.count === 2 ? "Both" : "All " + staged.shared.count) +
            " branches must disable the extension and approve within 24 hours. After restart, the replaced release will be blocked and the extension will stay disabled.";
          warning.append(summary, detail);
          panel.insertBefore(warning, permissionPanel);
          apply.textContent = "Approve rollback for this branch";
          apply.className = "btn btn-primary";
        }
        if (staged.shared.approved) offerWithdrawal(staged.accessRevision);
      }
      if (releaseDescription) {
        if (staged.shared) releaseDescription += " Approving only " + staged.shared.branch + ".";
        if (rollbackWarning) releaseDescription += " " + rollbackWarning.textContent;
        permissionPanel.setAttribute("aria-description", releaseDescription);
        apply.setAttribute("aria-description", releaseDescription);
      }
      if (staged.archiveReview && !approved) {
        reviewNote.textContent = "Package signature verified for " + staged.id + " · " + staged.version +
          ". Installation is unavailable.";
        permissionPanel.disabled = true;
        apply.textContent = "Back to installation";
        apply.disabled = false;
        apply.onclick = function () { PosnicPro.extensions.showDataTablePage(panel === manual ? "upload" : "installation"); };
        return permissionPanel;
      }
      apply.disabled = false;
      apply.onclick = async function () {
        try {
          current();
          apply.disabled = true;
          var activation = await request("/installation/activate", {
            sharedPlan: staged.shared && staged.shared.plan,
            recommendation: staged.recommendation,
            archiveReview: staged.archiveReview,
            selectionDigest: staged.selectionDigest,
            assignment: staged.assignment,
            id: staged.id,
            version: staged.version,
            recovery: staged.recovery || undefined,
            approval: {
              packageDigest: staged.packageDigest,
              policyDigest: staged.accessReview.digest,
              expectedRevision: staged.accessRevision,
              permissions: choices.filter(function (choice) { return choice.checkbox.checked; }).map(function (choice) { return choice.id; }),
            },
          });
          if (activation && activation.waiting && staged.shared) {
            current();
            reviewNote.textContent = "Approved for " + staged.shared.branch + ". Waiting for " + activation.waiting +
              (activation.waiting === 1 ? " more branch approval." : " more branch approvals.") + " The installed version is unchanged.";
            renderImpact(true);
            offerWithdrawal(staged.accessRevision + 1);
            return;
          }
          if (run === generation) await PosnicPro.extensions.showDataTablePage("installation");
        } catch (error) {
          reviewNote.textContent = error.message;
          apply.disabled = false;
        }
      };
      return permissionPanel;
    }
    review.onclick = async function () {
      try {
        current();
        var selected = file.files[0];
        if (!validSelection())
          throw new Error(
            "Choose a signed extension ZIP no larger than 24 MB.",
          );
        review.disabled = true;
        review.textContent = "Verifying…";
        file.disabled = true;
        fileStatus.textContent = "Verifying package…";
        var staged = await new Promise(function (resolve, reject) {
          PosnicPro.request(
            {
              url: "extensions/v1/installation/stage",
              method: "POST",
              data: selected,
              contentType: "application/octet-stream",
              processData: false,
            },
            resolve,
            function (xhr) {
              reject(
                new Error(
                  xhr.responseJSON?.error?.message ||
                    "Package verification failed.",
                ),
              );
            },
          );
        });
        current();
        var permissions = reviewAccess(staged, manual, review, fileStatus);
        permissions.tabIndex = -1;
        if (document.activeElement === document.body || document.activeElement === review)
          permissions.focus();
      } catch (error) {
        fileStatus.textContent = error.message;
        review.textContent = "Verify package";
        review.disabled = !validSelection();
        file.disabled = false;
        if (document.activeElement === document.body) file.focus();
      }
    };
  }
  PosnicPro.extensions = {
    closeEmbedded: close,
    mountEntityTabs: async function (container, slot, ids, label) {
      if (!container) return;
      if (container._extensionTabs) container._extensionTabs();
      var branch = String(PosnicPro.local.get("branch_id_set") || "");
      var token = {};
      container._extensionTabsToken = token;
      try {
        var available = await request("/contributions", { slot: slot, ids: ids });
        if (container._extensionTabsToken !== token || branch !== String(PosnicPro.local.get("branch_id_set") || "") || !available.contributions.length) return;
        var children = Array.from(container.children);
        var original = children.map(function (child) { return child.hidden; });
        var tabs = document.createElement("div"), panel = document.createElement("div");
        tabs.className = "nav nav-tabs mb-3";
        tabs.setAttribute("role", "tablist");
        panel.hidden = true;
        panel.setAttribute("role", "tabpanel");
        var buttons = [];
        function select(button) {
          buttons.forEach(function (item) { item.classList.toggle("active", item === button); item.setAttribute("aria-selected", String(item === button)); });
        }
        function button(text, action) {
          var element = document.createElement("button");
          element.type = "button";
          element.className = "nav-link";
          element.setAttribute("role", "tab");
          element.textContent = text;
          element.onclick = action;
          buttons.push(element); tabs.append(element); return element;
        }
        function restore() { children.forEach(function (child, index) { child.hidden = original[index]; }); panel.hidden = true; }
        var normal = button(label, function () { close(); restore(); select(normal); });
        select(normal);
        available.contributions.forEach(function (contribution) {
          var tab = button(contribution.label, async function () {
            if (branch !== String(PosnicPro.local.get("branch_id_set") || "")) return;
            children.forEach(function (child) { child.hidden = true; });
            panel.hidden = false; select(tab);
            await PosnicPro.extensions.showDetails(contribution.extensionId, {container:panel, entityContext:available.context});
          });
        });
        container.prepend(tabs); container.append(panel);
        container._extensionTabs = function () { restore(); tabs.remove(); panel.remove(); container._extensionTabs = null; };
      } catch (_) { /* Normal lists remain available when extension discovery fails. */ }
    },
    refreshMenu: async function () {
      var menuRun = ++menuGeneration;
      var branch = String(PosnicPro.local.get('branch_id_set') || '');
      document.querySelectorAll('[data-extension-menu]').forEach(function (node) { node.remove(); });
      if (!branch) { if (PosnicPro.printSettings) PosnicPro.printSettings.configureExtensions([]); return; }
      try {
        var data = await request('');
        if (menuRun !== menuGeneration || branch !== String(PosnicPro.local.get('branch_id_set') || '')) return;
        document.querySelectorAll('[data-extension-menu]').forEach(function (node) { node.remove(); });
        if (PosnicPro.saleExtensions) PosnicPro.saleExtensions.configure(data.extensions);
        if (PosnicPro.printSettings) PosnicPro.printSettings.configureExtensions(data.extensions);
        var anchors = {
          sales: document.getElementById('view_sales_page') || document.getElementById('view_touchsales_page'),
          inventory: document.getElementById('view_items_page'),
          manage: document.getElementById('view_extensions_page')
        };
        data.extensions.filter(function (item) { return item.enabled !== false && Object.prototype.hasOwnProperty.call(anchors, item.menu) && anchors[item.menu]; }).forEach(function (item) {
          var anchor = anchors[item.menu];
          var row = document.createElement('li'), link = document.createElement('a'), icon = document.createElement('img');
          row.dataset.extensionMenu = item.id;
          link.href = '#/extensions/' + encodeURIComponent(item.id);
          icon.src = 'static/images/svg-icon/basket-review.svg'; icon.alt = ''; icon.className = 'img-fluid';
          link.append(icon, document.createTextNode(item.displayName)); row.append(link);
          anchor.parentElement.after(row);
          if (window.location.hash === link.getAttribute('href')) {
            row.classList.add('active'); link.classList.add('active');
            var pane = $(row).closest('.tab-pane');
            $('.vertical-menu-icon [href="#' + pane.attr('id') + '"]').tab('show');
          }
        });
      } catch (_) { if (PosnicPro.printSettings) PosnicPro.printSettings.configureExtensions([]); /* No extension navigation when the authorised list is unavailable. */ }
    },
    showDataTablePage: async function (selectedTab, assignmentNotice, recoveryId) {
      var focusView = document.activeElement?.matches('#extensions_content .nav-tabs button');
      var run = show(extensionText("lang_extensions", "Extensions"));
      var branch = String(PosnicPro.local.get("branch_id_set") || "");
      // Recovery has its own payment and stock warnings. For other views,
      // discard the entire review, including open dialogs and staged files.
      function invalidateBranch() {
        if (run !== generation) return;
        close();
        status(extensionText("lang_extension_branch_changed", "The branch changed. Reopen Extensions to check the current branch before continuing."));
        const reopen = document.createElement("button");
        reopen.type = "button";
        reopen.className = "btn btn-primary";
        reopen.textContent = extensionText("lang_extension_reopen", "Reopen Extensions");
        reopen.onclick = () => PosnicPro.extensions.showDataTablePage(selectedTab);
        document.getElementById("extensions_content").replaceChildren(reopen);
        reopen.focus();
      }
      if (selectedTab !== "recovery") {
        watchExtensionBranch(() => {
          if (branch !== String(PosnicPro.local.get("branch_id_set") || "")) invalidateBranch();
        });
      }
      try {
        var data = await request("");
        if (run !== generation) return;
        if (branch !== String(PosnicPro.local.get("branch_id_set") || "")) {
          invalidateBranch();
          return;
        }
        var content = document.getElementById("extensions_content");
        if (data.canManage && Array.isArray(data.backgroundExtensions)) {
          data = Object.assign({}, data, { extensions: data.extensions.concat(data.backgroundExtensions) });
        }
        var installing = (selectedTab === "installation" || selectedTab === "upload") && data.canManage;
        var tabs = document.createElement("div");
        tabs.className = "nav nav-tabs mb-3";
        tabs.setAttribute("aria-label", extensionText("lang_extension_views", "Extension views"));
        function tab(label, name, active) {
          var button = document.createElement("button");
          button.type = "button";
          button.className = "nav-link" + (active ? " active" : "");
          button.append(extensionIcon(name), label);
          button.setAttribute("aria-pressed", String(active));
          button.onclick = function () {
            PosnicPro.extensions.showDataTablePage(name);
          };
          tabs.append(button);
        }
        var recovery = selectedTab === "recovery" && data.canManage;
        var marketplace = selectedTab === "marketplace" && data.canManage;
        if (data.canManage) tab(extensionText("lang_extension_market", "Marketplace"), "marketplace", marketplace);
        const owned = extensionText("lang_extension_owned", "Your extensions");
        tab(data.safeReason ? owned : owned + " (" + data.extensions.length + ")", "installed", !installing && !marketplace && !recovery);
        if (data.canManage) tab(extensionText("lang_extension_install", "Install or update"), "installation", installing);
        if (data.canManage) tab(extensionText("lang_extension_recovery", "Recovery"), "recovery", recovery);
        content.append(tabs);
        if (focusView && document.activeElement === document.body)
          tabs.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
        if (data.safeReason) {
          var paused = document.createElement("div");
          paused.id = "extensions_safe_notice";
          paused.className = "alert alert-warning";
          paused.setAttribute("role", "status");
          paused.textContent = (data.safeReason === "interrupted"
            ? "Two starts did not finish. Posnic paused extensions and connectors to reopen the till."
            : data.safeReason === "unavailable"
              ? "Posnic paused extensions because the startup safety record is unavailable. Check local storage."
              : "Extensions and connectors are paused for this session.") +
            (data.canManage ? " Check Recovery first. When the installation is safe, choose Exit extension safe mode in the Windows tray." : " Contact your shop manager.");
          content.append(paused);
        }
        if (recovery) {
          status(extensionText("lang_extension_recovery_intro", "Recover installed extensions without removing shop records."));
          await installationControls(run, false, true, data.extensions, recoveryId);
          return;
        }
        if (marketplace) {
          status("Browse published extensions for this shop.");
          await installationControls(run, true, false, data.extensions);
          return;
        }
        if (installing) {
          status(selectedTab === "upload" ? "Review a signed extension package." :
            typeof assignmentNotice === "string" ? assignmentNotice : "Manage extensions and review updates for this shop.");
          await installationControls(run, false, false, data.extensions, null, selectedTab === "upload");
          return;
        }
        status(
          data.extensions.length
            ? "Extensions available to you in this shop."
            : data.safeReason ? "Extensions are paused for this session." : "No extensions are enabled for this shop.",
        );
        var search = document.createElement("input");
        search.type = "search";
        search.className = "form-control mb-3";
        search.placeholder = "Search installed extensions…";
        search.setAttribute("aria-label", "Search installed extensions");
        search.style.maxWidth = "420px";
        var state = document.createElement("select");
        state.className = "form-control mb-3";
        state.style.maxWidth = "180px";
        state.setAttribute("aria-label", "Extension status");
        [["","All statuses"],["enabled","Enabled"],["disabled","Disabled"],["blocked","Blocked"],["removed","Removed"]].forEach(function (entry) {
          state.add(new Option(entry[1],entry[0]));
        });
        if (data.extensions.length) {
          var filters = document.createElement("div");
          filters.className = "d-flex flex-wrap";
          search.classList.add("mr-2");
          filters.append(search, state);
          content.append(filters);
        }
        var list = document.createElement("div");
        list.className = "row";
        content.append(list);
        function renderInstalled() {
          list.replaceChildren();
          var query = search.value.trim().toLowerCase();
          var matches = data.extensions.filter(function (item) {
            var status = item.needsRecoveryStop ? "blocked" : item.installed === false ? "removed" : item.enabled === false ? "disabled" : "enabled";
            if (state.value && status !== state.value) return false;
            return (item.displayName + " " + item.id + " " + item.version)
              .toLowerCase().includes(query);
          });
          matches.forEach(function (item) {
            var column = document.createElement("div");
            column.className = "col-12 col-md-6 col-xl-4 mb-3";
            var card = document.createElement("article");
            card.className = "card h-100";
            var body = document.createElement("div");
            body.className = "card-body";
            var heading = document.createElement("h5");
            var link = document.createElement(item.backgroundOnly ? "span" : "a");
            if (!item.backgroundOnly && item.enabled !== false)
              link.href = "#/extensions/" + encodeURIComponent(item.id);
            link.textContent = item.displayName + " · " + item.version;
            link.style.overflowWrap = "anywhere";
            heading.append(link);
            var enabled = document.createElement("span");
            enabled.className = "badge mb-2 " + (item.enabled === false ? "badge-secondary" : "badge-success");
            enabled.textContent = item.needsRecoveryStop ? "Blocked" : item.installed === false ? "Removed · data retained" : item.enabled === false ? "Disabled" : "Enabled";
            var note = document.createElement("p");
            note.className = "text-muted mb-0";
            note.textContent = item.installed === false ? "Removed from this shop. Restore the verified package, then enable it to resume."
              : item.enabled === false
              ? "Data is retained. Enable this extension to use its tools."
              : item.backgroundOnly ? "This extension runs without a separate page."
              : "Open this extension to use its tools.";
            body.append(enabled, heading, note);
            if (data.canManage) {
              if (item.releaseWarning) {
                note.className = "alert alert-warning py-2 px-2";
                note.setAttribute("role", "status");
                note.textContent = item.releaseWarning === "withdrawn"
                  ? "Posnic withdrew this version. " + (item.enabled === false && !item.needsRecoveryStop
                    ? "Install an approved replacement before enabling it."
                    : "Use Recovery to disable it and keep your data.")
                  : "Release review unavailable. Refresh the signed approval list before enabling this version.";
              }
              var assignment = item.assignment;
              var required = assignment && assignment.policy === "required";
              if (assignment) {
                var policy = document.createElement("p");
                policy.className = "small mt-3 mb-1 font-weight-bold";
                policy.textContent = required ? "Required by Posnic" :
                  assignment.policy === "assigned" ? "Assigned by shop" : "Assignment status unavailable";
                var progress = document.createElement("p");
                progress.className = "small mb-1";
                progress.style.overflowWrap = "anywhere";
                var target = assignment.version && assignment.version !== item.version
                  ? "Version " + assignment.version + " · " : "";
                var states = {
                  current: "Assigned version installed",
                  queued: "Waiting for restart",
                  "needs-approval": "Permission review needed",
                  unavailable: "Unavailable. Check the assignment before retrying.",
                  quarantined: "Blocked after rollback",
                  conflict: "Installation conflict. Review the pending changes.",
                  expired: "Offline kit expired",
                  refresh: "Check assignments for the latest status."
                };
                progress.textContent = assignment.state === "disabled"
                  ? "Assignment retained while stopped." : target + (states[assignment.state] || states.refresh);
                if (["unavailable","quarantined","conflict","expired"].includes(assignment.state))
                  progress.classList.add("alert", "alert-warning", "py-2", "px-2");
                body.append(policy, progress);
              }
              var connectorIssue = false;
              if (item.connectorState && item.enabled !== false && item.installed !== false) {
                var connector = document.createElement("p");
                var connectorMessages = {
                  running: "Connector process running on this till.",
                  restarting: "Connector restarting. Reopen Your extensions to check again.",
                  stopped: "Connector stopped. Check its setup before restarting Posnic.",
                  failed: "Connector failed. Open recovery to pause the extension.",
                  disabled: "Connector disabled on this till.",
                  "setup-required": "Connector setup required on this till.",
                  "version-mismatch": "Connector version mismatch. Check the approved package before restarting Posnic.",
                  unknown: "Connector status unavailable. Reopen Your extensions to check again."
                };
                connectorIssue = ["stopped", "failed", "version-mismatch"].includes(item.connectorState);
                connector.className = "small mt-2 mb-1";
                if (connectorIssue || item.connectorState === "setup-required")
                  connector.classList.add("alert", "alert-warning", "py-2", "px-2");
                connector.textContent = Object.prototype.hasOwnProperty.call(connectorMessages, item.connectorState)
                  ? connectorMessages[item.connectorState] : connectorMessages.unknown;
                body.append(connector);
              }
              if (connectorIssue || item.releaseWarning || required || (assignment && assignment.policy === "unknown") || item.enabled === false) {
                var recover = document.createElement("button");
                recover.type = "button";
                recover.className = "btn btn-outline-primary mt-3 mr-2";
                recover.textContent = "Open recovery";
                recover.setAttribute("aria-label", "Open recovery for " + item.displayName);
                recover.onclick = function () {
                  if (run !== generation || branch !== String(PosnicPro.local.get("branch_id_set") || "")) {
                    status("The shop changed. Reopen Extensions before recovery.");
                    return;
                  }
                  PosnicPro.extensions.showDataTablePage("recovery", null, item.id);
                };
                if (item.installed !== false) body.append(recover);
              }
              var toggle = document.createElement("button");
              toggle.type = "button";
              toggle.className = "btn btn-light mt-3";
              toggle.textContent = item.enabled === false ? "Enable" : "Disable";
              toggle.setAttribute("aria-label", toggle.textContent + " " + item.displayName);
              toggle.onclick = async function () {
                if (run !== generation || branch !== String(PosnicPro.local.get("branch_id_set") || "")) {
                  status("The shop changed. Reopen Extensions before changing an extension.");
                  return;
                }
                toggle.disabled = true;
                try {
                  await request("/" + encodeURIComponent(item.id) + "/enabled", { enabled: item.enabled === false });
                  await PosnicPro.extensions.refreshMenu();
                  if (run === generation) await PosnicPro.extensions.showDataTablePage();
                } catch (error) {
                  if (run === generation) {
                    status(error.code === "extension_operation_in_progress"
                      ? "Finish or recover the extension's current operation, then try again. No data has been removed."
                      : error.message);
                    toggle.disabled = false;
                  }
                }
              };
              if (item.installed !== false && (!required || item.enabled === false) &&
                  !(item.releaseWarning && item.enabled === false)) body.append(toggle);
              var removal = document.createElement("button");
              removal.type = "button";
              removal.className = "btn btn-light mt-3 ml-2";
              removal.textContent = item.installed === false ? "Restore" : "Remove from shop";
              removal.onclick = async function () {
                function current() { return run === generation && branch === String(PosnicPro.local.get("branch_id_set") || ""); }
                if (!current()) return;
                if (item.installed !== false && !window.confirm("Remove this extension from this shop? Basket data, stock, sales and payment records will be retained. Other shops are unchanged. You can restore it later.")) return;
                removal.disabled = true;
                try {
                  await request("/" + encodeURIComponent(item.id) + "/installed", { installed: item.installed === false, retainData: true });
                  if (!current()) return;
                  await PosnicPro.extensions.refreshMenu();
                  if (current()) await PosnicPro.extensions.showDataTablePage();
                } catch (error) {
                  if (current()) {
                    status(error.code === "extension_payment_unresolved" ? "Finish or cancel pending payments before removing this extension. No data was removed." : error.message);
                    removal.disabled = false;
                  }
                }
              };
              if (!required || item.installed === false) body.append(removal);
              var history = document.createElement("button");
              history.type = "button";
              history.className = "btn btn-light mt-3 ml-2";
              history.textContent = "Activity";
              history.setAttribute("aria-label", "Activity for " + item.displayName);
              var activity = document.createElement("div");
              activity.className = "mt-3";
              activity.hidden = true;
              activity.setAttribute("role", "status");
              var cursor;
              async function loadActivity() {
                function current() {
                  return run === generation && body.isConnected &&
                    branch === String(PosnicPro.local.get("branch_id_set") || "");
                }
                if (!current()) return;
                history.disabled = true;
                activity.hidden = false;
                try {
                  var result = await request("/" + encodeURIComponent(item.id) +
                    "/lifecycle-history" + (cursor ? "?before=" + cursor : ""));
                  if (!current()) return;
                  if (!cursor) activity.replaceChildren();
                  if (!result.events.length && !cursor) activity.textContent = "No activation changes recorded.";
                  result.events.forEach(function (event) {
                    var entry = document.createElement("p");
                    entry.className = "small mb-2";
                    entry.textContent = ({ enabled: "Enabled", disabled: "Disabled", removed: "Removed from shop", restored: "Restored" }[event.action] || "Lifecycle change") +
                      " · " + new Date(event.changedAt).toLocaleString() +
                      " · v" + event.version + " · Staff ID: " + event.actorId;
                    activity.append(entry);
                  });
                  cursor = result.next;
                  history.textContent = cursor ? "Older activity" : "Refresh activity";
                } catch (error) {
                  if (current()) status(error.message);
                } finally {
                  if (current()) history.disabled = false;
                }
              }
              history.onclick = loadActivity;
              body.append(history, activity);
            }
            card.append(body);
            column.append(card);
            list.append(column);
          });
          if (!matches.length && data.extensions.length) {
            var empty = document.createElement("p");
            empty.className = "col-12 text-muted";
            empty.setAttribute("role", "status");
            empty.textContent = "No installed extensions match your search.";
            list.append(empty);
          }
        }
        state.onchange = renderInstalled;
        search.oninput = renderInstalled;
        renderInstalled();
        if (data.canManage && !data.offlineKit && data.extensions.some(item => item.installed !== false)) {
          var reviewNeeded = data.extensions.some(item => item.installed !== false && item.releaseWarning);
          var updateNotice = document.createElement('div');
          updateNotice.className = 'alert alert-light border';
          updateNotice.setAttribute('role', 'status');
          updateNotice.textContent = 'Checking published updates…';
          tabs.after(updateNotice);
          // Do not block installed tools behind the update server.
          request('/installation/updates').then(function (result) {
            if (run !== generation || branch !== String(PosnicPro.local.get('branch_id_set') || '')) return;
            var available = (result.updates || []).filter(function (item) { return item.version; });
            var pendingAssignments = data.extensions.filter(function (item) {
              return item.assignment && !["current", "disabled"].includes(item.assignment.state);
            }).length;
            updateNotice.textContent = available.length
              ? PosnicPro.i18n.t('lang_extension_updates_available', 'Updates available') + ': ' + available.length + ' '
              : pendingAssignments || reviewNeeded ? "" : PosnicPro.i18n.t('lang_no_extension_updates_available', 'No extension updates available.');
            if (reviewNeeded) updateNotice.append("Check the release warnings below. ");
            if (pendingAssignments) {
              updateNotice.append(pendingAssignments === 1 ? "One branch assignment needs attention." :
                pendingAssignments + " branch assignments need attention.");
            }
            if (available.length || pendingAssignments) {
              var reviewUpdates = document.createElement('button');
              reviewUpdates.type = 'button';
              reviewUpdates.className = 'btn btn-primary btn-sm ml-2';
              reviewUpdates.textContent = pendingAssignments ? "Review assignments" :
                PosnicPro.i18n.t('lang_view_extension_updates', 'View updates');
              reviewUpdates.onclick = function () { PosnicPro.extensions.showDataTablePage('installation'); };
              updateNotice.append(reviewUpdates);
            }
          }).catch(function () {
            if (run !== generation || branch !== String(PosnicPro.local.get('branch_id_set') || '')) return;
            updateNotice.textContent = reviewNeeded ? "Unable to check updates. Check the release warnings below." :
              PosnicPro.i18n.t('lang_extension_updates_retry', 'Unable to check updates. Keep using your installed extensions and retry from Install or update.');
          });
        }
      } catch (error) {
        if (run === generation) status(error.message);
      }
    },
    showDetails: async function (id, embedded, searchDestination) {
      PosnicPro.extensions.refreshMenu();
      var run;
      if (embedded) { close(); run = generation; } else run = show("Extension");
      if (!/^[a-z][a-z0-9.-]{2,99}$/.test(id)) {
        status("Invalid extension.");
        return;
      }
      var commandBusy = false;
      var base = "/" + id;
      // Pin the branch at opening. Switching branch requires reopening
      // the frame so an old basket can never be submitted in a new shop.
      var branch = String(PosnicPro.local.get("branch_id_set") || "");
      async function afterCommand(result, commandType) {
        if (
          run !== generation ||
          branch !== String(PosnicPro.local.get("branch_id_set") || "")
        )
          return result;
        if (embedded && embedded.onCommand) embedded.onCommand(result, commandType);
        var drawer = window.electronAPI && window.electronAPI.cashDrawer;
        if (!drawer || !Array.isArray(result.hostActions)) return result;
        try {
          var config = await drawer.loadConfig();
          if (!config || !config.autoOpenOnSale) return result;
          if (!config.printerName || config.method === "serial")
            throw new Error("Choose the drawer printer in Hardware Manager.");
          for (var action of result.hostActions) {
            if (action.type !== "cash-sale-completed") continue;
            if (
              run !== generation ||
              branch !== String(PosnicPro.local.get("branch_id_set") || "")
            )
              return result;
            var claim = await request(base + "/cash-drawer", {
              saleId: action.saleId,
            });
            if (!claim.open) continue;
            // Claim is durable before IPC, so lost responses/restarts never
            // automatically pulse a second time. A miss needs manual opening.
            if (
              run !== generation ||
              branch !== String(PosnicPro.local.get("branch_id_set") || "")
            )
              return result;
            var opened = await drawer.openViaPrinter(
              config.printerName,
              config.pin || 0,
            );
            if (!opened || !opened.success)
              throw new Error(
                (opened && opened.error) || "Cash drawer did not open.",
              );
          }
        } catch (error) {
          status(
            "Sale saved. Check the cash drawer and use its manual control if needed. " +
              error.message,
          );
        }
        return result;
      }
      try {
        var data = await request(base + "/view");
        if (run !== generation) return;
        document.getElementById("extensions_title").textContent =
          data.displayName;
        status("");
        if (!embedded && data.page?.header === "extension") {
          document.querySelector("#extensions .crumbbar_padding").style.display = "none";
          document.querySelector("#extensions .contentbar").style.setProperty("padding", "60px 0 0", "important");
        }
        var printTickets = new Map();
        mounted = PosnicExtensionFrame.mount({
          container: embedded ? embedded.container : document.getElementById("extensions_content"),
          extensionId: id,
          searchDestination: searchDestination,
          title: data.displayName,
          presentation: embedded?.workspace?.presentation,
          view: data.view,
          request: function (method, input) {
            if (
              run !== generation ||
              branch !== String(PosnicPro.local.get("branch_id_set") || "")
            )
              throw new Error(
                "The shop or page changed. Reopen the extension before continuing.",
              );
            if (method === "productLabel") {
              if (commandBusy) throw Error('Finish the current operation first.');
              return productLabel(embedded?.workspace, input, () => run === generation &&
                branch === String(PosnicPro.local.get('branch_id_set') || '') && !commandBusy);
            }
            if (method === "closeWorkspace") {
              if (!embedded?.onClose || embedded.workspace?.presentation !== 'compact' || commandBusy) throw new Error('This workspace cannot close yet.');
              const message = typeof input?.message === 'string' ? input.message.slice(0,300) : '';
              setTimeout(function(){if(run === generation) embedded.onClose({message});}, 0);
              return {closed:true};
            }
            if (method === "openSale") {
              if (commandBusy || !PosnicPro.saleExtensions) throw new Error('Finish the current operation first.');
              return PosnicPro.saleExtensions.restore(id, input, branch);
            }
            if (method === "bootstrap")
              return Promise.all([
                request(base + "/capabilities"),
                request(base + "/state"),
              ]).then(function (values) {
                if (!embedded || !embedded.entityContext)
                  return { productLabelPreview: true, capabilities: values[0], namespace: values[1], salesWorkspace: embedded ? embedded.workspace : null, salesWorkspaceBridge: Boolean(PosnicPro.saleExtensions) };
                return request(base + "/entity-context", embedded.entityContext).then(function (context) {
                  return { productLabelPreview: true, capabilities: values[0], namespace: values[1], entityContext: context, salesWorkspace: embedded.workspace || null, salesWorkspaceBridge: Boolean(PosnicPro.saleExtensions) };
                });
              });
            if (method === "state") return request(base + "/state");
            if (method === "productMeasurements") return request(base + "/product-measurements", input);
            if (method === "connector") return request(base + "/connector", input).then(function(value) {
              if (run !== generation || branch !== String(PosnicPro.local.get("branch_id_set") || ""))
                throw Error('Workspace changed. Reopen the extension.');
              if (value?.printPurpose === 'shipping-label' && value.printTicket) {
                var key = crypto.randomUUID();
                // Keep the connector operation and reservation data in the parent.
                printTickets.clear();
                printTickets.set(key, {operation:input.operation, value:value.printTicket, html:value.html,
                  orderId:value.orderId, trackingId:value.trackingId});
                return Object.assign({}, value, {printTicket:key});
              }
              return value;
            });
            function hostAction(action, perform) {
              return request(base + "/host-action", {action:action}).then(function (approval) {
                if (!approval || approval.authorized !== true || run !== generation || branch !== String(PosnicPro.local.get("branch_id_set") || ""))
                  throw Error('This action is unavailable. Reopen the extension.');
                return perform();
              });
            }
            function previewDocument() {
              var ticket = input.printTicket && printTickets.get(input.printTicket);
              if (input.printTicket && (!ticket || ticket.html !== input.html ||
                  input.printPurpose !== 'shipping-label' || !ticket.trackingId ||
                  ticket.trackingId !== input.trackingId || ticket.orderId !== input.orderId))
                throw Error('Reopen the shipping label before printing.');
              if (ticket) printTickets.delete(input.printTicket);
              function coordinate(payload) {
                if (run !== generation || branch !== String(PosnicPro.local.get("branch_id_set") || ""))
                  throw Error('Workspace changed. Check the printer queue before trying again.');
                return request(base + "/connector", {operation:ticket.operation, payload:payload});
              }
              return PosnicExtensionFrame.showDocument(Object.assign({}, input, {
                reservePrint: ticket ? async function () {
                  var claim;
                  try {
                    claim = await coordinate({printPhase:'reserve', ticket:ticket.value});
                    if (!claim || typeof claim.token !== 'string' || typeof claim.id !== 'string') throw Error();
                  } catch (_) {
                    throw Error('This label could not be reserved. Check the printer queue and reopen the shipment.');
                  }
                  return async function () {
                    try {
                      var result = await coordinate({printPhase:'finish', claim:claim});
                      if (!result || !result.settled) throw Error();
                    } catch (_) {
                      throw Error('Print status could not be saved. Check the printer queue before retrying.');
                    }
                  };
                } : undefined,
                printExtensionId: id, printProfileId: undefined,
                authorizePrint: function () {
                  if (run !== generation || branch !== String(PosnicPro.local.get("branch_id_set") || ""))
                    throw Error('Workspace changed. Reopen the extension.');
                  return hostAction("document", function () { return true; });
                }
              }));
            }
            if (method === "document") return hostAction(method, previewDocument);
            if (method === "invoiceDocument") return hostAction("document", function () {
              if (input.printPurpose === 'order-invoice-settings') {
                window.location.hash = '/settings/print';
                return {opened:true};
              }
              if (input.printPurpose !== 'order-invoice') throw new Error('Invalid invoice document.');
              return previewDocument();
            });
            if (method === "download") return hostAction(method, function () { return PosnicExtensionFrame.downloadDocument(input); });
            if (method === "sales")
              return request(
                base + "/sales?after=" + encodeURIComponent(input.after || ""),
              );
            if (method === "exportReport") return hostAction(method, function () { return exportReport(input); });
            if (method === "salesReport")
              return request(
                base +
                  "/sales-report?day=" +
                  encodeURIComponent(input.day || "") + "&endDay=" + encodeURIComponent(input.endDay || input.day || ""),
              );
            if (method === "catalogue")
              return request(
                base +
                  "/catalogue?q=" +
                  encodeURIComponent(input.query || "") +
                  "&after=" +
                  encodeURIComponent(input.after || ""),
              );
            if (method === "command") {
              commandBusy = true;
              if (embedded && embedded.onBusy) embedded.onBusy(true);
              return request(
                base + "/commands",
                {
                  expectedRevision: input.expectedRevision,
                  command: input.command,
                },
                input.requestKey,
              ).then(async function(result){const completed = await afterCommand(result, input.command?.type);commandBusy=false;if(embedded && embedded.onBusy) embedded.onBusy(false);return completed;},function(error){if(embedded?.onError)embedded.onError(error);commandBusy=!error.code || error.code === 'EXTENSION_CONNECTION_FAILED';if(embedded && embedded.onBusy) embedded.onBusy(commandBusy);throw error;});
            }
            if (method === "recover") {
              commandBusy = true;
              if (embedded?.onBusy) embedded.onBusy(true);
              return request(base + "/recover", {}).then(afterCommand).then(function(result){commandBusy=false;if(embedded?.onBusy) embedded.onBusy(false);return result;},function(error){commandBusy=false;if(embedded?.onBusy) embedded.onBusy(false);if(embedded?.onError) embedded.onError(error);throw error;});
            }
            if (method === "receipt")
              return hostAction("receipt", function () { return request(base + "/receipt", input); }).then(
                async function (receipt) {
                  if (
                    run !== generation ||
                    branch !==
                      String(PosnicPro.local.get("branch_id_set") || "")
                  )
                    throw new Error(
                      "The shop changed. Reopen the extension before printing.",
                    );
                  var document = receipt.document;
                  if (receipt.kind === "paid") {
                    if (!/^[a-f0-9]{24}$/i.test(receipt.saleId || ""))
                      throw new Error("Invalid receipt reference.");
                    document = await new Promise(function (resolve, reject) {
                      PosnicPro.request(
                        { url: "sales/" + receipt.saleId },
                        function (response) {
                          if (response.type !== "success")
                            return reject(
                              new Error(
                                response.message || "Receipt unavailable.",
                              ),
                            );
                          resolve(response.data);
                        },
                        function () {
                          reject(new Error("Could not load the paid receipt."));
                        },
                      );
                    });
                  }
                  if (
                    run !== generation ||
                    branch !==
                      String(PosnicPro.local.get("branch_id_set") || "")
                  )
                    throw new Error(
                      "The shop changed. Reopen the extension before printing.",
                    );
                  if (!document || !PosnicPro.receiptDesigner)
                    throw new Error("Receipt printing is unavailable.");
                  return PosnicPro.receiptDesigner.printSale(
                    document,
                    undefined,
                    false,
                    { preserveWorkspace: true, propagateFailure: true },
                  );
                },
              );
            throw new Error(
              "This host does not support that extension operation yet.",
            );
          },
        });
      } catch (error) {
        if (run === generation) { if (embedded) embedded.container.textContent = error.message; else status(error.message); }
      }
    },
  };
  window.addEventListener("hashchange", function () {
    if (!/^#\/?extensions(?:\/|$)/.test(window.location.hash)) close();
  });
})();
