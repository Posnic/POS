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
    'category',
    'sale_mode',
    'unit',
    'item_sku',
    'item_barcode',
    'parent_name',
  ];
  const aliases = {
    itemid: 'sku',
    sku_id: 'sku',
    barcode_id: 'barcode',
    variant_parent_name: 'product',
    available_quantity: 'stock',
    price: 'selling_price',
    cost: 'company_price',
    item_name: 'product',
    sell_by_unit_or_fraction: 'sale_mode',
    sub_item_sku: 'sku',
    sub_item_barcode: 'barcode',
    subitem_sku: 'sku',
    subitem_barcode: 'barcode',
    selling_price_subitem: 'selling_price',
    cost_price_subitem: 'company_price',
    stock_count_subitem: 'stock',
  };
  const example = [
    [
      'create',
      '',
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
      '',
      'unit',
      'qty',
      'TS-PARENT',
      '',
      '',
      '青',
      'S',
      'Cotton',
    ],
    [
      'create',
      '',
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
      '',
      'unit',
      'qty',
      'TS-PARENT',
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
  function mapped(records, mapping, subitems) {
    const targets = mapping
      .filter((m) => m.field)
      .map((m) => (m.field === 'attribute' ? 'attr:' + m.axis.trim().toLowerCase() : m.field));
    if (new Set(targets).size !== targets.length || targets.includes('attr:'))
      throw Error(
        P.i18n.t(
          'lang_lv_choose_each_field_once_and_name_every_attr',
          'Choose each field once and name every attribute.',
        ),
      );
    if (targets.includes('item_sku') && !targets.includes('sku'))
      throw Error(
        'Map SubItem_SKU. Leave its cells blank only for parent updates or generated codes.',
      );
    return records.map((record) => {
      const row = { attributes: [] };
      if (subitems) row.subitems = true;
      if (targets.includes('company_price')) row.cost_column = true;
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
    dialog.setAttribute('aria-label', P.i18n.t('lang_lv_linked_variants', 'Linked variants'));
    const header = element('header', dialog);
    element(
      'h3',
      header,
      itemId
        ? P.i18n.t('lang_lv_add_combinations', 'Add combinations')
        : P.i18n.t('lang_lv_linked_variants', 'Linked variants'),
    );
    let pending = false,
      ready = null;
    const close = button(header, P.i18n.t('lang_close', 'Close'), () => dialog.close());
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
    const preview = button(
      actions,
      P.i18n.t('lang_lv_preview_changes', 'Preview changes'),
      () => review(),
      true,
    );
    const apply = button(
      actions,
      P.i18n.t('lang_lv_apply_changes', 'Apply changes'),
      () => commit(),
      true,
    );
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
        status.textContent = P.i18n.t(
          'lang_lv_branch_changed_reopen_linked_variants',
          'Branch changed. Reopen linked variants.',
        );
        return;
      }
      pending = true;
      close.disabled = form.disabled = apply.disabled = preview.disabled = true;
      status.textContent = P.i18n.t(
        'lang_lv_checking_the_active_branch',
        'Checking the active branch…',
      );
      function finish(r) {
        pending = false;
        close.disabled = form.disabled = apply.disabled = false;
        preview.disabled = !collect;
        status.textContent = '';
        if (!r || r.type !== 'success') {
          status.textContent =
            r?.message ||
            P.i18n.t(
              'lang_lv_could_not_confirm_the_result_preview_again',
              'Could not confirm the result. Preview again.',
            );
          showReview();
          return;
        }
        if (branch !== P.local.get('branch_id_set')) {
          status.textContent = P.i18n.t(
            'lang_lv_branch_changed_reopen_linked_variants',
            'Branch changed. Reopen linked variants.',
          );
          return;
        }
        done(r.data);
      }
      P.request(
        {
          url: 'items/linkedVariants',
          method: 'POST',
          data: JSON.stringify(body),
        },
        finish,
        (xhr) => finish(xhr?.responseJSON),
      );
    }
    let collect;
    let recordsByRow = [];
    const sourceRecord = (row) => recordsByRow[row - 2]?.sourceRecord ?? row;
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
      const next = button(box, P.i18n.t('lang_lv_show_100_more', 'Show 100 more'), more);
      more();
    }
    function errors(data) {
      if (!data.errors.length) return false;
      if (data.pending)
        button(
          result,
          P.i18n.t('lang_lv_finish_pending_history', 'Finish pending history'),
          () => {
            reset();
            request({ mode: 'repair' }, (info) => {
              status.textContent = P.i18n
                .t(
                  'lang_lv_history_completed_done_pending_left_previe',
                  'History completed {done} · Pending {left}. Preview again to continue.',
                )
                .replace('{done}', info.repaired)
                .replace('{left}', info.pending);
            });
          },
          true,
        );
      status.textContent =
        (data.applied
          ? P.i18n
              .t('lang_lv__count_confirmed', '{count} confirmed.')
              .replace('{count}', data.applied.length)
          : P.i18n.t('lang_lv_nothing_applied', 'Nothing applied.')) +
        ' ' +
        P.i18n
          .t('lang_lv_issues_to_review_count', 'Issues to review {count}')
          .replace('{count}', data.errors.length);
      pageTable(
        [P.i18n.t('lang_record', 'Record'), P.i18n.t('lang_lv_issue', 'Issue')],
        data.errors.map((e) => [
          sourceRecord(e.row),
          e.message.replace(
            /^(SKU|Barcode) repeats row (\d+)$/,
            (_, field, row) => field + ' repeats row ' + sourceRecord(Number(row)),
          ),
        ]),
      );
      showReview();
      return true;
    }
    let allocationSeed;
    function review() {
      reset();
      try {
        const rows = collect();
        request({ mode: 'preview', rows, allocationSeed }, (data) => {
          allocationSeed = data.allocationSeed;
          if (errors(data)) return;
          const count = data.rows.filter((r) => r.kind !== 'skip').length;
          status.textContent =
            (count === 1
              ? P.i18n.t('lang_lv_1_change_n_unchanged', '1 change · {n} unchanged.')
              : P.i18n.t('lang_lv__count_changes_n_unchanged', '{count} changes · {n} unchanged.')
            )
              .replace('{count}', count)
              .replace('{n}', rows.length - count) +
            ' ' +
            P.i18n.t(
              'lang_lv_new_items_track_stock_blank_opening_stock',
              'New items track stock. Blank opening stock starts at zero.',
            );
          pageTable(
            [
              P.i18n.t('lang_record', 'Record'),
              P.i18n.t('lang_action', 'Action'),
              P.i18n.t('lang_product', 'Product'),
              P.i18n.t('lang_lv_combination', 'Combination'),
              P.i18n.t('lang_sku', 'SKU'),
              P.i18n.t('lang_changes', 'Changes'),
            ],
            data.rows.map((r) => [
              sourceRecord(r.row),
              {
                insert: P.i18n.t('lang_lv_insert', 'Insert'),
                link: P.i18n.t('lang_lv_link', 'Link'),
                skip: P.i18n.t('lang_skip', 'Skip'),
                update: P.i18n.t('lang_refresh_title', 'Update'),
              }[r.kind],
              r.product,
              r.value,
              r.parentSku ? r.parentSku + ' → ' + r.sku : r.sku,
              r.changes
                .map(
                  (c) =>
                    ({
                      parent_name: 'Item_Name',
                      item_barcode: 'Item_Barcode',
                      barcode_id: P.i18n.t('lang_barcode_title', 'Barcode'),
                      selling_price: P.i18n.t('lang_selling_price_2', 'Selling price'),
                      company_price: P.i18n.t('lang_company_title', 'Cost'),
                      mrp_price: P.i18n.t('lang_mrp', 'MRP'),
                      available_quantity: P.i18n.t('lang_stock', 'Stock'),
                      category_name: P.i18n.t('lang_category', 'Category'),
                      unit: P.i18n.t('lang_unit', 'unit'),
                    })[c.field] +
                    ' ' +
                    (c.before === '' ? '' : c.before + ' → ') +
                    c.after,
                )
                .join(', '),
            ]),
          );
          ready = { rows, token: data.token };
          apply.hidden = !count;
          apply.textContent =
            count === 1
              ? P.i18n.t('lang_lv_apply_1_change', 'Apply 1 change')
              : P.i18n
                  .t('lang_lv_apply_count_changes', 'Apply {count} changes')
                  .replace('{count}', count);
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
          (data.applied.length === 1
            ? P.i18n.t('lang_lv_1_change_saved', '1 change saved.')
            : P.i18n
                .t('lang_lv__count_changes_saved', '{count} changes saved.')
                .replace('{count}', data.applied.length)) +
          ' ' +
          P.i18n.t(
            'lang_lv_reopen_the_item_to_see_the_latest_values',
            'Reopen the item to see the latest values.',
          );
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
        status.textContent = P.i18n.t(
          'lang_lv_save_a_unique_sku_before_adding_combinatio',
          'Save a unique SKU before adding combinations.',
        );
        return;
      }
      element(
        'p',
        content,
        link
          ? P.i18n.t(
              'lang_lv_name_each_attribute_and_enter_the_saved_it',
              'Name each attribute and enter the saved item’s value. Its price, stock and history stay with it.',
            )
          : P.i18n.t(
              'lang_lv_enter_the_new_values_for_each_combination',
              'Enter the new values for each combination. Existing combinations stay unchanged.',
            ),
      );
      const axes = element('div', content),
        list = element('div', content);
      const schema = [],
        entries = [];
      function axis(pair) {
        const line = element('div', axes, null, 'lv-grid');
        const name = input(line, P.i18n.t('lang_lv_attribute', 'Attribute'), pair?.axis || '');
        name.readOnly = !link;
        const original = link ? input(line, P.i18n.t('lang_lv_saved_value', 'Saved value')) : null;
        const record = { name, original };
        schema.push(record);
        function add(entry) {
          const field = input(
            entry.options,
            name.value || P.i18n.t('lang_lv_new_value', 'New value'),
          );
          entry.attrs.set(record, field);
        }
        record.add = add;
        name.oninput = () =>
          entries.forEach(
            (entry) =>
              (entry.attrs.get(record).parentNode.firstChild.nodeValue =
                name.value || P.i18n.t('lang_lv_new_value', 'New value')),
          );
        entries.forEach(add);
        if (link)
          button(line, P.i18n.t('lang_lv_remove_attribute', 'Remove attribute'), () => {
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
        button(axes, P.i18n.t('lang_lv_add_attribute', 'Add attribute'), () => axis());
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
          sku: P.i18n.t('lang_sku', 'SKU'),
          barcode: P.i18n.t('lang_barcode_title', 'Barcode'),
          selling_price: P.i18n.t('lang_selling_price_2', 'Selling price'),
          company_price: P.i18n.t('lang_company_title', 'Cost'),
          mrp_price: P.i18n.t('lang_mrp', 'MRP'),
          stock: P.i18n.t('lang_opening_stock', 'Opening stock'),
        })) {
          entry.fields[k] = input(line, label);
        }
        button(panel, P.i18n.t('lang_lv_remove_combination', 'Remove combination'), () => {
          entries.splice(entries.indexOf(entry), 1);
          panel.remove();
          reset();
        });
        reset();
      }
      addRow();
      button(
        content,
        P.i18n.t('lang_lv_add_another_combination', 'Add another combination'),
        addRow,
      );
      collect = () => {
        if (!entries.length || !schema.length)
          throw Error(
            P.i18n.t(
              'lang_lv_add_an_attribute_and_a_combination',
              'Add an attribute and a combination.',
            ),
          );
        const added = entries.map((entry) => ({
          action: link ? 'create' : 'append',
          group_sku: first.group_sku,
          item_sku: first.item_sku,
          product: first.product,
          attributes: schema.map((a) => ({
            axis: a.name.value,
            value: entry.attrs.get(a).value,
          })),
          ...Object.fromEntries(Object.entries(entry.fields).map(([k, e]) => [k, e.value])),
        }));
        if (link)
          added.unshift({
            ...first,
            attributes: schema.map((a) => ({
              axis: a.name.value,
              value: a.original.value,
            })),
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
      P.i18n.t(
        'lang_lv_subitems',
        'Set action to create or update. Item_SKU identifies the parent. Create generates missing SKUs. For update, leave SubItem_SKU blank for the parent only, or supply both SKUs for one option. Confirm kg or g for weighed items.',
      ),
    );
    const tools = element('div', content, null, 'lv-tools');
    button(tools, P.i18n.t('lang_lv_download_example', 'Download example'), () =>
      download('variant-example', [
        columns.concat(['attr:Colour', 'attr:Size', 'attr:Fabric']),
        ...example,
      ]),
    );
    button(tools, P.i18n.t('lang_lv_export_variants', 'Export variants'), () =>
      request({ mode: 'export' }, (data) => {
        if (!data.rows.length) {
          status.textContent = P.i18n.t(
            'lang_lv_no_linked_variants_in_this_branch',
            'No linked variants in this branch.',
          );
          return;
        }
        download('linked-variants', matrix(data.rows));
      }),
    );
    const file = input(
      content,
      P.i18n.t('lang_lv_choose_utf_8_csv_up_to_5_000_rows', 'Choose UTF-8 CSV · up to 5,000 rows'),
    );
    file.type = 'file';
    file.accept = '.csv,text/csv';
    const box = element('div', content);
    file.onchange = async () => {
      reset();
      allocationSeed = undefined;
      collect = null;
      preview.disabled = true;
      $(box).find('.select2-hidden-accessible').select2('destroy');
      box.replaceChildren();
      const selected = file.files[0];
      if (!selected) return;
      try {
        if (selected.size > 10 * 1024 * 1024)
          throw Error(
            P.i18n.t('lang_lv_choose_a_csv_smaller_than_10_mb', 'Choose a CSV smaller than 10 MB.'),
          );
        const bytes = await selected.arrayBuffer();
        if (selected !== file.files[0] || !dialog.open) return;
        const [headers, ...records] = P.parseImportCsv(
          new TextDecoder('utf-8', { fatal: true }).decode(bytes),
        );
        if (!records.length || records.length > 5000 || headers.length > 200)
          throw Error(
            P.i18n.t(
              'lang_lv_use_1_5_000_rows_and_at_most_200_columns',
              'Use 1 to 5,000 rows and at most 200 columns.',
            ),
          );
        element('h4', box, P.i18n.t('lang_lv_match_columns', 'Match columns'));
        element(
          'p',
          box,
          P.i18n.t(
            'lang_lv_choose_attribute_for_a_custom_column_and_g',
            'Choose Attribute for a custom column and give it a name. Check ignored columns before continuing.',
          ),
        );
        recordsByRow = records;
        const subitems = headers.some((h) => /^sub[ _]?item[ _]/i.test(unquote(h).trim()));
        const hasParent = headers.some((h) => /^item[ _]sku$/i.test(unquote(h).trim()));
        const mapping = headers.map((raw, i) => {
          const title = unquote(raw).trim(),
            lower = title
              .toLowerCase()
              .replace(/ +/g, '_')
              .replace(/^sub_item_/, 'subitem_');
          const line = element('div', box, null, 'lv-grid');
          element('span', line, title + ' · ' + records[0][i]);
          const select = element('select', line);
          select.setAttribute(
            'aria-label',
            P.i18n.t('lang_lv_map_column', 'Map {column}').replace('{column}', title),
          );
          for (const k of ['', 'attribute', ...columns])
            select.add(
              new Option(
                k === 'attribute'
                  ? P.i18n.t('lang_lv_attribute', 'Attribute')
                  : k || P.i18n.t('lang_lv_ignore', 'Ignore'),
                k,
              ),
            );
          select.value =
            lower.startsWith('attr:') || lower === 'subitem_name'
              ? 'attribute'
              : columns.includes(lower)
                ? lower
                : Object.hasOwn(aliases, lower)
                  ? aliases[lower]
                  : '';
          const axis = input(
            line,
            P.i18n.t('lang_lv_attribute_name', 'Attribute name'),
            lower === 'subitem_name' ? 'Option' : title.replace(/^attr:/i, ''),
          );
          const change = () => {
            axis.parentElement.hidden = select.value !== 'attribute';
            reset();
          };

          if (hasParent && ['item_sku', 'item_barcode'].includes(lower)) select.disabled = true;
          $(select)
            .select2({
              width: '100%',
              dropdownParent: $(dialog),
              minimumResultsForSearch: 0,
            })
            .on('change', change);
          change();
          return { select, axis };
        });
        collect = () =>
          mapped(
            records,
            mapping.map((m) => ({ field: m.select.value, axis: m.axis.value })),
            subitems,
          );
        preview.disabled = false;
      } catch (e) {
        status.textContent = e.message;
      }
    };
  }
  P.linkedVariants = { open };
})(window.PosnicPro, window.jQuery);
