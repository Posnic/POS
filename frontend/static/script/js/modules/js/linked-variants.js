(function (P, $) {
  'use strict';
  const columns = [
    'action',
    'group_sku',
    'product',
    'sku',
    'barcode',
    'selling_price',
    'company_price',
    'mrp_price',
    'current_stock',
    'stock',
    'item_id',
    'version',
  ];
  const aliases = {
    itemid: 'sku',
    sku_id: 'sku',
    barcode_id: 'barcode',
    variant_parent_name: 'product',
    available_quantity: 'stock',
    price: 'selling_price',
    cost: 'company_price',
  };
  const example = [
    [
      'create',
      'TS-01',
      'Café shirt',
      'TS-01',
      '001230',
      '24.50',
      '10',
      '29',
      '',
      '8',
      '',
      '',
      '青',
      'S',
      'Cotton',
    ],
    [
      'create',
      'TS-01',
      'Café shirt',
      'TS-02',
      '001231',
      '26',
      '11',
      '31',
      '',
      '0',
      '',
      '',
      'Red',
      'XL',
      'Linen',
    ],
  ];
  function matrix(rows) {
    const axes = new Map();
    const key = (axis) => axis.normalize('NFC').toLowerCase();
    rows.forEach((row) => row.attributes.forEach((pair) => axes.set(key(pair.axis), pair.axis)));
    const headers = columns.concat(Array.from(axes.values(), (axis) => 'attr:' + axis));
    return [
      headers,
      ...rows.map((row) => {
        const attr = new Map(row.attributes.map((pair) => [key(pair.axis), pair.value]));
        return columns
          .map((k) => row[k] ?? '')
          .concat(Array.from(axes.keys(), (a) => attr.get(a) ?? ''));
      }),
    ];
  }
  function csv(table) {
    return (
      '\uFEFF' +
      table
        .map((row) =>
          row
            .map((value) => {
              const raw = String(value);
              const safe = /^[=+\-@'\t\r]/.test(raw) ? "'" + raw : raw;
              return '"' + safe.replace(/"/g, '""') + '"';
            })
            .join(','),
        )
        .join('\r\n')
    );
  }
  function download(name, table) {
    const url = URL.createObjectURL(new Blob([csv(table)], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name + '.csv';
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  function unquote(raw) {
    return String(raw).replace(/^'(?=[=+\-@'\t\r])/, '');
  }
  function mapped(records, mapping) {
    const targets = mapping
      .filter((m) => m.field)
      .map((m) => (m.field === 'attribute' ? 'attr:' + m.axis.trim().toLowerCase() : m.field));
    if (new Set(targets).size !== targets.length || targets.includes('attr:'))
      throw Error('Choose each field once and name every attribute.');
    return records.map((record) => {
      const row = { attributes: [] };
      mapping.forEach(({ field, axis }, i) => {
        const value = unquote(record[i]).trim();
        if (field === 'attribute') {
          if (value) row.attributes.push({ axis: axis.trim(), value });
        } else if (columns.includes(field)) row[field] = value;
      });
      return row;
    });
  }
  function element(tag, parent, label, cls) {
    const e = document.createElement(tag);
    if (label != null) e.textContent = label;
    if (cls) e.className = cls;
    if (parent) parent.append(e);
    return e;
  }
  function button(parent, label, click, primary) {
    const b = element(
      'button',
      parent,
      label,
      'btn ' + (primary ? 'btn-primary' : 'btn-primary-rgba'),
    );
    b.type = 'button';
    b.onclick = click;
    return b;
  }
  function input(parent, title, value = '') {
    const label = element('label', parent, title);
    const box = element('input', label, null, 'form-control');
    box.value = value;
    return box;
  }
  function open(itemId) {
    const branch = P.local.get('branch_id_set');
    const dialog = element('dialog', document.body, null, 'linked-variants');
    dialog.setAttribute('aria-label', 'Linked variants');
    const header = element('header', dialog);
    element('h3', header, itemId ? 'Add combinations' : 'Linked variants');
    let pending = false,
      ready = null;
    const close = button(header, 'Close', () => dialog.close());
    const form = element('fieldset', dialog);
    const content = element('div', form);
    const status = element('p', dialog, '', 'lv-status');
    status.setAttribute('role', 'status');
    status.tabIndex = -1;
    function showReview() {
      status.focus({ preventScroll: true });
      dialog.scrollTop = dialog.scrollHeight;
    }
    const result = element('div', dialog);
    const actions = element('footer', dialog);
    const preview = button(actions, 'Preview changes', () => review(), true);
    const apply = button(actions, 'Apply changes', () => commit(), true);
    apply.hidden = true;
    preview.disabled = true;
    function reset() {
      ready = null;
      apply.hidden = true;
      result.replaceChildren();
      status.textContent = '';
    }
    form.oninput = reset;
    form.onchange = reset;
    dialog.oncancel = (e) => {
      if (pending) e.preventDefault();
    };
    dialog.onclose = () => {
      $(dialog).find('.select2-hidden-accessible').select2('destroy');
      dialog.remove();
    };
    dialog.showModal();
    function request(body, done) {
      if (pending) return;
      if (branch !== P.local.get('branch_id_set')) {
        status.textContent = 'Branch changed. Reopen linked variants.';
        return;
      }
      pending = true;
      close.disabled = form.disabled = apply.disabled = preview.disabled = true;
      status.textContent = 'Checking the active branch…';
      function finish(r) {
        pending = false;
        close.disabled = form.disabled = apply.disabled = false;
        preview.disabled = !collect;
        status.textContent = '';
        if (!r || r.type !== 'success') {
          status.textContent = r?.message || 'Could not confirm the result. Preview again.';
          showReview();
          return;
        }
        if (branch !== P.local.get('branch_id_set')) {
          status.textContent = 'Branch changed. Reopen linked variants.';
          return;
        }
        done(r.data);
      }
      P.request(
        { url: 'items/linkedVariants', method: 'POST', data: JSON.stringify(body) },
        finish,
        (xhr) => finish(xhr?.responseJSON),
      );
    }
    let collect;
    function pageTable(labels, rows) {
      const box = element('div', result, null, 'lv-scroll');
      const grid = element('table', box, null, 'table table-sm');
      const head = element('tr', element('thead', grid));
      labels.forEach((l) => element('th', head, l));
      const tbody = element('tbody', grid);
      let offset = 0;
      function more() {
        rows.slice(offset, offset + 100).forEach((values) => {
          const tr = element('tr', tbody);
          values.forEach((v) => element('td', tr, v));
        });
        offset += 100;
        next.hidden = offset >= rows.length;
      }
      const next = button(box, 'Show 100 more', more);
      more();
    }
    function errors(data) {
      if (!data.errors.length) return false;
      if (data.pending)
        button(
          result,
          'Finish pending history',
          () => {
            reset();
            request({ mode: 'repair' }, (info) => {
              status.textContent =
                info.repaired +
                ' history entries completed. ' +
                info.pending +
                ' pending. Preview again to continue.';
            });
          },
          true,
        );
      status.textContent =
        (data.applied ? data.applied.length + ' confirmed. ' : 'Nothing applied. ') +
        data.errors.length +
        ' issue(s) to review.';
      pageTable(
        ['Record', 'Issue'],
        data.errors.map((e) => [e.row, e.message]),
      );
      showReview();
      return true;
    }
    function review() {
      reset();
      try {
        const rows = collect();
        request({ mode: 'preview', rows }, (data) => {
          if (errors(data)) return;
          const count = data.rows.filter((r) => r.kind !== 'skip').length;
          status.textContent =
            count +
            (count === 1 ? ' change · ' : ' changes · ') +
            (rows.length - count) +
            ' unchanged. New items track stock. Blank opening stock starts at zero.';
          pageTable(
            ['Record', 'Action', 'Product', 'Combination', 'SKU', 'Changes'],
            data.rows.map((r) => [
              r.row,
              r.kind,
              r.product,
              r.value,
              r.sku,
              r.changes
                .map(
                  (c) =>
                    c.field.replaceAll('_', ' ') +
                    ' ' +
                    (c.before === '' ? '' : c.before + ' → ') +
                    c.after,
                )
                .join(', '),
            ]),
          );
          ready = { rows, token: data.token };
          apply.hidden = !count;
          apply.textContent = 'Apply ' + count + (count === 1 ? ' change' : ' changes');
          showReview();
        });
      } catch (e) {
        status.textContent = e.message;
      }
    }
    function commit() {
      if (!ready) return;
      const payload = ready;
      reset();
      request({ mode: 'apply', ...payload }, (data) => {
        if (errors(data)) return;
        status.textContent =
          data.applied.length +
          (data.applied.length === 1 ? ' change saved.' : ' changes saved.') +
          ' Reopen the item to see the latest values.';
        form.hidden = preview.hidden = true;
        close.focus();
        if (!itemId && P.items?.showDataTablePage) P.items.showDataTablePage();
      });
    }
    function editor(rows) {
      const first = rows[0],
        link = first.action === 'link';
      element('p', content, first.product + ' · ' + first.group_sku);
      if (!first.group_sku) {
        status.textContent = 'Save a unique SKU before adding combinations.';
        return;
      }
      element(
        'p',
        content,
        link
          ? 'Name each attribute and enter the saved item’s value. Its price, stock and history stay with it.'
          : 'Enter the new values for each combination. Existing combinations stay unchanged.',
      );
      const axes = element('div', content),
        list = element('div', content);
      const schema = [],
        entries = [];
      function axis(pair) {
        const line = element('div', axes, null, 'lv-grid');
        const name = input(line, 'Attribute', pair?.axis || '');
        name.readOnly = !link;
        const original = link ? input(line, 'Saved value') : null;
        const record = { name, original };
        schema.push(record);
        function add(entry) {
          const field = input(entry.options, name.value || 'New value');
          entry.attrs.set(record, field);
        }
        record.add = add;
        name.oninput = () =>
          entries.forEach(
            (entry) =>
              (entry.attrs.get(record).parentNode.firstChild.nodeValue = name.value || 'New value'),
          );
        entries.forEach(add);
        if (link)
          button(line, 'Remove attribute', () => {
            schema.splice(schema.indexOf(record), 1);
            line.remove();
            entries.forEach((entry) => {
              entry.attrs.get(record).parentNode.remove();
              entry.attrs.delete(record);
            });
            reset();
          });
        reset();
      }
      if (link) {
        axis();
        button(axes, 'Add attribute', () => axis());
      } else {
        axes.hidden = true;
        first.attributes.forEach(axis);
      }
      function addRow() {
        const panel = element('section', list);
        const entry = {
          options: element('div', panel, null, 'lv-grid'),
          attrs: new Map(),
          fields: {},
        };
        entries.push(entry);
        schema.forEach((a) => a.add(entry));
        const line = element('div', panel, null, 'lv-grid');
        for (const [k, label] of Object.entries({
          sku: 'SKU',
          barcode: 'Barcode',
          selling_price: 'Selling price',
          company_price: 'Cost',
          mrp_price: 'MRP',
          stock: 'Opening stock',
        })) {
          entry.fields[k] = input(line, label);
        }
        button(panel, 'Remove combination', () => {
          entries.splice(entries.indexOf(entry), 1);
          panel.remove();
          reset();
        });
        reset();
      }
      addRow();
      button(content, 'Add another combination', addRow);
      collect = () => {
        if (!entries.length || !schema.length) throw Error('Add an attribute and a combination.');
        const added = entries.map((entry) => ({
          action: link ? 'create' : 'append',
          group_sku: first.group_sku,
          product: first.product,
          attributes: schema.map((a) => ({ axis: a.name.value, value: entry.attrs.get(a).value })),
          ...Object.fromEntries(Object.entries(entry.fields).map(([k, e]) => [k, e.value])),
        }));
        if (link)
          added.unshift({
            ...first,
            attributes: schema.map((a) => ({ axis: a.name.value, value: a.original.value })),
          });
        return added;
      };
      preview.disabled = false;
    }
    if (itemId) {
      request({ mode: 'export', item_id: itemId }, (data) => editor(data.rows));
      return;
    }
    element(
      'p',
      content,
      'Use one row per combination. For create, repeat the first SKU as group_sku. For append, use a saved group member’s SKU. To update, edit an export. Blank values keep existing data. Enter 0 to set zero.',
    );
    const tools = element('div', content, null, 'lv-tools');
    button(tools, 'Download example', () =>
      download('variant-example', [
        columns.concat(['attr:Colour', 'attr:Size', 'attr:Fabric']),
        ...example,
      ]),
    );
    button(tools, 'Export variants', () =>
      request({ mode: 'export' }, (data) => {
        if (!data.rows.length) {
          status.textContent = 'No linked variants in this branch.';
          return;
        }
        download('linked-variants', matrix(data.rows));
      }),
    );
    const file = input(content, 'Choose UTF-8 CSV · up to 5,000 rows');
    file.type = 'file';
    file.accept = '.csv,text/csv';
    const box = element('div', content);
    file.onchange = async () => {
      reset();
      collect = null;
      preview.disabled = true;
      $(box).find('.select2-hidden-accessible').select2('destroy');
      box.replaceChildren();
      const selected = file.files[0];
      if (!selected) return;
      try {
        if (selected.size > 10 * 1024 * 1024) throw Error('Choose a CSV smaller than 10 MB.');
        const bytes = await selected.arrayBuffer();
        if (selected !== file.files[0] || !dialog.open) return;
        const [headers, ...records] = P.parseImportCsv(
          new TextDecoder('utf-8', { fatal: true }).decode(bytes),
        );
        if (!records.length || records.length > 5000 || headers.length > 200)
          throw Error('Use 1–5,000 rows and at most 200 columns.');
        element('h4', box, 'Match columns');
        element(
          'p',
          box,
          'Choose Attribute for a custom column and give it a name. Check ignored columns before continuing.',
        );
        const mapping = headers.map((raw, i) => {
          const title = unquote(raw).trim(),
            lower = title.toLowerCase();
          const line = element('div', box, null, 'lv-grid');
          element('span', line, title + ' · ' + records[0][i]);
          const select = element('select', line);
          select.setAttribute('aria-label', 'Map ' + title);
          for (const k of ['', 'attribute', ...columns])
            select.add(new Option(k === 'attribute' ? 'Attribute' : k || 'Ignore', k));
          select.value = lower.startsWith('attr:')
            ? 'attribute'
            : columns.includes(lower)
              ? lower
              : aliases[lower] || '';
          const axis = input(line, 'Attribute name', title.replace(/^attr:/i, ''));
          const change = () => {
            axis.parentElement.hidden = select.value !== 'attribute';
            reset();
          };
          $(select)
            .select2({ width: '100%', dropdownParent: $(dialog), minimumResultsForSearch: 0 })
            .on('change', change);
          change();
          return { select, axis };
        });
        collect = () =>
          mapped(
            records,
            mapping.map((m) => ({ field: m.select.value, axis: m.axis.value })),
          );
        preview.disabled = false;
      } catch (e) {
        status.textContent = e.message;
      }
    };
  }
  P.linkedVariants = { open };
})(window.PosnicPro, window.jQuery);
