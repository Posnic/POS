/* Header search combines permitted menu destinations with scoped business records. */
(function () {
  'use strict';

  function aclCan(module, perm) {
    var u = PosnicPro.userACL;
    return !!(u && u[module] && u[module][perm] === true);
  }

  /* name, hash, acl [module, perm], keywords for matching */
  var PAGES = [
    ['New Sale', 'sales/new', ['sales', 'write'], 'bill billing pos sell tender extra discount additional discount final bill total'],
    ['Sales History', 'sales', ['sales', 'read'], 'invoices orders list my sales sold by cashier payment filter'],
    ['Tax Summary', 'taxsummaryreport', ['report', 'read'], 'tax compliance accountant pack registers exceptions expenses sales purchases credits'],
    ['Sales Report', 'salereport', ['report', 'read'], 'graph analytics'],
    ['Items', 'items', ['item', 'read'], 'products stock inventory import export csv excel'],
    ['Add Item', 'items/new', ['item', 'write'], 'product create'],
    ['GST 2.0 Readiness', 'gstreadiness', ['report', 'read'], 'offline e-invoice b2b gst invoice JSON readiness'],
    ['Item Report', 'itemreport', ['report', 'read'], 'product analytics'],
    ['Low Stock', 'lowstockitems', ['item', 'read'], 'reorder empty'],
    ['Stock Logs', 'stocklogs', ['branch', 'write'], 'movements audit'],
    ['Categories', 'categories', ['category', 'read'], 'groups import export csv excel'],
    ['Customers', 'customers', ['customer', 'read'], 'clients import export csv excel'],
    ['Add Customer', 'customers/new', ['customer', 'write'], 'client birthday date of birth dob'],
    ['Customer Report', 'customerreport', ['customer', 'read'], 'analytics'],
    ['Suppliers', 'suppliers', ['supplier', 'read'], 'vendors import export csv excel'],
    ['Add Supplier', 'suppliers/new', ['supplier', 'write'], 'vendor create'],
    ['Supplier Report', 'supplierreport', ['report', 'read'], 'vendor analytics'],
    ['Receivings', 'receivings', ['receiving', 'read'], 'purchases grn'],
    ['Receive stock', 'receivings/new', ['receiving', 'write'], 'stock entry goods receipt add stock new purchase received'],
    ['Create purchase order', 'purchaseorders/new', ['receiving', 'write'], 'order stock supplier expected delivery'],
    ['Receiving Report', 'receivingreport', ['report', 'read'], 'purchase analytics'],
    ['Expenses', 'expenses', ['expense', 'read'], 'costs spend import export csv excel'],
    ['Add Expense', 'expenses/new', ['expense', 'write'], 'cost create'],
    ['Employees', 'users', ['user', 'read'], 'users staff team'],
    ['Add Employee', 'users/new', ['user', 'write'], 'user staff create'],
    ['Employee Reports', 'userreport', ['report', 'read'], 'staff user analytics'],
    ['Cash Register', 'registers', ['sales', 'read'], 'till drawer open close denomination'],
    [
      'Billing outlets',
      'billingoutlets',
      ['sales', 'read'],
      'bar restaurant room service windows daily summary handover',
    ],
    ['Register Report', 'registerreport', ['report', 'read'], 'till sessions'],
    ['Branches', 'branches', ['branch', 'read'], 'outlets stores'],
    ['Roles', 'roles', ['user', 'write'], 'permissions access'],
    ['Settings', 'settings', ['branch', 'write'], 'configuration preferences modules'],
    ['Dashboard', 'dashboard', ['dashboard', 'read'], 'home overview charts'],
  ];

  var ACTIONS = [
    {
      name: 'Catalog Display', nameKey: 'lang_customersearch_title', group: 'Inventory',
      keywords: 'catalogue customer product search price lookup browse products',
      visible: () => aclCan('plan', 'read'),
      run: () => window.open('customersearch.html', '_blank', 'noopener'),
    },
    {
      name: 'Keyboard sales',
      group: 'Sales',
      keywords: 'keyboard till quick new sale touch modern cash barcode',
      visible: function () {
        return document.documentElement.dataset.receiptDemo === 'true' && aclCan('sales', 'write');
      },
      run: function () {
        window.open('keyboard-sale.html', '_blank', 'noopener');
      },
    },
    {
      name: 'Return items', nameKey: 'lang_modern_return_items', group: 'Sales',
      keywords: 'keyboard till return items cash refund receipt number touch modern',
      visible: function () {
        return document.documentElement.dataset.receiptDemo === 'true' &&
          aclCan('sales', 'read') && aclCan('sales', 'write') && PosnicPro.posCan?.('refund') &&
          !(Number(PosnicPro.userACL?.pos?.refund_max_amount) > 0);
      },
      run: function () {
        window.open('keyboard-sale.html#return', '_blank', 'noopener');
      },
    },
    {
      name: 'Customer Display', nameKey: 'lang_customerview_title', group: 'Sales',
      keywords: 'second screen facing till cart basket customer display',
      visible: function () {
        return document.documentElement.dataset.receiptDemo === 'true' && aclCan('sales', 'write') &&
          !!window.BroadcastChannel && !!window.crypto?.randomUUID;
      },
      run: function () {
        window.open('keyboard-sale.html#customer-display', '_blank', 'noopener');
      },
    },
    {
      name: 'Keyboard shortcuts', group: 'Settings', keywords: 'key bindings hotkeys keyboard shortcuts cashier keytips F1 show hints',
      visible: () => typeof PosnicPro.showKeys === 'function',
      run: () => PosnicPro.showKeys(true),
    },
    {
      name: 'Linked variants', nameKey: 'lang_lv_linked_variants', group: 'Inventory',
      keywords: 'import export CSV product family combinations attributes add update variants',
      visible: function () { return aclCan('item', 'read') && aclCan('item', 'write') && !!PosnicPro.linkedVariants; },
      run: function () {
        hasher.setHash('items');
        PosnicPro.linkedVariants.open();
      },
    },
    {
      name: 'Print shelf / product labels', nameKey: 'lang_print_shelf_labels', group: 'Inventory',
      keywords: 'label design company name move layout MRP discount price barcode QR sticker percentage offer promotion custom message',
      visible: function () { return aclCan('item', 'read'); },
      run: function () {
        hasher.setHash('items');
        let attempts = 0;
        const timer = setInterval(function () {
          if (location.hash !== '#/items' || ++attempts > 35) { clearInterval(timer); return; }
          if (document.getElementById('view_print_lable') && window.PosnicShelfLabels) {
            clearInterval(timer); window.PosnicShelfLabels.open();
          }
        }, 200);
      },
    },
    {
      name: 'Birthday WhatsApp greetings', keywords: 'birthday date of birth dob automatic greetings messaging',
      visible: function () { return PosnicPro.messaging && PosnicPro.messaging.can('manage_settings') && PosnicPro.messaging.can('manage_automation') && ![false, 'false'].includes(PosnicPro.local.get('module_messaging_enable')); },
      run: function () {
        hasher.setHash('settings/messagingmodule');
        var tries = 0, timer = setInterval(function () {
          if (++tries > 35 || location.hash !== '#/settings/messagingmodule') { clearInterval(timer); return; }
          if (document.getElementById('message_customer_options')) {
            PosnicPro.messageCentre.show('automatic');
            var field = document.getElementById('birthday_enabled');
            if (field) { clearInterval(timer); field.scrollIntoView({block:'center'}); field.focus(); }
          }
        }, 100);
      },
    },

    {
      name: 'Add customer to current sale', keywords: 'new customer client birthday F3',
      visible: function () { return location.hash === '#/sales/new' && aclCan('sales', 'write') && aclCan('customer', 'write'); },
      run: function () { hasher.setHash('sales/customers/new'); },
    },
    {
      name: 'Create product during sale', keywords: 'new item product',
      visible: function () { return location.hash === '#/sales/new' && aclCan('sales', 'write') && aclCan('item', 'write'); },
      run: function () { hasher.setHash('items/new/sale'); },
    },
    {
      name: 'Open cash drawer', nameKey: 'lang_open_cash_drawer', keywords: 'till cash drawer manual open',
      visible: function () { return aclCan('sales', 'write') && PosnicPro.sales && PosnicPro.sales.canOpenDrawer(); },
      run: function () { PosnicPro.sales.openDrawer(); },
    },
    {
      name: 'Help & feedback',
      nameKey: 'lang_help_feedback',
      keywords: 'help feedback complaint suggestion customization customisation custom work request support contact email problem',
      visible: function () {
        return !!document.getElementById('posnic_feedback_dialog');
      },
      run: function () {
        $('#posnic_feedback_dialog').modal('show');
      },
    },
    {
      name: 'Clock In / Out',
      keywords: 'shift attendance tips',
      visible: function () {
        return !!(PosnicPro.shiftWidget && PosnicPro.shiftWidget.openWidget);
      },
      run: function () {
        PosnicPro.shiftWidget.openWidget();
      },
    },
    {
      name: 'Labour / Payout Report',
      keywords: 'payroll wages hours staff',
      visible: function () {
        return aclCan('user', 'read') && !!(PosnicPro.shiftWidget && PosnicPro.shiftWidget.openReport);
      },
      run: function () {
        PosnicPro.shiftWidget.openReport();
      },
    },
    {
      name: 'About Posnic',
      keywords: 'version build cache info support help about this till',
      visible: function () {
        return !!PosnicPro.versionBadge;
      },
      run: function () {
        PosnicPro.versionBadge.show();
      },
    },
    {
      /* The cache doctor (SW roadmap W3): one click instead of the
               "clear site data" support walk-through. Unregisters the
               worker, empties every cache, reloads - the page comes back on
               plain network and re-registers a fresh worker. */
      name: 'Refresh App Cache',
      keywords: 'clear cache stale doctor reload service worker fix',
      visible: function () {
        return true;
      },
      run: function () {
        var done = function () {
          window.location.reload();
        };
        try {
          var work = [];
          if (navigator.serviceWorker && navigator.serviceWorker.getRegistrations) {
            work.push(
              navigator.serviceWorker.getRegistrations().then(function (regs) {
                return Promise.all(
                  regs.map(function (r) {
                    return r.unregister();
                  }),
                );
              }),
            );
          }
          if (window.caches && caches.keys) {
            work.push(
              caches.keys().then(function (keys) {
                return Promise.all(
                  keys.map(function (k) {
                    return caches.delete(k);
                  }),
                );
              }),
            );
          }
          Promise.all(work).then(done, done);
        } catch (e) {
          done();
        }
      },
    },
  ];

  /* Operator vocabulary is shared by every route. Only complete words are folded:
   * a bill number, SKU or phone is always looked up using the original input. */
  const families = [
    ['new', 'add', 'create', 'make'],
    ['sale', 'sales', 'sell', 'selling'],
    ['purchase', 'purchases', 'receiving', 'receivings'],
    ['setting', 'settings', 'setup', 'configure', 'configuration', 'preferences', 'preference'],
    ['customer', 'customers', 'client', 'clients'],
    ['supplier', 'suppliers', 'vendor', 'vendors'],
    ['item', 'items', 'product', 'products'],
    ['report', 'reports', 'analytics'],
    ['invoice', 'invoices'],
    ['quote', 'quotes', 'quotation', 'quotations'],
    ['category', 'categories'],
    ['branch', 'branches', 'outlet', 'outlets'],
    ['price', 'prices', 'pricing'],
    ['stock', 'inventory'],
    ['extension', 'extensions', 'addon', 'addons'],
    ['employee', 'employees', 'staff'],
    ['user', 'users'],
    ['order', 'orders'],
    ['print', 'printing', 'printer', 'printers'],
    ['payment', 'payments'],
    ['tax', 'taxes'],
    ['receipt', 'receipts'],
    ['bill', 'bills', 'billing'],
    ['view', 'show', 'open', 'find', 'list', 'browse', 'display'],
    ['edit', 'update', 'change'],
    ['feature', 'features', 'module', 'modules'],
  ];
  const vocabulary = new Map(families.flatMap((words) => words.map((word) => [word, words[0]])));
  function words(text) {
    return (
      String(text || '')
        .normalize('NFKC')
        .toLowerCase()
        .match(/[\p{L}\p{M}\p{N}]+/gu) || []
    )
      .filter((word) => !['a', 'an', 'the', 'for', 'of', 'to'].includes(word))
      .map((word) => {
        if (vocabulary.has(word)) return vocabulary.get(word);
        if (/^[a-z]{2,}ies$/.test(word)) return word.slice(0, -3) + 'y';
        if (/^[a-z]{2,}(?:ch|sh|ss|x)es$/.test(word)) return word.slice(0, -2);
        if (/^[a-z]{3,}s$/.test(word) && !/(ss|us|is)$/.test(word)) return word.slice(0, -1);
        return word;
      });
  }
  // Primary list destinations own the short operator wording even when a report
  // has the same menu label. Resolve permissions from the current catalog.
  const primaryLists = {
    sales: ['sale', 'sales history'],
    purchaseorders: ['purchase', 'purchase order'],
    items: ['item'], customers: ['customer'], suppliers: ['supplier'],
    quotes: ['quote'], invoices: ['invoice'], categories: ['category'],
    branches: ['branch'], users: ['user'], roles: ['role'], units: ['unit'],
    variants: ['variant'], expenses: ['expense'], stocklogs: ['stock log'],
  };
  const phraseKey = (text) => words(text).filter((word) => word !== 'view' && word !== 'new').join(' ');
  function actionIndex(entries) {
    const index = new Map();
    function register(action, phrase, entry) {
      const subject = phraseKey(phrase);
      if (!subject) return;
      const key = action + ' ' + subject;
      if (!index.has(key)) index.set(key, new Set());
      if (entry) index.get(key).add(entry);
    }
    for (const entry of entries) {
      const action = entry.create ? 'new' : 'view';
      const labels = [entry.name, ...(entry.phrases || [])];
      if (entry.hash && !entry.control && !entry.extension) labels.push(entry.hash.replace(/[/_-]/g, ' '));
      for (const label of labels) register(action, label, entry);
    }
    for (const [hash, labels] of Object.entries(primaryLists)) {
      const destination = entries.find((entry) => entry.hash === hash && !entry.control);
      for (const label of labels) {
        const key = 'view ' + phraseKey(label);
        index.delete(key);
        register('view', label, destination);
      }
    }
    return index;
  }
  function explicitAction(query) {
    const terms = words(query);
    const action = terms.find((term) => term === 'view' || term === 'new');
    return action && terms.length > 1 ? actionsByPhrase.get(action + ' ' + phraseKey(query)) : undefined;
  }
  function score(query, command) {
    const terms = words(query);
    if (!terms.length) return 0;
    const title = words(command.name);
    if (terms.includes('new') && !command.create) return 0;
    const aliases = words([command.keywords, ...(command.phrases || [])].join(' '));
    if (terms.includes('view') && command.create) return 0;
    const all = title.concat(aliases, command.create ? ['new'] : ['view']);
    if (!terms.every((term) => all.some((word) => word === term || word.startsWith(term)))) return 0;
    if (title.join(' ') === terms.join(' ')) return 4;
    return terms.every((term) => title.includes(term)) ? 3 : 2;
  }
  const groupKeys = {
    Sales: 'lang_rgrp_sales',
    Inventory: 'lang_inventory_title',
    Purchases: 'lang_po_title',
    Customers: 'lang_customer_title',
    Employees: 'lang_user_title',
    Reports: 'lang_report_title',
    Extensions: 'lang_extensions',
    Settings: 'lang_settings_title',
    All: 'lang_all_title',
  };
  const kindLabels = {
    sales: 'Sale',
    customers: 'Customer',
    users: 'Employee',
    items: 'Item',
    invoices: 'Invoice',
    quotes: 'Quote',
    suppliers: 'Supplier',
    purchaseorders: 'Purchase order',
    receivings: 'Receiving',
  };
  const groupNames = [
    'All',
    'Sales',
    'Inventory',
    'Purchases',
    'Customers',
    'Employees',
    'Reports',
    'Settings',
    'Extensions',
  ];
  const groups = {
    sales: 'Sales',
    quotes: 'Sales',
    invoices: 'Sales',
    item: 'Inventory',
    category: 'Inventory',
    variant: 'Inventory',
    customer: 'Customers',
    user: 'Employees',
    supplier: 'Purchases',
    receiving: 'Purchases',
    extensions: 'Extensions',
  };
  function groupFor(hash, module) {
    if (hash.startsWith('settings') || /settings$/i.test(hash)) return 'Settings';
    if (/report|analytics/i.test(hash) || module === 'report') return 'Reports';
    return groups[module] || 'Settings';
  }
  function allowedLink(link) {
    const permission = link.dataset.access;
    if (permission && !permission.split('||').some((p) => aclCan(link.dataset.module, p))) return false;
    for (let node = link; node && !node.matches('.tab-pane,.dropdown-menu'); node = node.parentElement) {
      if (node.hidden || getComputedStyle(node).display === 'none') return false;
    }
    return true;
  }
  function taxReportsEnabled() {
    if (!PosnicPro.local) return false;
    try {
      const settings = JSON.parse(PosnicPro.local.get('general_settings') || '{}');
      const flag = settings.module_tax_enable ?? PosnicPro.local.get('module_tax_enable');
      return flag == null || [true, 'true', 1, '1'].includes(flag);
    } catch (_) {
      return false;
    }
  }
  function commands(pagesOnly = false) {
    const list = new Map();
    const taxEnabled = taxReportsEnabled();
    for (const [name, hash, acl, keywords] of PAGES) {
      if (!aclCan(...acl)) continue;
      if ((hash === 'taxsummaryreport' || hash === 'gstreadiness') && !taxEnabled) continue;
      if (hash === 'gstreadiness' && (!aclCan('sales','read') ||
        !['india','in','ind'].includes(String(PosnicPro.local.get('country_setting') || '').trim().toLowerCase()))) continue;
      if (hash === 'billingoutlets' && !document.querySelector('#manage_li_billingoutlets a')) continue;
      const india = hash === 'taxsummaryreport' && ['india','in','ind'].includes(String(PosnicPro.local.get('country_setting') || '').trim().toLowerCase());
      list.set(hash, { name, hash, keywords: india ? keywords + ' GSTR-1 GSTR1 GSTR-2B GSTR2B GSTR-3B GSTR3B annual reconciliation' : keywords, group: groupFor(hash, acl[0]), create: hash.endsWith('/new') });
    }
    const blocked = new Set(),
      permitted = new Set();
    const links = document.querySelectorAll('.vertical-menu a[href^="#/"], .add_dropdown a[href^="#/"]');
    for (const link of links) {
      const hash = link.getAttribute('href').slice(2);
      if (!allowedLink(link)) {
        blocked.add(hash);
        continue;
      }
      permitted.add(hash);
      const old = list.get(hash);
      const label = (link.querySelector('lang') || link).textContent.trim();
      const create = hash.endsWith('/new');
      const name =
        create && old ? old.name : create && link.closest('.add_dropdown') ? 'Add ' + label : label;
      if (!name) continue;
      const group = hash.startsWith('extensions/') ? 'Extensions' : groupFor(hash, link.dataset.module);
      if (
        !hash.includes('/') &&
        aclCan(link.dataset.module, 'write') &&
        typeof PosnicPro[hash]?.showAdd === 'function' &&
        !list.has(hash + '/new')
      ) {
        list.set(hash + '/new', {
          name: 'New ' + label,
          hash: hash + '/new',
          create: true,
          group,
          keywords: 'create ' + hash,
        });
      }
      list.set(hash, {
        hash,
        name,
        phrases: [old?.name, label, link.title, link.getAttribute('aria-label'), ...(link.dataset.searchAliases || '').split('|')].filter(Boolean),
        create,
        group,
        keywords: [
          old?.keywords,
          old?.name,
          label,
          hash.replace(/[/-]/g, ' '),
          create ? 'new' : '',
          group === 'Settings' ? 'settings edit manage' : '',
        ].join(' '),
      });
    }
    for (const hash of blocked) if (!permitted.has(hash)) list.delete(hash);
    // A standalone document editor is distinct from saving the current cart.
    for (const [module, name] of [['quotes', 'New quotation'], ['invoices', 'New invoice']]) {
      if (list.has(module) && aclCan('sales', 'write') && !blocked.has(module + '/new')) {
        list.set(module + '/new', { name, hash: module + '/new', keywords: 'create ' + module, group: 'Sales', create: true });
      }
    }
    // Treat the former shortcut and the Settings tab as one destination.
    // Keep the sales permission on the shortcut, even when menu links change.
    const registerPage = list.get('settings/cashregister');
    if (PosnicPro.registers?.canShowPane?.() === false) {
      list.delete('registers');
      list.delete('settings/cashregister');
    } else if (registerPage && list.has('registers')) {
      registerPage.keywords += ' ' + list.get('registers').keywords;
      list.delete('registers');
    }
    if (list.has('settings/salesteam') && aclCan('user','write') && aclCan('branch','write') &&
        PosnicPro.shiftWidget?._setting('sales_team_enable',false)) {
      list.set('settings/salesteamreport',{hash:'settings/salesteamreport',name:'Sales Team monthly report',group:'Reports',keywords:'net sales incentives commissions salesperson CSV'});
      for (const [control,name,keywords] of [
        ['team-people','Sales Team · People and badges','add salesperson seller scan QR badge'],
        ['team-plans','Incentive plans','commission percentage slabs bonus goals'],
        ['team-rules','Salesperson at checkout','required default cashier'],
      ]) list.set('settings/salesteam@'+control,{hash:'settings/salesteam',control,name,keywords,group:'Settings'});
    } else list.delete('settings/salesteam');
    if (PosnicPro.desktopSettings?.canManageMaintenance?.() && aclCan('branch', 'write') && list.has('settings/systemstatus')) {
      list.set('settings/systemstatus@desktop-maintenance-access', {
        hash: 'settings/systemstatus', control: 'desktop-maintenance-access',
        name: 'Manage maintenance access', group: 'Settings',
        phrases: ['technician access', 'temporary installation approval', 'revoke maintenance access'],
        keywords: 'support account permissions backups updates technician'
      });
    }
    if (aclCan('branch', 'write')) {
      const activeBranch = PosnicPro.local.get('branch_id_set');
      if (PosnicPro.authority.installationOwner(PosnicPro.local.get('usertype')) && /^[a-f0-9]{24}$/i.test(activeBranch)) {
        list.set('branch-admin-grant', { hash: 'branches/' + activeBranch + '/edit', control: 'branch-admin-email',
          name: 'Branch Admin access', group: 'Settings', keywords: 'delegate administrator issue revoke branch credential' });
      }
      if (/^[a-f0-9]{24}$/i.test(activeBranch)) {
        list.set('branch-number-format', { hash: 'branches/' + activeBranch + '/edit', control: 'number_format',
          name: 'Number format', group: 'Settings', keywords: 'regional branch number grouping thousands separator receipt dashboard' });
      }
      list.set('settings/print', { hash: 'settings/printers', name: 'Printing settings', group: 'Settings', keywords: 'printer paper receipt ESC/POS HTML PDF copies orientation landscape portrait custom size calibration default printer margins' });
      for (const [id,name] of Object.entries({
        'receipt-detect':'Detect printer paper automatically','receipt-model':'Find paper by printer model',
        'receipt-paper':'Custom receipt paper size and margins','receipt-orientation':'Receipt orientation portrait landscape',
        'receipt-driver':'Windows printer driver details','receipt-output-colour':'Receipt colour or black and white',
        'receipt-output-scale':'Receipt print scale','receipt-output-dialog':'Print dialogue or silent printing',
        'receipt-output-background':'Print background colours and images'
      })) {
        if (document.getElementById(id)) list.set('settings/print@'+id,{hash:'settings/printers',control:id,name,group:'Settings',keywords:'printer receipt color settings'});
      }
      for (const button of document.querySelectorAll('#document-print-settings [data-print-tab]')) {
        if (button.hidden || !button.id) continue;
        list.set('settings/print@' + button.id, { hash: 'settings/printers', control: button.id,
          name: button.textContent.trim() + ' print settings', group: 'Settings', keywords: 'printer paper copies PDF HTML ESC/POS orientation custom size roll narrow 512 dots calibration margins' });
      }
    }
    if (pagesOnly) return [...list.values()];
    for (const action of ACTIONS)
      if (action.visible()) list.set(action.name, { ...action,
        name: action.nameKey ? PosnicPro.i18n.t(action.nameKey, action.name) : action.name,
        group: action.group || 'Settings' });
    for (const label of document.querySelectorAll('#v-pills-tabContent label[for]')) {
      const pane = label.closest('[role=tabpanel][id^="v-pills-"]');
      const control = document.getElementById(label.htmlFor);
      if (!pane || !control || control.type === 'hidden' || control.type === 'password') continue;
      const hash = 'settings/' + pane.id.slice('v-pills-'.length);
      const page = list.get(hash);
      const name = (label.querySelector('lang') || label).textContent.trim();
      if (!page || !name) continue;
      list.set(hash + '@' + control.id, {
        hash,
        control: control.id,
        phrases: [label.title, control.getAttribute('aria-label'), control.placeholder,
          ...(control.dataset.searchAliases || '').split('|')].filter(Boolean),
        name,
        group: 'Settings',
        keywords: [page.name, 'settings', control.id.replace(/_/g, ' ')].join(' '),
      });
    }
    return [...list.values()];
  }
  const requestedSearches = [];
  function rememberTerm(term) {
    const text = term.trim();
    if (!text) return;
    const old = requestedSearches.findIndex((value) => value.toLowerCase() === text.toLowerCase());
    if (old >= 0) requestedSearches.splice(old, 1);
    requestedSearches.unshift(text);
    requestedSearches.splice(5);
  }
  function resetSession() {
    requestedSearches.length = 0;
    historyData = { events: [], records: [] };
    if (opened) close();
  }
  const node = (id) => document.getElementById(id);
  const scope = () =>
    [PosnicPro.local.get('username'), PosnicPro.local.get('branch_id_set'), location.origin].join('|');
  let sequence = 0,
    opened = false,
    tab = 'All',
    selected = 0,
    timer,
    results = [],
    catalog = [],
    actionsByPhrase = new Map(),
    previousFocus,
    searchScope,
    historyData = { events: [], records: [] };
  function historyKey(c) {
    return c.control ? c.hash + '@' + c.control : c.hash;
  }
  function renderList(entries) {
    results = entries;
    selected = 0;
    const list = node('cmdk-list');
    list.replaceChildren();
    let section = '';
    entries.forEach((entry, i) => {
      if (entry.section && entry.section !== section) {
        section = entry.section;
        const heading = document.createElement('div');
        heading.className = 'cmdk-section';
        heading.textContent = section;
        list.append(heading);
      }
      const row = document.createElement('div');
      row.className = 'cmdk-item';
      row.id = 'cmdk-option-' + i;
      row.setAttribute('role', 'option');
      const label = document.createElement('span');
      label.textContent = entry.name;
      row.append(label);
      const kind = document.createElement('span');
      kind.className = 'cmdk-kind';
      kind.textContent =
        entry.back ? '' : kindLabels[entry.kind] ||
        entry.kind ||
        (entry.create
          ? PosnicPro.i18n.t('lang_action', 'Action')
          : PosnicPro.i18n.t(groupKeys[entry.group], entry.group));
      row.append(kind);
      row.addEventListener('click', () => pick(entry));
      list.append(row);
    });
    if (!entries.length) {
      const empty = document.createElement('div');
      empty.className = 'cmdk-empty';
      empty.textContent = 'No matches';
      list.append(empty);
    }
    highlight();
  }
  function highlight() {
    node('cmdk-list')
      .querySelectorAll('[role=option]')
      .forEach((row, i) => {
        row.classList.toggle('cmdk-active', i === selected);
        row.setAttribute('aria-selected', String(i === selected));
      });
    if (results.length) node('cmdk-input').setAttribute('aria-activedescendant', 'cmdk-option-' + selected);
    else node('cmdk-input').removeAttribute('aria-activedescendant');
  }
  function recent() {
    const candidates = new Map(
      [...catalog, ...historyData.records]
        .filter((c) => tab === 'All' || c.group === tab)
        .map((c) => [historyKey(c), c]),
    );
    const uses = new Map();
    for (const e of [...historyData.events].reverse()) {
      if (candidates.has(e.hash)) uses.set(e.hash, (uses.get(e.hash) || 0) + 1);
    }
    const keys = [...uses.keys()].slice(0, 5);
    const frequent = [...uses.keys()]
      .filter((k) => !keys.includes(k) && uses.get(k) >= 2)
      .sort((a, b) => uses.get(b) - uses.get(a))
      .slice(0, 3);
    const entries = keys
      .map((k) => ({ ...candidates.get(k), section: 'Recent searches' }))
      .concat(frequent.map((k) => ({ ...candidates.get(k), section: 'Frequently opened' })));
    const repeated =
      tab === 'All'
        ? requestedSearches.map((term) => ({
            name: /^[+\d() .-]{7,}$/.test(term) ? 'Lookup ending ' + term.replace(/\D/g, '').slice(-4) : term,
            query: term,
            kind: 'Search',
            section: 'Recent searches',
          }))
        : [];
    const recentEntries = [...repeated, ...entries.filter((e) => e.section === 'Recent searches')].slice(
      0,
      5,
    );
    const shown = [...recentEntries, ...entries.filter((e) => e.section === 'Frequently opened')];
    return shown.length ? shown : [...candidates.values()].filter((c) => c.create).slice(0, 5);
  }
  function recordPage(q, page) {
    clearTimeout(timer);
    const version = ++sequence;
    PosnicPro.post(
      { url: 'search', data: JSON.stringify({ q, page, group: tab === 'All' ? '' : tab }) },
      (r) => {
        if (!opened || version !== sequence || searchScope !== scope()) return;
        renderList((r.data.results || []).concat(pageLinks(r.data.more)));
        node('cmdk-status').textContent = r.data.partial ? 'Some records are unavailable' : '';
      },
      () => {
        if (version === sequence) node('cmdk-status').textContent = 'Record search unavailable';
      },
    );
  }
  function pageLinks(pages) {
    return (pages || []).map((page) => ({
      name: 'More ' + page.type + (page.mode === 'name' ? ' by name' : ''),
      kind: 'More',
      page,
    }));
  }
  function render() {
    if (itemMenu) return;
    clearTimeout(timer);
    const version = ++sequence;
    const q = node('cmdk-input').value.trim();
    node('cmdk-status').textContent = '';
    const exact = explicitAction(q);
    if (exact) {
      renderList([...exact].filter((entry) => tab === 'All' || entry.group === tab));
      return;
    }
    const local = catalog
      .filter((c) => tab === 'All' || c.group === tab)
      .map((c) => ({ ...c, rank: score(q, c) }))
      .filter((c) => c.rank)
      .sort((a, b) => b.rank - a.rank)
      .slice(0, 12);
    renderList(q ? local : recent());
    if ((q.length < 2 && !/^\d$/.test(q)) || ['Reports', 'Settings'].includes(tab)) return;
    timer = setTimeout(() => {
      function current() {
        return opened && version === sequence && searchScope === scope();
      }
      PosnicPro.post(
        { url: 'search', data: JSON.stringify({ q, group: tab === 'All' ? '' : tab }) },
        (r) => {
          if (!current()) return;
          const data = r.data || {};
          const records = data.results || [];
          const terms = words(q);
          const navigation = terms.some((term) => ['new', 'setting', 'report', 'list'].includes(term));
          const ranked = navigation ? local.concat(records) : records.concat(local);
          const seen = new Set();
          const items = ranked.filter((item) => {
            const key = historyKey(item) || item.name;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          });
          renderList(items.concat(pageLinks(data.more)));
          if (data.partial) node('cmdk-status').textContent = 'Some records are unavailable';
        },
        () => {
          if (current()) node('cmdk-status').textContent = 'Record search unavailable';
        },
      );
    }, 200);
  }
  function focusControl(entry) {
    let attempts = 0;
    const handle = setInterval(() => {
      if (++attempts > 35 || location.hash.replace(/^#\/?/, '') !== entry.hash) {
        clearInterval(handle);
        return;
      }
      const field = node(entry.control);
      if (field?.dataset.team && field.closest('.tab-pane.active')) field.click();
      if (field && field.hasAttribute('data-print-tab')) field.click();
      const printPanel = field && field.closest('[data-print-panel]');
      if (printPanel) {
        const trigger = Array.from(document.querySelectorAll('#document-print-settings [data-print-tab]')).find(button => button.dataset.printTab === printPanel.dataset.printPanel);
        if (trigger) trigger.click();
      }
      if (printPanel) {
        for(let parent=field.closest('details');parent;parent=parent.parentElement.closest('details')) parent.open=true;
      }
      const branchPanel = field && field.closest('#branchedit_new .record-form-panel');
      if (branchPanel && field.closest('#branchedit_new').getClientRects().length) {
        if (branchPanel.hidden) node(branchPanel.getAttribute('aria-labelledby')).click();
      } else if (!field || (!field.closest('#branch-admin-card') && !field.closest('.tab-pane.active'))) return;
      const pane = field.closest('.tab-pane');
      if (pane && !pane.classList.contains('active')) {
        const trigger = document.querySelector('a[href="#' + CSS.escape(pane.id) + '"]');
        if (trigger) $(trigger).tab('show');
      }
      if (!field.getClientRects().length) return;
      clearInterval(handle);
      field.scrollIntoView({ block: 'center' });
      field.focus({ preventScroll: true });
    }, 80);
  }
  let itemMenu = false;
  let pendingItem = null;
  function takeItem(route) {
    const item = pendingItem;
    pendingItem = null;
    return item && item.route === route && scope() === item.scope ? item : null;
  }
  window.addEventListener('hashchange', () => {
    if (pendingItem && location.hash !== '#/' + pendingItem.route) pendingItem = null;
  });
  function openItemActions(entry) {
    ++sequence;
    itemMenu = true;
    const id = entry.hash.split('/')[1];
    const destinations = new Set(commands().map(command => command.hash));
    const actions = [];
    function action(name, route, run) {
      if (!destinations.has(route)) return;
      actions.push({ name, section: entry.name, create: true, run });
    }
    function go(route, ready) {
      pendingItem = { id, name: entry.name, scope: scope(), route };
      if (location.hash === '#/' + route) ready(takeItem(route));
      else hasher.setHash(route);
    }
    action('Make sale', 'sales/new', () => go('sales/new', item => PosnicPro.sales.itemsMenu.addToLineItemsList(item.id)));
    action('View item details', 'items', () => hasher.setHash(entry.hash));
    action('Stock details', 'items', () => {
      const context = scope();
      PosnicPro.get('items/' + id, response => {
        if (scope() !== context) return;
        const item = response.data;
        if (!item) return;
        const tracked = item.track_inventory === true || item.track_inventory === 'true';
        const lines = [tracked ? 'In stock: ' + (item.available_quantity ?? 0) + ' ' + (item.unit || '') : 'Stock is not tracked'];
        if (tracked && item.low_stock != null) lines.push('Low-stock alert: ' + item.low_stock);
        if (item.stock_locations?.length) lines.push('Locations: ' + item.stock_locations.join(', '));
        swal({ titleText: item.name, text: lines.join(' · '), confirmButtonText: 'Done' });
      }, () => PosnicPro.alert('warning', PosnicPro.i18n.t('lang_item_unavailable', 'Item unavailable')));
    });
    action('Stock logs', 'stocklogs', () => go('stocklogs', item => PosnicPro.stocklogs.filterItem(item)));
    action('Receive stock', 'receivings/new', () => go('receivings/new', item => PosnicPro.receivings.addPickedItem(item.id)));
    action('Show item report', 'itemreport', () => go('itemreport', item => PosnicPro.itemreport.selectItem(item)));
    actions.push({ name: 'Back to search results', back: true });
    renderList(actions);
    node('cmdk-status').textContent = '';
  }
  function pick(entry) {
    if (searchScope !== scope()) {
      close();
      return;
    }
    if (entry.back) {
      itemMenu = false;
      render();
      node('cmdk-input').focus();
      return;
    }
    if (entry.page) {
      recordPage(node('cmdk-input').value.trim(), entry.page);
      return;
    }
    if (entry.query) {
      node('cmdk-input').value = entry.query;
      render();
      node('cmdk-input').focus();
      return;
    }
    if (entry.hash) {
      if (!entry.kind && !entry.extension && !commands().some((c) => historyKey(c) === historyKey(entry)))
        return;
      if (entry.kind && /^[a-z]+\/[a-f0-9]{24}$/.test(entry.hash) && !entry.resolved) {
        const version = sequence;
        PosnicPro.post(
          {
            url: 'search/resolve',
            data: JSON.stringify({ ref: entry.hash }),
            quietStatuses: [403, 404, 503],
          },
          (r) => {
            if (opened && sequence === version && scope() === searchScope && r.data?.hash === entry.hash)
              pick({ ...r.data, resolved: true });
          },
          () => {
            if (opened && sequence === version)
              node('cmdk-status').textContent = 'This record is unavailable';
          },
        );
        return;
      }
      if (!entry.kind && !entry.control) rememberTerm(node('cmdk-input').value);
      PosnicPro.post(
        {
          url: 'search/history',
          data: JSON.stringify({
            hash: historyKey(entry),
            generation: historyData.generation || 0,
            eventId: window.crypto?.randomUUID?.(),
          }),
        },
        () => {},
        () => {},
      );
      if (entry.kind === 'items' && entry.resolved) {
        openItemActions(entry);
        return;
      }
      close();
      hasher.setHash(entry.hash);
      if (entry.control) focusControl(entry);
    } else if (entry.run) {
      close();
      entry.run();
    }
  }
  function dismiss() {
    const dialog = node('cmdk-overlay');
    if (!dialog?.open || dialog.classList.contains('cmdk-closing')) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      close();
      return;
    }
    dialog.classList.add('cmdk-closing');
    setTimeout(() => {
      if (dialog.classList.contains('cmdk-closing')) close();
    }, 145);
  }
  function close() {
    node('cmdk-overlay')?.classList.remove('cmdk-closing');
    opened = false;
    itemMenu = false;
    sequence++;
    clearTimeout(timer);
    if (node('cmdk-overlay')?.open) node('cmdk-overlay').close();
    if (previousFocus?.isConnected) previousFocus.focus();
  }
  function ensureDom() {
    if (node('cmdk-overlay')) return;
    const dialog = document.createElement('dialog');
    dialog.id = 'cmdk-overlay';
    dialog.setAttribute('aria-label', 'Search POSNIC');
    dialog.innerHTML =
      '<div id="cmdk-box"><div class="cmdk-field"><input id="cmdk-input" type="search" maxlength="96" autocomplete="off" role="combobox" aria-expanded="true" aria-controls="cmdk-list" aria-label="Search POSNIC" data-t-aria-label="lang_search_posnic" placeholder="Search anything" data-t-placeholder="lang_search_anything"><button type="button" id="cmdk-close" aria-label="Close search" data-t-aria-label="lang_close_search" title="Close search" data-t-title="lang_close_search"><i class="feather icon-x" aria-hidden="true"></i></button></div><div id="cmdk-tabs"></div><div id="cmdk-list" role="listbox"></div><div id="cmdk-status" role="status"></div><div id="cmdk-hint">↑ ↓ Select · Enter Open · Esc Close <button type="button" id="cmdk-clear"><lang class="lang_clear_history">Clear history</lang></button></div></div>';
    document.body.append(dialog);
    for (const name of groupNames) {
      if (name === 'Employees' && !aclCan('user', 'read')) continue;
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.group = name;
      b.textContent = PosnicPro.i18n.t(groupKeys[name], name);
      b.onclick = () => {
        itemMenu = false;
        tab = name;
        refreshTabs();
        render();
        node('cmdk-input').focus();
      };
      node('cmdk-tabs').append(b);
    }
    dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      dismiss();
    });
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog) dismiss();
    });
    node('cmdk-close').onclick = dismiss;
    node('cmdk-clear').onclick = () => {
      const owner = searchScope;
      PosnicPro.delete({ url: 'search/history' }, (r) => {
        if (opened && searchScope === owner) {
          requestedSearches.length = 0;
          historyData = { events: [], records: [], generation: r.data?.generation || 0 };
          render();
        }
      });
    };
    node('cmdk-input').oninput = () => { itemMenu = false; render(); };
    node('cmdk-input').onkeydown = (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (results[selected]) pick(results[selected]);
        else rememberTerm(node('cmdk-input').value);
      }
      if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
        e.preventDefault();
        selected = Math.max(0, Math.min(results.length - 1, selected + (e.key === 'ArrowDown' ? 1 : -1)));
        highlight();
        node('cmdk-option-' + selected)?.scrollIntoView({ block: 'nearest' });
      }
    };
  }
  function refreshTabs() {
    for (const b of node('cmdk-tabs').children)
      b.setAttribute('aria-pressed', String(tab === b.dataset.group));
  }
  let session = 0;
  function open() {
    if (PosnicPro.lockScreen?.isOpen()) return;
    ensureDom();
    if (opened) return;
    if (scope() !== searchScope) resetSession();
    const token = ++session;
    previousFocus = document.activeElement;
    searchScope = scope();
    opened = true;
    tab = 'All';
    refreshTabs();
    node('cmdk-overlay').showModal();
    node('cmdk-input').value = '';
    node('cmdk-input').focus();
    historyData = { events: [], records: [] };
    catalog = commands();
    actionsByPhrase = actionIndex(catalog);
    render();
    PosnicPro.get(
      { url: 'extensions/v1', quietStatuses: [403, 404] },
      (r) => {
        if (!opened || token !== session || scope() !== searchScope) return;
        if (r.canManage) catalog.push({hash:'extensions/installation', name:'Extension updates',
          group:'Extensions', keywords:'check update installed extensions available updates private extension download signed package',
          phrases:['update extension','extension updates'], extension:true});
        for (const ext of r.extensions || []) {
          if (ext.enabled === false || ext.installed === false) continue;
          const hash = 'extensions/' + encodeURIComponent(ext.id);
          for (const page of ext.searchPages || []) {
            catalog.push({
              hash: hash + '/find/' + page.target + '/page',
              name: page.label,
              phrases: [page.target, ...page.keywords, ext.displayName + ' ' + page.label],
              create: page.action === 'create',
              keywords: [
                ext.displayName,
                ...page.keywords,
                page.action === 'create' ? 'new' : 'view',
              ].join(' '),
              group: 'Extensions',
              extension: true,
            });
          }
          if (!catalog.some((c) => c.hash === hash))
            catalog.push({
              hash,
              name: ext.displayName || ext.id,
              keywords: 'installed extension ' + ext.id,
              group: 'Extensions',
              extension: true,
            });
        }
        actionsByPhrase = actionIndex(catalog);
        render();
      },
      () => {},
    );
    PosnicPro.get(
      { url: 'search/history' },
      (r) => {
        if (!opened || token !== session || scope() !== searchScope) return;
        historyData = r.data || historyData;
        if (!node('cmdk-input').value) render();
      },
      () => {},
    );
  }
  // Link page labels in plain answer text using destinations from this operator's menu.
  function linkPageMentions(element) {
    const text = element.textContent;
    // A freshly denied page can still be present in an older menu.
    if (text?.startsWith('Ask your shop admin for access to ')) return;
    if (!text) return;
    const destinations = new Map();
    function register(label, hash) {
      if (!label || label.length < 3 || /^(new|add|view all|edit|delete|save|open|print)$/i.test(label)) return;
      const key = label.trim().toLowerCase();
      destinations.set(key, destinations.has(key) && destinations.get(key) !== hash ? null : hash);
    }
    const pages = commands(true);
    // Directory replies identify a menu section. Match the entire label in
    // that section only, including when a different page shares its name.
    const lines = text.split('\n');
    const directions = lines.map(line => /^Open (?:Settings → (.+)|(.+) from the POS menu)\.$/.exec(line));
    if (directions.every(Boolean)) {
      const result = document.createDocumentFragment();
      directions.forEach(([line, setting, menu], index) => {
        if (index) result.append('\n');
        const label = setting || menu;
        const matches = pages.filter(page =>
          /^[a-z][\w/-]*$/i.test(page.hash) && !page.control && !page.run &&
          page.hash.startsWith('settings/') === Boolean(setting) &&
          [page.name, ...(page.phrases || [])].includes(label)
        );
        if (matches.length !== 1) return result.append(line);
        const link = document.createElement('a');
        link.className = 'assist-page-link';
        link.href = '#/' + matches[0].hash;
        link.textContent = setting ? 'Settings → ' + label : label;
        result.append('Open ', link, setting ? '.' : ' from the POS menu.');
      });
      element.replaceChildren(result);
      return;
    }
    for (const page of pages) {
      if (!/^[a-z][\w/-]*$/i.test(page.hash)) continue;
      for (const label of [page.name, ...(page.phrases || [])]) {
        // Header shortcuts abbreviate "Add Branch" to "Branch". A menu
        // generated from the list may instead call it "New Branches".
        // A field name alone must never open the creation page.
        if (page.create && !/\s/.test(label.trim())) {
          register('Add ' + label, page.hash);
          continue;
        }
        register(label, page.hash);
      }
      if (page.hash === 'stocklogs') register('Inventory logs', page.hash);
      if (page.hash === 'sales/new') register('Sales \u2192 New Sale', page.hash);
      if (page.hash === 'sales') register('Sales', page.hash);
      if (page.hash === 'settings/cashbook') {
        for (const term of ['Cash Book', 'Cashbook', 'Money Out', 'Money In']) register(term, page.hash);
      }
    }
    const labels = [...destinations.keys()].filter(key => destinations.get(key) && text.toLowerCase().includes(key));
    if (!labels.length) return;
    const escape = label => label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp('(?<![\\p{L}\\p{N}_/#])(?:' +
      labels.sort((a,b) => b.length-a.length).map(escape).join('|') + ')(?![\\p{L}\\p{N}_/])', 'giu');
    const result = document.createDocumentFragment();
    let end = 0;
    for (const match of text.matchAll(pattern)) {
      const label = match[0];
      // A hidden ledger must not make its menu label link to Item Report.
      if (/^inventory$/i.test(label) && /^\s+logs\b/i.test(text.slice(match.index + label.length))) continue;
      // Never fall back to the Money report for an unavailable Cash Book action.
      if (/^money$/i.test(label) && /^\s+(in|out)\b/i.test(text.slice(match.index + label.length))) continue;
      if (/^money (in|out)$/i.test(label) && label === label.toLowerCase()) continue;
      // A lowercase noun in prose ("your sales today") is rarely a navigation instruction.
      if (!label.includes(' ') && label === label.toLowerCase() && /[a-z]/i.test(label) &&
          !/\b(?:open|visit|under|choose|go to|select|in)\s+$/i.test(text.slice(0,match.index))) continue;
      const link = document.createElement('a');
      link.className = 'assist-page-link';
      link.href = '#/' + destinations.get(label.toLowerCase());
      link.textContent = label;
      result.append(text.slice(end,match.index), link);
      end = match.index + label.length;
    }
    if (end) { result.append(text.slice(end)); element.replaceChildren(result); }
  }
  function shortcutPages() {
    return commands().filter(entry => entry.hash && !entry.control && !entry.run)
      .map(({ hash, name, group }) => ({ hash, name, group }));
  }
  PosnicPro.palette = { shortcutPages, linkPageMentions, open, close, takeItem, resetSession, toggle: () => (opened ? close() : open()) };
  document.addEventListener('click', (e) => {
    if (e.target.closest('#posnic-header-search, #posnic-mobile-search')) open();
  });
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (!e.repeat && !document.querySelector('#sale_keys[open]')) PosnicPro.palette.toggle();
    }
  });
  window.addEventListener('hashchange', () => {
    if (opened) close();
  });
})();
