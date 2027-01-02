/* global PosnicPro, PosnicShelfLabels, $ */
(function (app) {
  'use strict';
  const labels = {
    'Quick Stock': 'lang_quick_stock',
    Supplier: 'lang_supplier',
    Quantity: 'lang_quantity',
    'Current stock': 'lang_current_stock',
    'New stock': 'lang_new_stock',
    'Selling price': 'lang_selling_price_2',
    'Cost price': 'lang_cost_price_2',
    Category: 'lang_category',
    Unit: 'lang_unit_title',
    Tax: 'lang_module_tax',
    Margin: 'lang_margin',
    Cancel: 'lang_cancel',
    Search: 'lang_search',
    Barcode: 'lang_barcode_title',
  };
  function translate(container) {
    if (!app.i18n?.t) return;
    const nodes = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    while (nodes.nextNode()) {
      const node = nodes.currentNode,
        key = labels[node.data.trim()];
      if (typeof key === 'string') node.data = app.i18n.t(key, node.data.trim());
    }
  }
  function enabled() {
    try {
      const s = JSON.parse(app.local.get('general_settings') || '{}');
      return (
        ![false, 'false'].includes(s.stock_management) &&
        app.checkAccess('item', 'read') &&
        app.checkAccess('item', 'write')
      );
    } catch {
      return false;
    }
  }
  const httpPost = 'POST';
  function api(query, body) {
    const method = body ? httpPost : 'GET';
    return new Promise((resolve, reject) => {
      app.request(
        {
          url: 'inventory-counts/quick-stock' + query,
          method,
          ...(body ? { data: JSON.stringify(body) } : {}),
        },
        (r) => {
          if (r.type === 'success' && r.data) resolve(r.data);
          else reject(Error(r.message || 'Check your session and retry.'));
        },
        (xhr) =>
          reject(
            Object.assign(
              Error(
                xhr.responseJSON?.message || 'Cannot reach the shop server. Reconnect and retry.'
              ),
              { status: xhr.status }
            )
          )
      );
    });
  }
  let listNumber = 0;
  // Keep focus in the input so scanners and keyboard users can keep typing.
  function choices(input, list) {
    const id = 'qs-options-' + ++listNumber;
    list.id = id;
    list.setAttribute('role', 'listbox');
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-controls', id);
    input.setAttribute('aria-expanded', 'false');
    let current = -1;
    function highlight(index) {
      const old = list.querySelector('[aria-selected="true"]');
      if (old) old.setAttribute('aria-selected', 'false');
      current = index;
      const next = list.querySelectorAll('[role="option"]')[index];
      if (!next) return input.removeAttribute('aria-activedescendant');
      next.setAttribute('aria-selected', 'true');
      input.setAttribute('aria-activedescendant', next.id);
      next.scrollIntoView({ block: 'nearest' });
    }
    function close() {
      highlight(-1);
      list.hidden = true;
      list.replaceChildren();
      input.setAttribute('aria-expanded', 'false');
    }
    function add(label, select) {
      const option = document.createElement('button');
      option.type = 'button';
      option.className = 'qs-match';
      option.id = id + '-' + list.childElementCount;
      option.tabIndex = -1;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', 'false');
      option.textContent = label;
      option.onmousedown = (e) => e.preventDefault();
      option.onclick = select;
      list.append(option);
      list.hidden = false;
      input.setAttribute('aria-expanded', 'true');
      return option;
    }
    function move(direction) {
      const count = list.querySelectorAll('[role="option"]').length;
      if (!count) return;
      const down = direction === 'ArrowDown';
      highlight(current < 0 ? (down ? 0 : count - 1) : (current + (down ? 1 : -1) + count) % count);
    }
    function key(e) {
      const options = list.querySelectorAll('[role="option"]');
      const count = options.length;
      if (!count || list.hidden || e.isComposing) return false;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        move(e.key);
      } else if (e.key === 'Enter' && current >= 0) {
        e.preventDefault();
        if (!e.repeat) options[current].click();
      } else return false;
      return true;
    }
    close();
    return { add, key, close, move };
  }

  function mount(host, dialog) {
    const branch = app.local.get('branch_id_set');
    const root = document.createElement('div');
    host.replaceChildren(root);
    root.className = 'qs-box';
    root.innerHTML = `<div class="qs-row qs-head"><strong class="qs-grow"><lang class="lang_quick_stock">Quick Stock</lang></strong><span class="qs-branch"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 10v11h18V10M2 10l3-7h14l3 7M2 10q3 5 7 0 3 5 6 0 4 5 7 0M10 21v-6h4v6"/></svg><span data-id="branch"></span></span><button data-id="close" aria-label="Close" data-t-aria-label="lang_close_title"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div>
<div class="qs-sheet">
<div class="qs-row qs-scan"><label><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 8V4h4m10 0h4v4m0 8v4h-4M7 20H3v-4M7 8v8m3-8v8m4-8v8m3-8v8"/></svg><input data-id="scan" aria-label="Search or scan barcode" data-t-aria-label="lang_search_or_scan_barcode" placeholder="Scan barcode or search item..." data-t-placeholder="lang_scan_barcode_or_search_item" maxlength="100" autocomplete="off"></label><button data-id="search"><lang class="lang_search">Search</lang></button></div>
<div role="status" data-id="msg"></div><div data-id="matches"></div><div data-id="panel"></div></div>
<div class="qs-history"><div class="qs-row"><strong class="qs-grow"><lang class="lang_inventory_activity">Inventory activity</lang></strong>${dialog ? '' : '<a href="#/stocklogs"><lang class="lang_view_all">View All</lang></a>'}</div><div data-id="recent"></div></div>`;
    translate(root);
    const el = (k) => root.querySelector('[data-id="' + k + '"]');
    const scan = el('scan'),
      panel = el('panel'),
      msg = el('msg');
    const matches = choices(scan, el('matches'));
    let info,
      seq = 0,
      busy = false,
      dirty = false,
      kept = '',
      pending = null;
    const pendingKey = () =>
      'posnic.quick-stock.pending.' +
      [info.scope.shopId, info.scope.branchId, info.scope.staffId].join('.');
    function markPending(id) {
      try {
        if (id) localStorage.setItem(pendingKey(), id);
        else if (localStorage.getItem(pendingKey()) === pending?.id)
          localStorage.removeItem(pendingKey());
      } catch {
        /* In-memory retries remain available in restricted browsers. */
      }
    }
    const active = () =>
      root.isConnected &&
      !root.closest('[hidden]') &&
      enabled() &&
      branch === app.local.get('branch_id_set');
    const discard = () =>
      !busy &&
      (!dirty ||
        window.confirm(
          pending
            ? 'The save may have reached the server. Check stock history before entering it again. Leave?'
            : 'Discard unsaved changes?'
        ));
    const leave = (e) => {
      if ((dirty || busy) && root.isConnected && root.getClientRects().length) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', leave);
    const cleanup = () => window.removeEventListener('beforeunload', leave);
    if (dialog) dialog.addEventListener('close', cleanup, { once: true });
    else window.addEventListener('hashchange', cleanup, { once: true });
    const close = () => {
      if (discard()) {
        seq++;
        if (dialog) dialog.close();
        else location.hash = '#/items';
      }
    };
    el('close').onclick = close;
    if (!dialog) {
      const guard = (event) => {
        const link = event.target.closest('a[href^="#/"]');
        if (link && root.getClientRects().length && !discard()) {
          event.stopImmediatePropagation();
          event.preventDefault();
        }
      };
      document.addEventListener('click', guard, true);
      window.addEventListener(
        'hashchange',
        () => document.removeEventListener('click', guard, true),
        { once: true }
      );
    }
    if (dialog)
      dialog.oncancel = (e) => {
        e.preventDefault();
        close();
      };
    root.addEventListener('keydown', (e) => e.stopPropagation());
    root.addEventListener('keypress', (e) => e.stopPropagation());
    root.addEventListener('keyup', (e) => e.stopPropagation());
    function reset() {
      clearTimeout(suggestionTimer);
      clearMatches();
      dirty = false;
      pending = null;
      seq++;
      scan.value = '';
      scan.disabled = false;
      panel.innerHTML = '<div class="text-center py-5"><lang class="lang_search_or_scan_barcode">Search or scan barcode</lang></div>';
      if (info.prices) {
        const add = document.createElement('button');
        add.className = 'btn btn-outline-primary btn-block';
        add.textContent = '+ Create Item';
        add.onclick = () => {
          seq++;
          edit(null, scan.value.trim());
        };
        panel.append(add);
      }
      scan.focus();
    }
    function print(id) {
      if (!active() || !window.PosnicShelfLabels) {
        msg.textContent = 'Open Items to print this label.';
        return;
      }
      if (dialog) dialog.close();
      window.PosnicShelfLabels.open(id);
    }
    function edit(item, code) {
      clearMatches();
      msg.textContent = '';
      seq++;
      const create = !item;
      if (create && !info.prices) {
        msg.textContent = 'Item not found. Ask a manager to create it.';
        return;
      }
      dirty = false;
      pending = null;
      scan.disabled = true;
      const factor = 10 ** info.digits;
      const start = create ? 0 : item.quantity / 1000;
      panel.innerHTML = `<form><div class="qs-row qs-item"><div class="qs-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2 3 7v10l9 5 9-5V7L12 2Zm0 20V12l9-5M3 7l9 5M7.5 4.5l9 5V13"/></svg></div><div class="qs-grow"><strong data-id="name"></strong><span class="qs-meta" data-id="meta"></span></div><button ${create ? 'hidden' : ''} class="qs-print" type="button" aria-label="Print labels" data-t-aria-label="lang_print_labels" data-id="print"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 8V3h12v5M6 17H3V8h18v9h-3M6 14h12v7H6zM17 11h1"/></svg><span><lang class="lang_print_labels">Print labels</lang></span></button></div>
${
  create
    ? `<div class="qs-row qs-fields"><label>Item name *<input name="title" enterkeyhint="next" required maxlength="160"></label><label>Barcode<input name="barcode" maxlength="128"></label><svg data-id="preview" aria-hidden="true"></svg></div>
<div class="qs-row qs-fields"><div class="qs-picker"><label>Category<input data-id="category-search" autocomplete="off" maxlength="100"></label><select hidden name="category"></select><div class="qs-options" data-id="categories" hidden></div></div><label>Tax<select name="tax"></select></label><label>Unit<select name="unit"></select></label></div>`
    : ''
}<div class="qs-receive" ${create ? 'style="margin-top:18px"' : ''}>
<div class="qs-switch" ${create ? 'hidden' : ''}><button type="button" data-id="add" aria-pressed="true">＋ <lang class="lang_add_stock">Add Stock</lang></button><button type="button" data-id="reduce" aria-pressed="false">− <lang class="lang_reduce_stock">Reduce Stock</lang></button></div>
<input name="mode" type="hidden" value="receive"><input name="reason" enterkeyhint="next" hidden placeholder="Reason" data-t-placeholder="lang_stock_adjust_reason" maxlength="500" style="margin-top:12px;width:100%">
<div class="qs-math"><div><label for="qs-qty-${dialog ? 'dialog' : 'page'}">${create ? PosnicPro.i18n.t('lang_opening_stock', 'Opening stock') : PosnicPro.i18n.t('lang_quantity', 'Quantity')}</label><div class="qs-step"><button type="button" aria-label="Decrease quantity" data-t-aria-label="lang_decrease_quantity" data-id="minus">−</button><input id="qs-qty-${dialog ? 'dialog' : 'page'}" name="qty" enterkeyhint="done" type="number" required inputmode="decimal" min="1" max="999999.999"><button type="button" aria-label="Increase quantity" data-t-aria-label="lang_increase_quantity" data-id="plus">+</button></div></div>
<div class="qs-totals"><div><small><lang class="lang_current_stock">Current stock</lang></small><b data-id="current"></b></div><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12h18m-7-7 7 7-7 7"/></svg><div><small><lang class="lang_new_stock">New stock</lang></small><b data-id="balance"></b></div></div></div></div><div class="qs-row qs-fields"><div class="qs-picker"><label>Supplier<input data-id="supplier-search" autocomplete="off" maxlength="100"></label><select hidden name="supplier"></select><div class="qs-options" data-id="suppliers" hidden></div></div><label ${info.prices ? '' : 'hidden'}>Cost price<input type="number" inputmode="decimal" enterkeyhint="next" name="cost" min="0" step=".01" ${create ? '' : 'readonly'}></label><label>Selling price<input type="number" inputmode="decimal" enterkeyhint="next" name="selling" min="0" step=".01"  required ${info.prices ? '' : 'readonly'}></label><label ${info.prices ? '' : 'hidden'}>Margin<output data-id="margin"></output></label></div>
${create ? `<details style="margin-top:16px"><summary>More Item Details</summary><div class="qs-row qs-fields"><label>Item code<input name="sku"></label><label>Brand<input name="brand"></label><label>MRP<input type="number" min="0" step=".01" inputmode="decimal" enterkeyhint="next" name="mrp"></label></div><div class="qs-row qs-opts"><label><input name="inclusive" type="checkbox"> Tax inclusive</label><label><input name="weighed" type="checkbox"> Fractional quantities</label>${dialog ? '' : '<a href="#/items/new"><lang class="lang_create_item">Create item</lang></a>'}</div></details>` : ''}<div class="qs-row qs-opts"><label><input type="checkbox" name="after">Print label after saving</label><label><input type="checkbox" name="keep">Keep supplier for next item</label></div>
<div class="qs-row qs-actions"><button type="button" hidden data-id="priceOnly"><lang class="lang_save_price_only">Save price only</lang></button><button class="qs-flat" type="button" data-id="cancel"><lang class="lang_cancel_title">Cancel</lang></button><button class="qs-save" data-id="save"><span></span><kbd>Enter ↵</kbd></button></div></form>`;
      translate(panel);
      const form = panel.querySelector('form'),
        f = form.elements;
      const fill = (select, rows, label) => {
        select.add(new Option(label, ''));
        rows.forEach((r) => select.add(new Option(r.name, r.id)));
      };
      el('name').textContent = create
        ? code
          ? 'Item not found - Create Item'
          : 'Create Item'
        : item.name;
      if (create) {
        f.barcode.value = code;
        fill(f.category, info.options.categories, app.i18n.t('lang_select_category', 'Select category'));
        fill(f.tax, info.options.taxes, 'No tax');
        fill(f.unit, info.options.units, 'piece');
        f.barcode.oninput = () => {
          el('preview').replaceChildren();
          if (f.barcode.value && window.JsBarcode)
            try {
              window.JsBarcode(el('preview'), f.barcode.value, { height: 60, displayValue: false, margin: 6 });
            } catch {
              el('preview').replaceChildren();
            }
        };
        f.barcode.oninput();
      } else {
        el('meta').textContent = [
          item.category,
          item.unit,
          item.sku,
          item.active ? '' : 'Unavailable for sale',
        ]
          .filter(Boolean)
          .join(' · ');
        el('current').textContent = start;
        el('print').onclick = () => {
          if (!dialog || discard()) print(item.id);
        };
      }
      if (create) el('current').textContent = '0';
      for (const key of ['plus', 'minus'])
        el(key).onclick = () => {
          if (key === 'plus') f.qty.stepUp(Math.round(1 / Number(f.qty.step)));
          else f.qty.stepDown(Math.round(1 / Number(f.qty.step)));
          f.qty.dispatchEvent(new Event('input', { bubbles: true }));
          f.qty.focus();
        };
      for (const key of ['add', 'reduce'])
        el(key).onclick = () => {
          f.mode.value = key === 'add' ? 'receive' : 'loss';
          f.mode.dispatchEvent(new Event('input', { bubbles: true }));
          if (key === 'reduce') f.reason.focus();
          else f.qty.focus();
        };
      fill(f.supplier, info.options.suppliers, 'Select supplier');
      function inline(select, kind, rows) {
        if (!select || !app.checkAccess(kind, 'write') || !app.checkAccess(kind, 'read')) return;
        const supplier = kind === 'supplier';
        const section = document.createElement('details');
        section.className = 'my-2';
        section.innerHTML =
          '<summary>+ ' +
          (supplier ? PosnicPro.i18n.t('lang_newsupplier_title', 'Supplier') : PosnicPro.i18n.t('lang_newcategory_title', 'Category')) +
          '</summary><div class="qs-row"><input class="form-control qs-grow" placeholder="Name" data-t-placeholder="lang_name_title" maxlength="50">' +
          (supplier
            ? '<input class="form-control qs-grow" placeholder="Phone" data-t-placeholder="lang_phone_title" maxlength="20">'
            : '') +
          '<button type="button" class="btn btn-light"><lang class="lang_po_create">Create</lang></button></div>';
        select.add(new Option('+ ' + (supplier ? PosnicPro.i18n.t('lang_newsupplier_title', 'Supplier') : PosnicPro.i18n.t('lang_newcategory_title', 'Category')), '__new'));
        section.hidden = true;
        select.closest('.qs-row').after(section);
        select.onchange = () => {
          if (select.value !== '__new') return;
          select.value = '';
          section.hidden = false;
          section.open = true;
          input.focus();
        };
        section.ontoggle = () => {
          section.hidden = !section.open;
        };
        const [input, phone] = section.querySelectorAll('input');
        const button = section.querySelector('button');
        section.onkeydown = (e) => {
          if (e.key === 'Enter' && !e.isComposing) {
            e.preventDefault();
            if (!e.repeat) button.click();
          }
        };
        button.onclick = async () => {
          if (!active() || busy) return;
          const name = input.value.trim();
          if (name.length < 3) {
            msg.textContent = 'Enter at least three characters.';
            input.focus();
            return;
          }
          busy = true;
          button.disabled = true;
          try {
            let record = rows.find((r) => r.name.toLowerCase() === name.toLowerCase());
            if (!record) {
              const data = await new Promise((resolve, reject) =>
                app.request(
                  {
                    url: supplier ? 'suppliers' : 'categories',
                    method: 'POST',
                    data: JSON.stringify({
                      name,
                      branch_id: branch,
                      ...(supplier
                        ? { phone: phone.value }
                        : { apply_branches: [branch], logo: 'category.svg' }),
                    }),
                  },
                  (r) => (r.type === 'success' ? resolve(r.data) : reject(Error(r.message))),
                  () => reject(Error('Check the list before retrying.'))
                )
              );
              const id = data?._id || data?.id || data?.supplier_id || data?.category_id;
              if (!id) {
                const updated = await api('');
                record = updated.options[supplier ? 'suppliers' : 'categories'].find(
                  (r) => r.name === name
                );
              } else record = { name, id };
              if (!record) throw Error('Refresh the list to select the new record.');
              rows.push(record);
              select.add(new Option(name, record.id));
            }
            select.value = record.id;
            section.open = false;
            select.dispatchEvent(new Event('change', { bubbles: true }));
            resumeEntry();
            msg.textContent = '';
            dirty = true;
          } catch (err) {
            msg.textContent = err.message;
          } finally {
            busy = false;
            button.disabled = false;
          }
        };
      }
      inline(f.supplier, 'supplier', info.options.suppliers);
      inline(f.category, 'category', info.options.categories);
      f.supplier.value = kept || item?.supplierId || '';
      function picker(select, input, list, placeholder) {
        if (!select) return;
        const menu = choices(input, list);
        input.placeholder = placeholder;
        function restore() {
          menu.close();
          input.value = select.value ? select.selectedOptions[0].text : '';
        }
        function openList(query = '') {
          menu.close();
          const terms = query.toLowerCase().trim().split(/\s+/);
          const options = Array.from(select.options);
          let found = false;
          const add = (option) => menu.add(option.text, () => {
            select.value = option.value;
            select.dispatchEvent(new Event('change', { bubbles: true }));
            dirty = true;
            if (option.value !== '__new') resumeEntry();
          });
          for (const option of options) {
            if (option.value === '__new' || (!option.value && query)) continue;
            const name = option.text.toLowerCase();
            if (!terms.every((term) => name.includes(term))) continue;
            found = true;
            add(option);
          }
          if (!found) {
            const empty = document.createElement('div');
            empty.className = 'p-2';
            empty.setAttribute('role', 'status');
            empty.textContent = app.i18n.t('lang_no_matches', 'No matches.');
            list.hidden = false;
            input.setAttribute('aria-expanded', 'true');
            list.append(empty);
          }
          const createOption = options.find((o) => o.value === '__new');
          if (createOption) add(createOption);
          const rect = input.getBoundingClientRect();
          const bottom = dialog ? dialog.getBoundingClientRect().bottom : window.innerHeight;
          list.classList.toggle('qs-above', bottom - rect.bottom < list.offsetHeight && rect.top > bottom - rect.bottom);
          list.scrollTop = 0;
        }
        restore();
        input.onfocus = () => input.select();
        input.onclick = () => {
          if (list.hidden) {
            input.select();
            openList();
          }
        };
        input.oninput = (e) => {
          e.stopPropagation();
          openList(input.value);
        };
        input.onblur = restore;
        input.onkeydown = (e) => {
          if (e.isComposing) return;
          if (e.key === 'Escape' && !list.hidden) {
            e.preventDefault();
            restore();
            input.select();
            return;
          }
          if (list.hidden && ['Enter', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
            openList();
            if (e.key === 'Enter') return e.preventDefault();
          }
          if (menu.key(e)) return;
          if (e.key === 'Enter') {
            e.preventDefault();
            if (!e.repeat && list.firstElementChild?.matches('button')) {
              list.firstElementChild.click();
            }
          }
        };
        select.addEventListener('change', restore);
      }
      picker(f.supplier, el('supplier-search'), el('suppliers'), app.i18n.t('lang_search_suppliers', 'Search suppliers'));
      picker(f.category, el('category-search'), el('categories'), app.i18n.t('lang_search_categories', 'Search categories'));
      f.keep.checked = !!kept;
      for (const field of [f.cost, f.selling, f.mrp]) if (field) field.step = String(1 / factor);
      if (create && app.local.get('default_tax_enable_disable') !== 'false') {
        const taxId = app.local.get('default_tax_id');
        if (info.options.taxes.some((t) => t.id === taxId)) f.tax.value = taxId;
      }
      if (!info.prices) f.selling.readOnly = true;
      if (f.cost) f.cost.value = (item?.cost ?? 0).toFixed(info.digits);
      f.selling.value = item ? item.selling.toFixed(info.digits) : '';
      el('cancel').onclick = () => {
        if (discard()) {
          msg.textContent = '';
          reset();
        }
      };
      const update = () => {
        el('priceOnly').hidden =
          create ||
          !info.prices ||
          Number(f.selling.value) === Number(item.selling.toFixed(info.digits)) ||
          !!f.qty.value;
        const reducing = f.mode?.value === 'loss';
        if (f.reason) {
          f.reason.hidden = !reducing;
          f.reason.required = reducing;
        }
        f.qty.step = item?.quantityScale || f.weighed?.checked ? '0.001' : '1';
        f.qty.min = create ? '0' : f.qty.step;
        el('save').firstElementChild.textContent =
          (create ? 'Create Item' : reducing ? PosnicPro.i18n.t('lang_reduce_stock', 'Reduce Stock') : PosnicPro.i18n.t('lang_add_stock', 'Add Stock')) + ' & ' + PosnicPro.i18n.t('lang_scan_next','Scan Next');
        form.classList.toggle('qs-loss', reducing);
        el('add').setAttribute('aria-pressed', String(!reducing));
        el('reduce').setAttribute('aria-pressed', String(reducing));
        el('balance').textContent = Number(
          (start + (reducing ? -1 : 1) * Number(f.qty.value)).toFixed(3)
        );
        if (f.cost && !f.selling.value) {
          el('margin').textContent = '—';
          el('margin').title = '';
          el('margin').classList.remove('text-danger');
        } else if (f.cost) {
          const tax = create
            ? info.options.taxes.find((t) => t.id === f.tax.value)?.rate || 0
            : item.taxBps / 100;
          const price =
            Number(f.selling.value) /
            ((create ? f.inclusive.checked : item.taxInclusive) ? 1 + tax / 100 : 1);
          const profit = price - Number(f.cost.value);
          el('margin').title = 'Profit ' + profit.toFixed(info.digits);
          el('margin').textContent =
            (profit < 0 ? 'Below cost · ' : '') +
            (price ? ((100 * profit) / price).toFixed(1) + '%' : '—');
          el('margin').classList.toggle('text-danger', profit < 0);
        }
      };
      update();
      form.oninput = () => {
        dirty = true;
        update();
      };
      if (item && (!item.tracked || item.quantity === null || item.requiresConfiguration)) {
        msg.textContent = 'Use full Inventory for this item.';
        el('save').disabled = true;
        return;
      }
      function focusField(field) {
        field.focus();
        field.select();
        field.scrollIntoView({ block: 'nearest' });
      }
      function resumeEntry() {
        if (create && !f.title.value.trim()) return focusField(f.title);
        if (create && !f.selling.value) return focusField(f.cost);
        if (f.mode.value === 'loss' && !f.reason.value.trim()) return focusField(f.reason);
        focusField(f.qty);
      }
      focusField(create ? f.title : f.qty);
      let beforeScan = '';
      let last = 0,
        burst = 0;
      form.addEventListener('focusin', () => {
        burst = 0;
      });
      form.onkeydown = (e) => {
        if (e.defaultPrevented || e.isComposing) return;
        if (e.key === 'Escape') {
          e.preventDefault();
          el('cancel').click();
          return;
        }
        if (e.repeat && e.key === 'Enter') return e.preventDefault();
        const field = e.target;
        if (['qty', 'selling', 'cost', 'mrp'].includes(field.name) && e.key.length === 1) {
          burst = e.timeStamp - last < 45 ? burst + 1 : 1;
          if (burst === 1) beforeScan = e.target.value;
          last = e.timeStamp;
        }
        if (burst >= 4 && e.timeStamp - last < 150 && ['Enter', 'Tab'].includes(e.key)) {
          e.preventDefault();
          e.target.value = beforeScan;
          update();
          msg.textContent = 'Check the field. Use Cancel to scan another item.';
          burst = 0;
          return;
        }
        // Enter advances through the common fields. Only quantity submits
        // a receipt. Keep native button activation and Tab navigation.
        if (e.key !== 'Enter' || !field.matches('input')) return;
        if (field === f.qty) {
          if (create && !f.selling.value) {
            e.preventDefault();
            focusField(f.selling);
          }
          return;
        }
        e.preventDefault();
        if (!field.reportValidity()) return;
        if (create && (field === f.title || field === f.barcode)) {
          if (!f.title.value.trim()) return focusField(f.title);
          return focusField(f.cost);
        }
        if (field === f.cost && !field.readOnly) return focusField(f.selling);
        resumeEntry();
      };
      el('priceOnly').onclick = () => {
        if (f.selling.reportValidity() && !f.qty.value) submit(true);
      };
      form.onsubmit = (e) => {
        e.preventDefault();
        submit(false);
      };
      async function submit(priceOnly) {
        if (busy || el('save').disabled) return;
        if (panel.querySelector('details.my-2[open]')) {
          msg.textContent = 'Finish creating the record first.';
          return;
        }
        if (!active()) {
          msg.textContent = 'Branch or access changed. Reopen Quick Stock.';
          return;
        }
        const cents = (input) => Math.round(Number(input.value) * factor);
        const quantity = Math.round(Number(f.qty.value) * 1000);
        const body = {
          scope: info.scope,
          digits: info.digits,
          supplierId: f.supplier.value,
          priceOnly,
        };
        if (create)
          body.product = {
            name: f.title.value,
            barcode: f.barcode.value,
            sku: f.sku.value,
            brand: f.brand.value,
            supplierId: f.supplier.value,
            categoryId: f.category.value,
            unit: f.unit.selectedOptions[0].text,
            taxId: f.tax.value,
            price: cents(f.selling),
            cost: cents(f.cost),
            mrp: cents(f.mrp),
            opening: quantity,
            tracked: true,
            available: true,
            weighed: f.weighed.checked,
            taxInclusive: f.inclusive.checked,
          };
        else
          Object.assign(
            body,
            {
              itemId: item.id,
              quantity,
              mode: priceOnly ? 'receive' : f.mode.value,
              reason: priceOnly
                ? 'Price change'
                : f.mode.value === 'receive'
                  ? 'Quick Stock'
                  : f.reason.value,
            },
            info.prices && Number(f.selling.value) !== Number(item.selling.toFixed(info.digits))
              ? { selling: cents(f.selling), previous: item.selling }
              : {}
          );
        if (pending && pending.payload !== JSON.stringify(body)) {
          msg.textContent = 'Save unresolved. Check history before changing values.';
          return;
        }
        pending ??= {
          payload: JSON.stringify(body),
          id: Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-'),
        };
        dirty = busy = true;
        el('save').disabled = true;
        try {
          markPending(pending.id);
          const result = await api('', { ...body, id: pending.id });
          markPending(null);
          if (!active()) throw Error('Branch changed. Check stock history.');
          if (!result.item && result.state !== 'complete') {
            pending = null;
            throw Error('Stock or price conflict. Check inventory and rescan.');
          }
          const id = result.item?.id || item.id;
          const line = result.lines?.[0];
          const summary = priceOnly
            ? item.name + ' · Selling price ' + f.selling.value
            : (result.item?.name || item.name) +
              ' · ' +
              (body.mode === 'loss' ? '−' : '+') +
              quantity / 1000 +
              ' → ' +
              (result.item?.quantity ?? line.actualClosing) / 1000;
          const row = document.createElement('div');
          row.className = 'qs-log';
          const title = document.createElement('span');
          title.className = 'qs-grow';
          title.textContent = summary;
          const time = document.createElement('small');
          time.textContent = new Date().toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
          });
          row.append(title, time);
          const retry = document.createElement('button');
          retry.className = 'qs-flat';
          retry.textContent = 'Print labels';
          retry.onclick = () => print(id);
          row.append(retry);
          el('recent').prepend(row);
          if (el('recent').children.length > 8) el('recent').lastChild.remove();
          kept = f.keep.checked ? f.supplier.value : '';
          const after = f.after.checked;
          reset();
          msg.textContent = 'Saved · ' + summary;
          if (after) print(id);
        } catch (err) {
          if ([400, 422].includes(err.status)) {
            markPending(null);
            pending = null;
          }
          msg.textContent =
            err.message + (pending ? ' Check stock history or retry the same values.' : '');
        } finally {
          busy = false;
          if (el('save')) el('save').disabled = false;
        }
      }
    }
    let suggestionTimer, pendingArrow;
    function clearMatches() {
      pendingArrow = null;
      matches.close();
    }
    async function search(preview = false) {
      clearTimeout(suggestionTimer);
      if (!preview) pendingArrow = null;
      if (!info && !busy) {
        mount(host, dialog);
        return;
      }
      if (!info || busy || scan.disabled || !scan.value.trim()) return;
      if (!active()) {
        msg.textContent = 'Branch changed. Reopen Quick Stock.';
        return;
      }
      const q = scan.value.trim(),
        token = ++seq;
      panel.replaceChildren();
      matches.close();
      msg.textContent = 'Searching…';
      try {
        const data = await api('?q=' + encodeURIComponent(q));
        if (seq !== token || !active()) return;
        if (JSON.stringify(data.scope) !== JSON.stringify(info.scope))
          throw Error('Branch changed. Reopen Quick Stock.');
        msg.textContent = '';
        // Suggestions never take focus or open a form mid-scan.
        if (!data.rows.length) {
          pendingArrow = null;
          if (!preview) return edit(null, q);
          msg.textContent = app.i18n.t('lang_no_matching_items_try_another_name_or_code', 'No matching items. Try another name or code.');
          if (info.prices) {
            const add = document.createElement('button');
            add.type = 'button';
            add.className = 'btn btn-outline-primary btn-block';
            add.textContent = '+ ' + app.i18n.t('lang_create_item', 'Create Item');
            add.onclick = () => edit(null, q);
            panel.append(add);
          }
          return;
        }
        if (!preview && data.exact && data.rows.length === 1) return edit(data.rows[0], q);
        msg.textContent = data.more ? PosnicPro.i18n.t('lang_search_and_pick_items_to_adjust', 'Search and pick items to adjust.') : PosnicPro.i18n.t('lang_choose_item', 'Choose item');
        // Prefer a name prefix over matches in a unit or later word.
        const needle = q.toLowerCase();
        const rank = (row) => {
          const name = row.name.toLowerCase();
          return name === needle ? 0 : name.startsWith(needle) ? 1 : 2;
        };
        if (!data.exact) data.rows.sort((a, b) => rank(a) - rank(b));
        for (const row of data.rows) {
          const b = matches.add(row.name, () => edit(row, q));
          const detail = [row.barcode, row.sku, row.category].filter(Boolean).join(' · ');
          if (detail) {
            const meta = document.createElement('small');
            meta.textContent = detail;
            b.append(meta);
          }
        }
        if (pendingArrow) {
          matches.move(pendingArrow);
          pendingArrow = null;
        }
      } catch (err) {
        if (seq === token) {
          pendingArrow = null;
          msg.textContent = err.message;
        }
      }
    }
    scan.oninput = (event) => {
      clearTimeout(suggestionTimer);
      seq++;
      clearMatches();
      panel.replaceChildren();
      msg.textContent = '';
      if (!scan.value && info) return reset();
      if (!event.isComposing && scan.value.trim().length >= 2) {
        suggestionTimer = setTimeout(() => {
          if (active() && root.getClientRects().length) search(true);
        }, 250);
      }
    };
    scan.onkeydown = (e) => {
      if (matches.key(e)) return;
      if (!e.isComposing && scan.value.trim() && ['ArrowDown', 'ArrowUp'].includes(e.key)) {
        e.preventDefault();
        if (!pendingArrow) {
          pendingArrow = e.key;
          search(true);
        }
        return;
      }
      if (e.key === 'Escape' && scan.value && !e.isComposing) {
        e.preventDefault();
        clearTimeout(suggestionTimer);
        msg.textContent = '';
        reset();
        return;
      }
      if (!e.isComposing && (e.key === 'Enter' || (e.key === 'Tab' && scan.value))) {
        e.preventDefault();
        if (!e.repeat) search();
      }
    };
    el('search').onclick = () => {
      if (!scan.disabled) scan.focus();
      search();
    };
    scan.disabled = true;
    api('')
      .then((data) => {
        if (active()) {
          info = data;
          el('branch').textContent = data.branch;
          let interrupted;
          try {
            interrupted = localStorage.getItem(pendingKey());
          } catch {
            /* unavailable */
          }
          if (interrupted) {
            msg.textContent =
              'A previous save was interrupted. Check Inventory logs and Items before receiving again. Reference ' +
              interrupted;
            const checked = document.createElement('button');
            checked.className = 'btn btn-outline-primary mt-2';
            checked.textContent = 'I checked the previous save';
            checked.onclick = () => {
              pending = { id: interrupted };
              markPending(null);
              msg.textContent = '';
              reset();
            };
            panel.append(checked);
            return;
          }
          reset();
        }
      })
      .catch((err) => {
        msg.textContent = err.message;
      });
  }
  app.quickstock = {
    refresh() {
      document.querySelectorAll('.qs-entry').forEach((a) => (a.hidden = !enabled()));
    },
    showDataTablePage() {
      if (!enabled()) {
        location.hash = '#/items';
        return;
      }
      $('.page_loader').hide();
      $('#quickstock').show();
      mount(document.getElementById('qs-workspace'));
    },
  };
  $(document).on('click', '#qs-sale', function (e) {
    e.preventDefault();
    if (!enabled() || $('.modal.show,.payment-lockable:disabled,dialog[open]').length) return;
    const dialog = document.createElement('dialog');
    dialog.id = 'qs-dialog';
    dialog.innerHTML = '<div class="card mb-0"><div class="card-body"></div></div>';
    document.body.append(dialog);
    dialog.onclose = () => dialog.remove();
    dialog.showModal();
    mount(dialog.querySelector('.card-body'), dialog);
  });
  document.addEventListener('keydown', (e) => {
    if (
      e.altKey &&
      e.shiftKey &&
      e.code === 'KeyS' &&
      !e.repeat &&
      enabled() &&
      !document.querySelector('dialog[open],.modal.show')
    ) {
      if (e.target.closest('input,textarea,[contenteditable=true]')) return;
      e.preventDefault();
      if (location.hash.startsWith('#/sales')) document.getElementById('qs-sale')?.click();
      else location.hash = '#/quickstock';
    }
  });
  $(app.quickstock.refresh);
})(PosnicPro);
