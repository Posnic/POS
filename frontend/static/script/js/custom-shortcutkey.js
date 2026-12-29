$(document).ready(function () {
    /*
     * ACL, read safely. Every binding used to reach straight into
     * PosnicPro['userACL'].module.perm - which THROWS when a shortcut is
     * pressed in the seconds before the ACL blob loads, killing the handler
     * for the rest of the session. Absent ACL now simply means "not allowed
     * yet", the same answer the sidebar gives while it waits.
     */
    function aclCan(module, perm, event) {
        // Navigation must not interrupt an open dialog or an active editor.
        // Search widgets can retarget keyboard events away from their input.
        var active = document.activeElement;
        if (document.querySelector('#posnic-lock.is-open, .modal.show, .select2-container--open, dialog[open]') ||
            (active && (active.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) &&
                !(event && (event.ctrlKey || event.metaKey)))) return false;
        var u = PosnicPro.userACL;
        return !!(u && u[module] && u[module][perm] === true);
    }

    // Mousetrap normally ignores every key in an input. The documented
    // modified navigation keys must still work while product search has focus;
    // bare letters continue to type normally, and dialogs stay protected.
    var originalStopCallback = Mousetrap.stopCallback;
    Mousetrap.stopCallback = function (event, element, combo, sequence) {
        if ((event.ctrlKey || event.metaKey) &&
            /^(?:ctrl|meta)\+(?:shift\+)?(?:[1-9]|d|g)$/.test(combo) &&
            !document.querySelector('.modal.show, .select2-container--open, #sale_keys[open]')) return false;
        return originalStopCallback.call(this, event, element, combo, sequence);
    };

    Mousetrap.bind(['s', 'ctrl+1'], function (e) {
        if (aclCan('sales', 'write', e)) {
            $('#v-pills-manage-tab,#v-pills-report-tab,#v-pills-purchase-tab,#v-pills-customer-tab,#v-pills-inventory-tab').removeClass('active');
            $('#v-pills-manage,#v-pills-report,#v-pills-purchase,#v-pills-customer,#v-pills-inventory').removeClass('show active');
            $('.tool-container').hide();
            var page = "sales/new";
            hasher.setHash(page);
            return !1;
        }
    });

    Mousetrap.bind(['ctrl+2', 'a'], function (e) {
        if (aclCan('sales', 'read', e)) {
            $('#v-pills-manage-tab,#v-pills-report-tab,#v-pills-purchase-tab,#v-pills-customer-tab,#v-pills-inventory-tab').removeClass('active');
            $('#v-pills-manage,#v-pills-report,#v-pills-purchase,#v-pills-customer,#v-pills-inventory').removeClass('show active');
            $('.tool-container').hide();
            var page = "sales";
            hasher.setHash(page);
            return !1;
        }
    });

    Mousetrap.bind(['ctrl+3', 'f'], function (e) {
        if (aclCan('report', 'read', e)) {
            $('#v-pills-manage-tab,#v-pills-sales-tab,#v-pills-dashboard-tab,#v-pills-purchase-tab,#v-pills-customer-tab,#v-pills-inventory-tab').removeClass('active');
            $('#v-pills-manage,#v-pills-sales,#v-pills-dashboard,#v-pills-purchase,#v-pills-customer,#v-pills-inventory').removeClass('show active');
            $('.tool-container').hide();
            var page = "salereport";
            hasher.setHash(page);
            return !1;
        }
    });
    Mousetrap.bind(['ctrl+4', 'p'], function (e) {
        if (aclCan('receiving', 'write', e)) {
            $('#v-pills-manage-tab,#v-pills-report-tab,#v-pills-dashboard-tab,#v-pills-sales-tab,#v-pills-customer-tab,#v-pills-inventory-tab').removeClass('active');
            $('#v-pills-manage,#v-pills-report,#v-pills-dashboard,#v-pills-sales,#v-pills-customer,#v-pills-inventory').removeClass('show active');
            $('.tool-container').hide();
            var page = "receivings/new";
            hasher.setHash(page);
            return !1;
        }
    });
    Mousetrap.bind(['ctrl+5', 'z'], function (e) {
        if (aclCan('receiving', 'read', e)) {
            $('#v-pills-manage-tab,#v-pills-report-tab,#v-pills-dashboard-tab,#v-pills-sales-tab,#v-pills-customer-tab,#v-pills-inventory-tab').removeClass('active');
            $('#v-pills-manage,#v-pills-report,#v-pills-dashboard,#v-pills-sales,#v-pills-customer,#v-pills-inventory').removeClass('show active');
            $('.tool-container').hide();
            var page = "receivings";
            hasher.setHash(page);
            return !1;
        }
    });
    Mousetrap.bind(['ctrl+6', 'h'], function (e) {
        if (aclCan('report', 'read', e)) {
            $('#v-pills-manage-tab,#v-pills-sales-tab,#v-pills-dashboard-tab,#v-pills-purchase-tab,#v-pills-customer-tab,#v-pills-inventory-tab').removeClass('active');
            $('#v-pills-manage,#v-pills-sales,#v-pills-dashboard,#v-pills-purchase,#v-pills-customer,#v-pills-inventory').removeClass('show active');
            $('.tool-container').hide();
            var page = "receivingreport";
            hasher.setHash(page);
            return !1;
        }
    });
    Mousetrap.bind(['ctrl+7', 'c'], function (e) {
        if (aclCan('customer', 'write', e)) {
            $('#v-pills-manage-tab,#v-pills-report-tab,#v-pills-dashboard-tab,#v-pills-sales-tab,#v-pills-purchase-tab,#v-pills-inventory-tab').removeClass('active');
            $('#v-pills-manage,#v-pills-report,#v-pills-dashboard,#v-pills-sales,#v-pills-purchase,#v-pills-inventory').removeClass('show active');
            $('.tool-container').hide();
            var page = "customers/new";
            hasher.setHash(page);
            return !1;
        }
    });
    Mousetrap.bind(['ctrl+8', 'j'], function (e) {
        if (aclCan('customer', 'read', e)) {
            $('#v-pills-manage-tab,#v-pills-report-tab,#v-pills-dashboard-tab,#v-pills-sales-tab,#v-pills-purchase-tab,#v-pills-inventory-tab').removeClass('active');
            $('#v-pills-manage,#v-pills-report,#v-pills-dashboard,#v-pills-sales,#v-pills-purchase,#v-pills-inventory').removeClass('show active');
            $('.tool-container').hide();
            var page = "customers";
            hasher.setHash(page);
            return !1;
        }
    });
    Mousetrap.bind(['ctrl+9', 'v'], function (e) {
        if (aclCan('customer', 'read', e)) {
            $('#v-pills-manage-tab,#v-pills-sales-tab,#v-pills-dashboard-tab,#v-pills-purchase-tab,#v-pills-customer-tab,#v-pills-inventory-tab').removeClass('active');
            $('#v-pills-manage,#v-pills-sales,#v-pills-dashboard,#v-pills-purchase,#v-pills-customer,#v-pills-inventory').removeClass('show active');
            $('.tool-container').hide();
            var page = "customerreport";
            hasher.setHash(page);
            return !1;
        }
    });
    Mousetrap.bind(['ctrl+shift+1', 'i'], function (e) {

        if (aclCan('item', 'write', e)) {
            $('#v-pills-manage-tab,#v-pills-sales-tab,#v-pills-dashboard-tab,#v-pills-purchase-tab,#v-pills-customer-tab,#v-pills-report-tab').removeClass('active');
            $('#v-pills-manage,#v-pills-sales,#v-pills-dashboard,#v-pills-purchase,#v-pills-customer,#v-pills-report').removeClass('show active');
            $('.tool-container').hide();
            var page = "items/new";
            hasher.setHash(page);
            return !1;
        }
    });
    Mousetrap.bind(['ctrl+shift+2', 'm'], function (e) {
        if (aclCan('item', 'read', e)) {
            $('#v-pills-manage-tab,#v-pills-sales-tab,#v-pills-dashboard-tab,#v-pills-purchase-tab,#v-pills-customer-tab,#v-pills-report-tab').removeClass('active');
            $('#v-pills-manage,#v-pills-sales,#v-pills-dashboard,#v-pills-purchase,#v-pills-customer,#v-pills-report').removeClass('show active');
            $('.tool-container').hide();
            var page = "items";
            hasher.setHash(page);
            return !1;
        }
    });
    Mousetrap.bind(['ctrl+shift+3', 'n'], function (e) {
        if (aclCan('report', 'read', e)) {
            $('#v-pills-manage-tab,#v-pills-sales-tab,#v-pills-dashboard-tab,#v-pills-purchase-tab,#v-pills-customer-tab,#v-pills-inventory-tab').removeClass('active');
            $('#v-pills-manage,#v-pills-sales,#v-pills-dashboard,#v-pills-purchase,#v-pills-customer,#v-pills-inventory').removeClass('show active');
            $('.tool-container').hide();
            var page = "itemreport";
            hasher.setHash(page);
            return !1;
        }
    });
    Mousetrap.bind(['ctrl+shift+4', 'y'], function (e) {
        if (aclCan('supplier', 'write', e)) {
            $('#v-pills-manage-tab,#v-pills-report-tab,#v-pills-dashboard-tab,#v-pills-sales-tab,#v-pills-purchase-tab,#v-pills-customer-tab').removeClass('active');
            $('#v-pills-manage,#v-pills-report,#v-pills-dashboard,#v-pills-sales,#v-pills-purchase,#v-pills-customer').removeClass('show active');
            $('.tool-container').hide();
            var page = "suppliers/new";
            hasher.setHash(page);
            return !1;
        }
    });
    Mousetrap.bind(['ctrl+shift+5', 'o'], function (e) {
        if (aclCan('supplier', 'read', e)) {
            $('#v-pills-manage-tab,#v-pills-report-tab,#v-pills-dashboard-tab,#v-pills-sales-tab,#v-pills-customer-tab').removeClass('active');
            $('#v-pills-manage,#v-pills-report,#v-pills-dashboard,#v-pills-sales,#v-pills-customer').removeClass('show active');
            $('.tool-container').hide();
            var page = "suppliers";
            hasher.setHash(page);
            return !1;
        }
    });
    Mousetrap.bind(['ctrl+shift+6', 'q'], function (e) {
        if (aclCan('report', 'read', e)) {
            $('#v-pills-manage-tab,#v-pills-sales-tab,#v-pills-dashboard-tab,#v-pills-purchase-tab,#v-pills-customer-tab,#v-pills-inventory-tab').removeClass('active');
            $('#v-pills-manage,#v-pills-sales,#v-pills-dashboard,#v-pills-purchase,#v-pills-customer,#v-pills-inventory').removeClass('show active');
            $('.tool-container').hide();
            var page = "supplierreport";
            hasher.setHash(page);
            return !1;
        }
    });
    Mousetrap.bind(['ctrl+shift+7', 'u'], function (e) {
        if (aclCan('user', 'write', e)) {
            $('#v-pills-inventory-tab,#v-pills-report-tab,#v-pills-dashboard-tab,#v-pills-sales-tab,#v-pills-purchase-tab,#v-pills-customer-tab').removeClass('active');
            $('#v-pills-inventory,#v-pills-report,#v-pills-dashboard,#v-pills-sales,#v-pills-purchase,#v-pills-customer').removeClass('show active');
            $('.tool-container').hide();
            var page = "users/new";
            hasher.setHash(page);
            return !1;
        }
    });
    Mousetrap.bind(['ctrl+shift+8', 'w'], function (e) {
        if (aclCan('user', 'read', e)) {
            $('#v-pills-inventory-tab,#v-pills-report-tab,#v-pills-dashboard-tab,#v-pills-sales-tab,#v-pills-purchase-tab,#v-pills-customer-tab').removeClass('active');
            $('#v-pills-inventory,#v-pills-report,#v-pills-dashboard,#v-pills-sales,#v-pills-purchase,#v-pills-customer').removeClass('show active');
            $('.tool-container').hide();
            var page = "users";
            hasher.setHash(page);
            return !1;
        }
    });
    Mousetrap.bind(['ctrl+shift+9', 't'], function (e) {
        if (aclCan('report', 'read', e)) {
            $('#v-pills-manage-tab,#v-pills-sales-tab,#v-pills-dashboard-tab,#v-pills-purchase-tab,#v-pills-customer-tab,#v-pills-inventory-tab').removeClass('active');
            $('#v-pills-manage,#v-pills-sales,#v-pills-dashboard,#v-pills-purchase,#v-pills-customer,#v-pills-inventory').removeClass('show active');
            $('.tool-container').hide();
            var page = "userreport";
            hasher.setHash(page);
            return !1;
        }
    });
    Mousetrap.bind(['ctrl+d', 'e'], function (e) {
        if (aclCan('expense', 'write', e)) {
            $('#v-pills-inventory-tab,#v-pills-report-tab,#v-pills-dashboard-tab,#v-pills-sales-tab,#v-pills-purchase-tab,#v-pills-customer-tab').removeClass('active');
            $('#v-pills-inventory,#v-pills-report,#v-pills-dashboard,#v-pills-sales,#v-pills-purchase,#v-pills-customer').removeClass('show active');
            $('.tool-container').hide();
            var page = "expenses/new";
            hasher.setHash(page);
            return !1;
        }
    });
    /*
     * Expenses is "l" alone. Ctrl+L belongs to the lock.
     *
     * Both used to be bound here, and the lock screen binds Ctrl+L too - on
     * separate document listeners, so both fired. The till locked and the page
     * navigated to Expenses behind it, so whoever unlocked found themselves on
     * the wrong screen with the cart gone. A lock has to be the last thing that
     * happens, not one of two.
     */
    Mousetrap.bind(['l'], function (e) {
        if (aclCan('expense', 'read', e)) {
            $('#v-pills-inventory-tab,#v-pills-report-tab,#v-pills-dashboard-tab,#v-pills-sales-tab,#v-pills-purchase-tab,#v-pills-customer-tab').removeClass('active');
            $('#v-pills-inventory,#v-pills-report,#v-pills-dashboard,#v-pills-sales,#v-pills-purchase,#v-pills-customer').removeClass('show active');
            $('.tool-container').hide();
            var page = "expenses";
            hasher.setHash(page);
            return !1;
        }
    });
    /*
     * Branches is "b" alone: Ctrl+B opens the Backup Manager from the
     * application menu, and a menu accelerator is handled before the page ever
     * sees the key. The pairing was dead on the desktop and alive in a browser,
     * which is how a shortcut gets reported as working on one machine only.
     */
    Mousetrap.bind(['b'], function (e) {
        if (aclCan('branch', 'read', e)) {
            $('#v-pills-dashboard-tab,#v-pills-sales-tab,#v-pills-inventory-tab,#v-pills-purchase-tab,#v-pills-customer-tab,#v-pills-report-tab').removeClass('active');
            $('#v-pills-dashboard,#v-pills-sales,#v-pills-inventory,#v-pills-purchase,#v-pills-customer,#v-pills-report').removeClass('show active');
            $('.tool-container').hide();
            var page = "branches";
            hasher.setHash(page);
            return !1;
        }
    });
    // Categories is "r" alone. Ctrl+R is Reload, in the menu here and in
    // every browser everywhere; taking it would be surprising even if it worked.
    Mousetrap.bind(['r'], function (e) {
        if (aclCan('category', 'read', e)) {
            $('#v-pills-dashboard-tab,#v-pills-sales-tab,#v-pills-manage-tab,#v-pills-purchase-tab,#v-pills-customer-tab,#v-pills-report-tab').removeClass('active');
            $('#v-pills-dashboard,#v-pills-sales,#v-pills-manage,#v-pills-purchase,#v-pills-customer,#v-pills-report').removeClass('show active');
            $('.tool-container').hide();
            var page = "categories";
            hasher.setHash(page);
            return !1;
        }
    });

    // ctrl+k now opens the command palette (command-palette.js); the bare
    // letter keeps taking long-time users to stock logs.
    Mousetrap.bind(['k'], function (e) {
        if (aclCan('branch', 'write', e)) {
            $('#v-pills-dashboard-tab,#v-pills-sales-tab,#v-pills-manage-tab,#v-pills-purchase-tab,#v-pills-customer-tab,#v-pills-report-tab').removeClass('active');
            $('#v-pills-dashboard,#v-pills-sales,#v-pills-manage,#v-pills-purchase,#v-pills-customer,#v-pills-report').removeClass('show active');
            $('.tool-container').hide();
            var page = "stocklogs";
            hasher.setHash(page);
            return !1;
        }
    });
    Mousetrap.bind(['ctrl+g', 'g'], function (e) {
        if (aclCan('branch', 'write', e)) {
            $('#v-pills-dashboard-tab,#v-pills-sales-tab,#v-pills-inventory-tab,#v-pills-purchase-tab,#v-pills-customer-tab,#v-pills-report-tab').removeClass('active');
            $('#v-pills-dashboard,#v-pills-sales,#v-pills-inventory,#v-pills-purchase,#v-pills-customer,#v-pills-report').removeClass('show active');
            $('.tool-container').hide();
            var page = "settings";
            hasher.setHash(page);
            return !1;
        }
    });
    Mousetrap.bind(['home', 'd'], function (e) {
        if (aclCan('dashboard', 'read', e)) {
            $('#v-pills-manage-tab,#v-pills-sales-tab,#v-pills-inventory-tab,#v-pills-purchase-tab,#v-pills-customer-tab,#v-pills-report-tab').removeClass('active');
            $('#v-pills-manage,#v-pills-sales,#v-pills-inventory,#v-pills-purchase,#v-pills-customer,#v-pills-report').removeClass('show active');
            $('.tool-container').hide();
            var page = "dashboard";
            hasher.setHash(page);
            return !1;
        }
    });

    /*
     * Working a sale without letting go of the keyboard.
     *
     * A till is driven by a scanner and a keyboard with a queue watching. The
     * shortcuts above move between screens, which is worth having, but there
     * was nothing for the actions a cashier performs a hundred times a day -
     * so every payment meant finding a button with a mouse.
     *
     * Function keys, because that is what every till in every shop has used for
     * thirty years and the muscle memory is already in the room. They are also
     * the only keys safe to bind while somebody is typing: they insert nothing,
     * so a cashier mid-way through a customer's name can still press F9.
     *
     * Which is why this is a plain keydown handler and not Mousetrap. Mousetrap
     * ignores keystrokes inside inputs by design - correct for the letter
     * shortcuts above, and precisely wrong here, because the search box is
     * where the cursor almost always is.
     */
    var TILL_KEYS = {
        F2: {
            label: 'Search item',
            run: function () {
                var box = document.getElementById('sales_new_item_name');
                if (box) { box.focus(); box.select && box.select(); }
            }
        },
        F3: {
            label: 'Add customer', needs: 'write', module: 'customer',
            run: function () { hasher.setHash('sales/customers/new'); }
        },
        F6: {
            label: 'Add product', needs: 'write', module: 'item',
            run: function () { hasher.setHash('items/new/sale'); }
        },
        F4: {
            label: 'Hold sale',
            needs: 'write',
            run: function () { $('#holdSaleButton').trigger('click'); }
        },
        F8: {
            label: 'Clear sale',
            needs: 'write',
            // Clear keeps its own confirmation; this only presses the button.
            run: function () { $('#clearSaleButton').trigger('click'); }
        },
        F9: {
            label: 'Open payment',
            needs: 'write',
            run: function () {
                const pay = $('#sales_new .change-pay-text:visible').first();
                if (pay.length && !pay.is('.disabled, [aria-disabled="true"]')) {
                    $('#sales_new_item_name').trigger('blur');
                    pay.trigger('click');
                }
            }
        }
    };

    // Use the live controls so branch settings, confirmations and feature flags still apply.
    function saleControl(label, selector, focusOnly) {
        return {
            label: label, needs: 'write',
            target: function () {
                return $('#sales_new').find(selector).filter(':visible').not(':disabled,.disabled,[aria-disabled=true]').first()[0];
            },
            run: function () {
                var el = this.target();
                if (!el) return;
                if (focusOnly) el.focus();
                else el.click();
            }
        };
    }
    Object.assign(TILL_KEYS, {
        'Alt+Y': {
            label: 'Edit quantity (Up / Down, Enter to finish)', needs: 'write',
            target: () => $('#sales_table .cart-qty:visible:enabled').first()[0],
            run: function () { const box = this.target(); if (box) { box.focus(); box.select(); } }
        },
        'Alt+C': saleControl('Find customer', '#sales_new_customer_name', true),
        'Alt+U': saleControl('Customer details', '#sales_customer_btn'),
        'Alt+B': saleControl('Scan with camera', '#camera_scan_btn'),
        'Alt+Q': saleControl('Quick sale', '#quick_sale_btn'),
        'Alt+W': saleControl('Read weight', '#sales_read_weight_btn_top'),
        'Alt+1': saleControl('Items', '#home-tab-justified'),
        'Alt+2': saleControl('Categories', '#profile-tab-justified'),
        'Alt+3': saleControl('Parked sales', '#parked-tab-justified'),
        'Alt+4': saleControl('Recent sales', '#contact-tab-justified'),
        'Alt+L': saleControl('Focus cart row · Enter to edit', 'tr[data-sale-edit]', true),
        'Alt+5': saleControl('Add discount', '#sale_add_discount'),
        'Alt+6': saleControl('Add charge', '#sale_add_charge'),
        'Alt+7': Object.assign(saleControl('Coupon code', '#sales_coupon_code, #sales_coupon_more', true), {
            run: function () {
                const el = this.target();
                if (!el) return;
                if (el.id === 'sales_coupon_more') el.click();
                else el.focus();
            }
        }),
        'Alt+8': saleControl('Sale note', '#click_sales_description'),
        'Alt+9': saleControl('Payment note', '#click_payment_description'),
        'Alt+R': saleControl('Focus return', '#check_button', true),
        'Alt+0': saleControl('Focus cash drawer · Enter to open', '#sale_open_drawer', true),
        'Alt+P': saleControl('Redeem loyalty points', '#sales_loyalty_redeem_points', true),
        'Alt+N': saleControl('Discount note', '#click_discount_description'),
        'Alt+X': saleControl('Focus close sale', '#closeSaleButton', true),
        'Alt+S': saleControl('Save as quote', '#saveQuoteButton'),
        'Alt+I': saleControl('Save as invoice', '#saveInvoiceButton'),
        'Alt+O': saleControl('Billing outlets', '#billing_outlets_open')
    });

    function allowed(binding, configuring) {
        var acl = window.PosnicPro && PosnicPro.userACL;
        return (!binding.needs || (acl && acl.sales && acl.sales[binding.needs] === true)) &&
            (!binding.module || (acl && acl[binding.module] && acl[binding.module].write === true)) &&
            (configuring || !binding.target || !!binding.target());
    }
    // SweetAlert retains its empty wrapper after a quantity prompt closes.
    function promptOpen() {
        return Array.from(document.querySelectorAll('.swal2-container')).some(box =>
            !box.querySelector('.swal2-hide') || box.querySelector('.swal2-show'));
    }
    function saleBlocked() {
        return promptOpen() || document.querySelector('#posnic-lock.is-open, .modal.show, .infobar-settings-sidebar.sidebarshow, .infobar-settings-sidebar.sidebarview, .select2-container--open, dialog[open]');
    }
    const navigation = {
        "sales/new": "S / CTRL+1",
        "sales": "CTRL+2 / A",
        "salereport": "CTRL+3 / F",
        "receivings/new": "CTRL+4 / P",
        "receivings": "CTRL+5 / Z",
        "receivingreport": "CTRL+6 / H",
        "customers/new": "CTRL+7 / C",
        "customers": "CTRL+8 / J",
        "customerreport": "CTRL+9 / V",
        "items/new": "CTRL+SHIFT+1 / I",
        "items": "CTRL+SHIFT+2 / M",
        "itemreport": "CTRL+SHIFT+3 / N",
        "suppliers/new": "CTRL+SHIFT+4 / Y",
        "suppliers": "CTRL+SHIFT+5 / O",
        "supplierreport": "CTRL+SHIFT+6 / Q",
        "users/new": "CTRL+SHIFT+7 / U",
        "users": "CTRL+SHIFT+8 / W",
        "userreport": "CTRL+SHIFT+9 / T",
        "expenses/new": "CTRL+D / E",
        "expenses": "L",
        "branches": "B",
        "categories": "R",
        "stocklogs": "K",
        "settings": "CTRL+G / G",
        "dashboard": "HOME / D"
};
    const defaults = Object.keys(TILL_KEYS);
    // Use the key the keyboard layout produced, including non-Latin letters.
    function chord(event) {
        const native = event.originalEvent || event;
        let key = event.key || native.key;
        if (!key || native.isComposing || native.getModifierState?.('AltGraph') ||
            /^(Control|Shift|Alt|Meta|AltGraph|Dead|Process|Unidentified|CapsLock|NumLock|ScrollLock)$/.test(key)) return '';
        if (key === ' ') key = 'Space';
        if (key.length === 1 && key.toUpperCase().length === 1) key = key.toUpperCase();
        return (event.ctrlKey ? 'Ctrl+' : '') + (event.metaKey ? 'Meta+' : '') +
            (event.altKey ? 'Alt+' : '') + (event.shiftKey ? 'Shift+' : '') + key;
    }
    function validKey(key) {
        return typeof key === 'string' && /^(Ctrl\+)?(Meta\+)?(Alt\+)?(Shift\+)?(\S|F(?:[1-9]|1\d|2[0-4])|Arrow(?:Left|Right|Up|Down)|Home|End|PageUp|PageDown|Insert|Delete|Backspace|Space|Enter)$/u.test(key) &&
            !/^(Space|Enter|Backspace|Delete|Alt\+\/|Alt\+M|Alt\+F4|(?:Ctrl|Meta)\+(?:Enter|K|L|W|T|N|R|C|X|V|A|Z|Y|F|P)|Ctrl\+Shift\+T)$/.test(key);
    }
    function profile() {
        try {
            const user = PosnicPro.local.get('userid'), branch = PosnicPro.local.get('branch_id_set');
            if (user && branch) return 'posnic.keys.v1.' + JSON.stringify([user, branch]);
        } catch (_) { /* No personal shortcuts before sign-in. */ }
        return '';
    }
    function mapping() {
        const scope = profile();
        const result = new Map(defaults.map(key => [key, key]));
        if (!scope) return result;
        try {
            for (const [id, key] of Object.entries(JSON.parse(localStorage.getItem(scope) || '{}'))) {
                if ((!defaults.includes(id) && !id.startsWith('page:') && !/^focus:(?:[a-z_-]+:[a-z_-]+|items_v2:iv2-[a-z_-]+)$/i.test(id)) || !validKey(key) ||
                    (defaults.includes(key) && id !== key) || [...result.values()].includes(key)) continue;
                result.set(id, key);
            }
        } catch (_) { /* Storage unavailable or invalid. Keep the built-in keys. */ }
        return result;
    }
    function pages() {
        return PosnicPro.palette?.shortcutPages?.() || [];
    }
    function openPage(hash) {
        if (!pages().some(page => page.hash === hash)) return;
        if (location.hash === '#/sales/new') {
            if (hash === 'customers/new' || hash === 'items/new') {
                const create = TILL_KEYS[hash === 'customers/new' ? 'F3' : 'F6'];
                if (allowed(create)) create.run();
                return;
            }
        }
        hasher.setHash(hash);
    }
    // Focus, never submit. Only use controls exposed by the current screen.
    const workKeys = {
        F2: '#po_item_search,#iv2-name,#receiving_add_item_name,#qe_item_search,#ie_item_search',
        F3: '#po_supplier_name,#iv2-price,#receiving_add_supplier_name,#qe_cust_search,#ie_cust_search,#kot_v2 [data-action="customer"]',
        F4: '#po_expected_date,#iv2-quantity,#receiving_supplier_invoice_number,#qe_cust_name,#ie_cust_name,#kot_v2 [data-action="takeaway"]',
        F6: '#po_notes,#iv2-barcode,#receiving_status_select,#qe_notes,#ie_due_date,#kot_v2 [data-action="new"]',
        F7: '.po-line-qty,[id^="addReceivingLineItemQty_"],.qe-l-qty,#kot_v2 .kv2-table',
        F9: '#po_save_ordered,#iv2-save,#receiving_submit,#qe_save,#ie_save,#kot_v2 [data-action="send"],#kot_v2 [data-action="pay"]'
    };
    function enabledControl(scope, selector) {
        return $(selector).filter(function () { return $(this).closest(scope).length; }).filter(':visible').not(':disabled,.disabled,[aria-disabled=true],[readonly],[type=hidden]').filter(function () {
            return !this.closest('[inert],[aria-hidden=true],.select2-hidden-accessible');
        }).first()[0];
    }
    function focusField(el) {
        el.focus();
        if (el.tagName === 'INPUT' && /^(text|number|search|tel|email)$/.test(el.type)) el.select();
        el.scrollIntoView?.({ block: 'nearest' });
    }
    function workTarget(key) {
        if (!workKeys[key] || location.hash === '#/sales/new') return;
        const target = enabledControl('.page_loader:visible', workKeys[key]);
        if (target) return target;
        if (key === 'F7') return enabledControl('.page_loader:visible', '#kot_v2 [data-action="filter"][data-value="all"]');
        if (key === 'F6') return enabledControl('.page_loader:visible', '#receiving_status_wrap .select2-selection');
    }
    function focusWorkTarget(field) {
        if (field.matches('#kot_v2 [data-action="filter"][data-value="all"]')) {
            field.click();
            field = enabledControl('.page_loader:visible', '#kot_v2 .kv2-table') ||
                enabledControl('.page_loader:visible', '#kot_v2 [data-action="new"]');
        }
        if (field) focusField(field);
    }
    function visibleControls() {
        const controls = [];
        const hints = new Map();
        for (const key of Object.keys(workKeys)) {
            const field = workTarget(key);
            if (field) hints.set(field, key);
        }
        $('.page_loader:visible').find('button,a[href],input,select,textarea,[tabindex="0"]')
            .filter(':visible').not(':disabled,.disabled,[aria-disabled=true],[type=password]').each(function () {
                if (this.closest('dialog,[inert],[aria-hidden=true]') || this.id === 'sale_keys_open') return;
                const name = this.getAttribute('aria-label') || this.labels?.[0]?.textContent || this.title || this.placeholder ||
                    this.getAttribute('data-original-title') || this.textContent;
                if (!name?.trim()) return;
                const element = this;
                const page = element.closest('.page_loader');
                // Never persist labels, field values or record-specific identifiers.
                const stable = ([page.id, element.id].every(value => /^[a-z_-]+$/i.test(value)) ||
                    (page.id === 'items_v2' && /^iv2-[a-z_-]+$/i.test(element.id))) &&
                    document.getElementById(element.id) === element && !element.closest('tbody');
                controls.push({ id: stable ? 'focus:' + page.id + ':' + element.id : null, label: name.trim().replace(/\s+/g, ' ').slice(0, 90), key: hints.get(element) || 'Focus',
                    run() {
                        if (!$(element).is(':visible') || element.disabled) return;
                        element.focus();
                        element.scrollIntoView?.({ block: 'nearest' });
                    } });
            });
        return controls;
    }
    // KeyTips describe live shortcuts. They never click, submit or move focus.
    let tips, tipFrame, tipObserver;
    function hideTips() {
        if (!tips) return;
        tipObserver.disconnect();
        cancelAnimationFrame(tipFrame);
        tipFrame = null;
        tips.remove();
        tips = null;
        window.removeEventListener('scroll', scheduleTips, true);
        window.removeEventListener('resize', scheduleTips);
        window.removeEventListener('blur', hideTips);
        window.removeEventListener('hashchange', hideTips);
        document.removeEventListener('pointerdown', hideTips, true);
    }
    function scheduleTips() {
        if (!tips || tipFrame) return;
        tipFrame = requestAnimationFrame(() => { tipFrame = null; drawTips(); });
    }
    function panelField(panel, key) {
        return enabledControl(panel, key === 'F2' ?
            'form input:not([type=password],[type=checkbox],[type=radio],[type=file],[type=submit]),form textarea' :
            'form button[type=submit],#customerSubmitForm,#supplierSubmitForm,#expenseSubmitForm,#categorySubmitForm,#clicksubmit');
    }
    function tipTargets() {
        const targets = new Map();
        function add(el, key) {
            if (!el || !key || targets.has(el) || el.closest('[hidden],[inert],[aria-hidden=true],.disabled,[aria-disabled=true]') ||
                el.matches(':disabled,[type=password]') || !$(el).is(':visible')) return;
            targets.set(el, key);
        }
        const byId = id => document.getElementById(id);
        const tender = document.querySelector('#infobar-settings-sidebar-tender-details.sidebarview');
        if (tender) {
            $('#payment_id .btn-payment-method, #payment_id label.btn-payment-mode').filter(':visible').slice(0,9).each(function (i) {
                if (!this.querySelector('input:disabled')) add(this, 'Alt+' + (i+1));
            });
            if (document.activeElement?.id === 'tendered_amount') add(byId('save_btn'), 'Enter');
            if (document.activeElement?.matches('#newsalespage .sale-done-primary')) add(document.activeElement, 'Enter');
            return targets;
        }
        const panels = $('.infobar-settings-sidebar.sidebarview,.infobar-settings-sidebar.sidebarshow').filter(':visible');
        if (panels.length) {
            if (panels.length === 1) for (const key of ['F2','F9']) add(panelField(panels,key),key);
            return targets;
        }
        const keys = mapping();
        for (const [id, key] of keys) {
            if (!id.startsWith('focus:')) continue;
            const [,page,field] = id.split(':');
            const el = byId(field);
            if (el?.closest('.page_loader')?.id === page) add(el,key);
        }
        if (location.hash === '#/sales/new') {
            const controls = { F2:'sales_new_item_name', F3:'sales_customer_add_new', F4:'holdSaleButton', F8:'clearSaleButton' };
            for (const [id,binding] of Object.entries(TILL_KEYS)) {
                if (!allowed(binding,true)) continue;
                const el = id === 'F9' ? $('#sales_new .change-pay-text').filter(':visible')[0] :
                    controls[id] ? byId(controls[id]) : binding.target?.();
                add(el,keys.get(id));
            }
        } else {
            for (const key of Object.keys(workKeys)) {
                if (![...keys].some(([id,value]) => value === key && /^(page|focus):/.test(id))) add(workTarget(key),key);
            }
            add(byId('kv2-search'),'F2');
        }
        add(document.querySelector('.add_dropdown > button'),'Alt+M');
        return targets;
    }
    function drawTips() {
        if (!tips) return;
        if (promptOpen() || document.querySelector('#posnic-lock.is-open,.modal.show,dialog[open],.select2-container--open')) return hideTips();
        tipObserver.disconnect();
        tips.replaceChildren();
        const occupied = [], pending = [];
        for (const [el,key] of tipTargets()) {
            const r = el.getBoundingClientRect();
            const x = r.left + r.width/2, y = r.top + r.height/2;
            if (x < 0 || y < 0 || x > innerWidth || y > innerHeight || getComputedStyle(el).visibility !== 'visible') continue;
            const hit = document.elementFromPoint?.(x,y);
            if (hit && !el.contains(hit) && !hit.contains(el)) continue;
            const badge = document.createElement('kbd');
            badge.textContent = key;
            badge.dir = 'ltr';
            tips.append(badge);
            pending.push({ badge, r, x, y, el });
        }
        // Batch measurement and keep badges away from the text on stacked note buttons.
        const measured = pending.map(t => ({ ...t, w:t.badge.offsetWidth, h:t.badge.offsetHeight }));
        for (const { badge, r, x, y, el, w, h } of measured) {
            const middle = r.width > 135 ? r.right - w/2 - 10 : x;
            const anchor = Math.max(3,Math.min(innerWidth-w-3,middle-w/2));
            const slots = [[anchor,r.top-h+4],[anchor,r.bottom-4]];
            if (el.matches('#payment_id .btn-payment-method, #payment_id label.btn-payment-mode')) slots.reverse();
            if (el.matches('#click_sales_description,#click_payment_description,#sale_add_discount,#sale_add_charge')) {
                const next = document.elementFromPoint?.(r.right + w, y);
                if (!next?.closest('button,a,input,label')) slots.unshift([r.right+5,y-h/2]);
            }
            let placed = false;
            for (const [left,top] of slots) {
                if (top < 2 || top+h > innerHeight-2 || left+w > innerWidth-2) continue;
                if (occupied.some(b => left < b.right+2 && left+w+2 > b.left && top < b.bottom+2 && top+h+2 > b.top)) continue;
                badge.style.left = Math.round(left)+'px';
                badge.style.top = Math.round(top)+'px';
                occupied.push({left,top,right:left+w,bottom:top+h});
                placed = true;
                break;
            }
            if (!placed) badge.remove();
        }
        if (!occupied.length) return hideTips();
        tipObserver.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['disabled','hidden','aria-disabled','open','class']});
    }
    function showTips() {
        if (tips) return hideTips();
        tips = document.createElement('div');
        tips.id = 'posnic-keytips';
        tips.setAttribute('aria-hidden','true');
        document.body.append(tips);
        tipObserver = new MutationObserver(scheduleTips);
        window.addEventListener('scroll', scheduleTips, true);
        window.addEventListener('resize', scheduleTips);
        window.addEventListener('blur', hideTips);
        window.addEventListener('hashchange', hideTips);
        document.addEventListener('pointerdown', hideTips, true);
        drawTips();
    }
    $(document).on('click','#keys_show_tips',function () {
        this.closest('dialog').close();
        showTips();
    });

    function showSaleKeys(manage, initialGroup) {
        const dialog = document.getElementById('sale_keys');
        if (!dialog || saleBlocked()) return;
        const scope = profile(), route = location.hash;
        $('#keys_f1_hint').prop('hidden', [...mapping().values()].includes('F1'));
        const currentControls = visibleControls();
        const list = $('#sale_keys_list').empty(), search = $(dialog).find('input[type=search]').val('');
        const group = $('#keys_group'), editor = $('#keys_editor'), message = $('#keys_result').text('');
        const action = $('#keys_action'), choice = $('#keys_choice').val('');
        const editButton = $('#keys_manage');
        let editing = manage === true;
        const defaultGuide = route === '#/sales/new' ? 'sale' : (currentControls.length ? 'page' : 'nav');
        let guideGroup = defaultGuide, guideQuery = '';
        group.val(editing ? 'sale' : initialGroup || defaultGuide);

        function render() {
            const keys = mapping(), mode = group.val();
            const editable = mode !== 'fixed';
            $('#sale_keys_title > lang').prop('hidden', editing);
            $('#keys_edit_title').prop('hidden', !editing);
            group.find('option[value="fixed"]').prop('disabled', editing);
            editor.prop('hidden', !editing || !editable);
            editButton.text(editing ? 'Back to shortcuts' : 'Edit shortcuts').attr('aria-expanded', String(editing));
            const entries = [];
            if (mode === 'sale') {
                for (const id of defaults) {
                    const binding = TILL_KEYS[id];
                    if (!allowed(binding, editing || route !== '#/sales/new')) continue;
                    entries.push({ id, label: binding.label, key: keys.get(id), original: id,
                        run: route !== '#/sales/new' ? null : () => { if (allowed(binding)) binding.run(); } });
                }
            } else if (mode === 'page') {
                for (const control of currentControls) {
                    entries.push({ ...control, key: keys.get(control.id) || control.key });
                }
            }
            else if (mode === 'nav' || mode === 'create') {
                for (const page of pages()) {
                    if (mode === 'create' && !page.hash.endsWith('/new') && page.hash !== 'kot_v2') continue;
                    const id = 'page:' + page.hash;
                    entries.push({ id, label: page.name, aliases: ({ 'quotes/new':'quote estimate', 'receivings/new':'purchase stock entry', 'items/new':'product', 'kot_v2':'restaurant tables takeaway' })[page.hash], key: keys.get(id) || navigation[page.hash] || 'Open',
                        original: navigation[page.hash] || '', run: () => openPage(page.hash) });
                }
            } else {
                for (const [label, key] of [['Shortcut guide','Alt+/'],['Add menu','Alt+M'],['Entry panel: first field / next field / focus Save','F2 / Tab / F9'],['Tables: focus / move / select','F7 / arrows / Enter'],['Restaurant: focus Next or payment confirmation','F9'],['Purchase or document: first quantity','F7'],['Universal search','Ctrl+K'],
                    ['Lock screen','Ctrl+L'],['Open payment','Ctrl+Enter'],['Focus payment method','Alt+1-9'],
                    ['Select payment method','Space'],['Confirm tender amount','Enter'],['Close guide','Esc']])
                    entries.push({ label, key });
            }
            const selected = action.val();
            $('#keys_context').text(editing ? 'Select an action and press your new shortcut. Tab to Save key, then press Enter.' : mode === 'page' ? 'Alt+M to create. Focus a control, then press Enter or Space to use it. F9 focuses Save for review.' :
                mode === 'fixed' ? 'These shortcuts are fixed. Payment keys work only in the payment panel.' :
                mode === 'create' ? 'Type to filter. Down to select, Enter to open. Use Alt+/ on the form to find fields.' :
                mode === 'nav' ? 'Page shortcuts keep their original keys too.' :
                'Alt+M to create. Enter on empty search opens payment for the cart. Check the method and amount, then press Enter again to confirm.');
            action.empty();
            list.empty();
            const empty = $('<p class="text-muted p-2">No matching actions</p>');
            const filtered = entries.filter(entry => [entry.label, entry.key, entry.original, entry.aliases].join(' ')
                .toLowerCase().includes(search.val().trim().toLowerCase()));
            if (mode === 'create' && search.val().trim()) {
                const query = search.val().trim().toLowerCase();
                filtered.sort((a,b) => Number(b.label.toLowerCase().includes(query)) - Number(a.label.toLowerCase().includes(query)));
            }
            for (const entry of filtered) {
                const edit = editing && editable && !!entry.id;
                if (edit) action.append(new Option(entry.label, entry.id));
                const row = $('<button type="button" class="btn btn-light text-left w-100 mb-1">').text(entry.label);
                $('<kbd class="float-right">').text(['Open', 'Focus'].includes(entry.key) && edit ? 'Assign' : entry.key).prependTo(row);
                if (entry.original && (edit || entry.original !== entry.key))
                    $('<small class="text-muted ml-2">').text('Default: ' + entry.original).appendTo(row);
                if (entry.id) row.data('shortcutId', entry.id);
                row.prop('disabled', editing ? !edit : !entry.run).on('click', function () {
                    if (edit) { action.val(entry.id).trigger('change'); choice.trigger('focus'); return; }
                    dialog.close();
                    if (location.hash === route && profile() === scope && !saleBlocked()) entry.run();
                }).appendTo(list);
            }
            if (!filtered.length) list.append(empty);
            if (filtered.some(item => item.id === selected)) action.val(selected);
            action.trigger('change');
        }
        function validate() {
            const id = action.val(), key = choice.val();
            list.find('button').each(function () {
                $(this).toggleClass('border-primary', !!editing && !!id && $(this).data('shortcutId') === id);
            });
            const conflict = [...mapping()].find(([other, value]) => other !== id && value === key);
            const reserved = defaults.includes(key) && key !== id;
            const owner = reserved ? key : conflict?.[0];
            const error = !scope ? 'Sign in to save shortcuts.' : !id ? 'Select an action.' : key && (!validKey(key) || key === 'F1') ? 'This key is reserved. Try another combination.' : owner ?
                key + ' belongs to ' + (TILL_KEYS[owner]?.label || currentControls.find(item => item.id === owner)?.label || pages().find(p => 'page:' + p.hash === owner)?.name || 'another page') + '.' : '';
            message.text(error).toggleClass('text-danger', !!error);
            $('#keys_save').prop('disabled', !!error || !key);
            $('#keys_reset').prop('disabled', !scope || !id || !mapping().has(id) || mapping().get(id) === id);
            return !error && !!key;
        }
        function save(reset) {
            if (!scope || scope !== profile() || !action.val() || (!reset && !validate())) return;
            // Preserve assignments filtered out of this layout's active mapping.
            const id = action.val();
            try {
                const raw = localStorage.getItem(scope);
                const saved = raw === null ? {} : JSON.parse(raw);
                if (!saved || typeof saved !== 'object' || Array.isArray(saved)) throw Error('Invalid shortcut profile');
                const keys = new Map(Object.entries(saved));
                if (reset || choice.val() === id) keys.delete(id);
                else keys.set(id, choice.val());
                localStorage.setItem(scope, JSON.stringify(Object.fromEntries(keys)));
            } catch (_) { message.text('Could not save shortcuts on this device.'); return; }
            search.val('');
            render();
            labelTillButtons();
            message.text(reset ? 'Default restored.' : 'Shortcut saved.').removeClass('text-danger');
        }
        action.off('.keys').on('change.keys', () => {
            const keys = mapping();
            $('#keys_current').text(keys.get(action.val()) || '');
            choice.val('').prop('disabled', !action.val());
            validate();
        });
        action.on('change.keys', event => {
            if (event.originalEvent && action.val()) choice.trigger('focus');
        });
        choice.off('.keys').on('change.keys', validate).on('keydown.keys', function (event) {
            if (event.key === 'Tab' || event.key === 'Escape') return;
            event.preventDefault();
            event.stopImmediatePropagation();
            if (event.repeat || event.originalEvent?.repeat) return;
            const key = chord(event);
            if (key) choice.val(key).trigger('change');
        });
        $('#keys_save').off('.keys').on('click.keys', () => save(false));
        $('#keys_reset').off('.keys').on('click.keys', () => save(true));
        editButton.off('.keys').on('click.keys', () => {
            if (!editing) {
                guideGroup = group.val();
                guideQuery = search.val();
                const first = list.find('button:enabled').first().data('shortcutId');
                if (guideGroup === 'fixed') group.val(defaultGuide);
                search.val('');
                editing = true;
                render();
                if (first && action.find('option').toArray().some(option => option.value === first))
                    action.val(first).trigger('change');
                (action.val() ? choice : group).trigger('focus');
            } else {
                editing = false;
                group.val(guideGroup);
                search.val(guideQuery);
                render();
                search.trigger('focus');
            }
        });
        group.off('.keys').on('change.keys', () => { search.val(''); render(); });
        list.off('keydown.keys').on('keydown.keys', 'button', function (event) {
            if (!['ArrowDown','ArrowUp','Home','End'].includes(event.key)) return;
            event.preventDefault();
            const rows = list.find('button:enabled').toArray(), index = rows.indexOf(this);
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 :
                index + (event.key === 'ArrowDown' ? 1 : -1);
            (next < 0 ? search[0] : rows[Math.min(next, rows.length - 1)])?.focus();
        });
        search.off('.keys').on('input.keys', render).on('keydown.keys', function (event) {
            if (event.key === 'Escape') {
                event.preventDefault();
                dialog.close();
                return;
            }
            if (event.key === 'ArrowDown' || event.key === 'Enter') {
                event.preventDefault();
                list.find('button:enabled').first().trigger('focus');
            }
        });
        render();
        dialog.showModal();
        search.trigger('focus');
    }
    if (window.PosnicPro) PosnicPro.showKeys = showSaleKeys;
    $(document).on('click', '#sale_keys_open,[data-key-guide]', () => showSaleKeys(false));
    $(document).on('click', '[data-key-settings]', () => showSaleKeys(true));
    $(window).on('hashchange', () => document.querySelector('#sale_keys[open]')?.close());
    $(document).on('click', '#sale_keys_close', function () { this.closest('dialog').close(); });

    /* Label the buttons with their key, or nobody will ever learn them. */
    function labelTillButtons() {
        const keys = mapping();
        var pairs = [['#sales_customer_add_new', 'F3'], ['#sales_new_customer_name', 'Alt+C'], ['#sales_new_item_name', 'F2'], ['#holdSaleButton', 'F4'], ['#clearSaleButton', 'F8'], ['#sales_new .change-pay-text', 'F9']];
        for (var i = 0; i < pairs.length; i++) {
            var el = $(pairs[i][0]);
            if (!el.length) continue;
            var existing = (el.attr('title') || '').replace(/\s*\((?:F\d+|Alt\+[A-Z0-9])\)\s*$/, '');
            const key = keys.get(pairs[i][1]);
            el.attr('aria-keyshortcuts', key).attr('title', (existing || el.attr('aria-label') || el.text().trim()) + ' (' + key + ')');
        }
    }
    $(document).on('shown.bs.modal hidden.bs.modal', labelTillButtons);
    setInterval(labelTillButtons, 4000);   // the cart re-renders constantly

    function routeKey(e) {
        var key = e.key || (e.originalEvent && e.originalEvent.key) ||
            ({ 113: 'F2', 114: 'F3', 115: 'F4', 117: 'F6', 118: 'F7', 119: 'F8', 120: 'F9' })[e.which || e.keyCode];
        var native = e.originalEvent || e;
        if (e.repeat || native.repeat || native.isComposing ||
            e.isDefaultPrevented()) return;
        // Plain scanner characters belong to item search. Avoid checking every
        // dialog and key binding per digit. Enter still follows normal checkout.
        if (e.target?.id === 'sales_new_item_name' && key?.length === 1 &&
            !e.altKey && !e.ctrlKey && !e.metaKey) return;
        // Tender owns its own keys. Focus only, never apply or submit a payment.
        if (document.querySelector('#infobar-settings-sidebar-tender-details.sidebarview')) {
            if (e.ctrlKey || e.metaKey || e.shiftKey || promptOpen() || document.querySelector('#posnic-lock.is-open, .modal.show, .select2-container--open, dialog[open]')) return;
            if (!e.altKey) {
                if (key !== ' ' || !$(e.target).is('#payment_id label.btn-payment-mode') || $(e.target).find('input:disabled').length) return;
                e.preventDefault();
                e.target.click();
                if ($(e.target).hasClass('active') && !$(e.target).hasClass('qr_active') &&
                    !promptOpen() && !document.querySelector('.modal.show')) $('#tendered_amount:visible:enabled').trigger('focus');
                return false;
            }
            var digit = /^Digit[1-9]$/.test(native.code) ? native.code.slice(-1) : key;
            if (!/^[1-9]$/.test(digit)) return;
            var method = $('#payment_id .btn-payment-method:visible, #payment_id label.btn-payment-mode:visible').get(Number(digit) - 1);
            if (!method || method.disabled || method.getAttribute('aria-disabled') === 'true') return;
            e.preventDefault();
            if (method.tagName === 'LABEL') {
                if ($(method).find('input:disabled').length) return;
                method.tabIndex = 0;
            }
            method.focus();
            return false;
        }
        // An entry sidebar owns focus. Never route a key to the underlying cart.
        const plain = !e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey;
        if (plain && key === 'F9' && !promptOpen() && !document.querySelector('#posnic-lock.is-open,.modal.show,.select2-container--open')) {
            const dialog = document.querySelector('dialog[open].kv2-dialog,dialog[open]#captain-payments');
            // Re-rendering the payment step can leave focus on body.
            if (dialog && (dialog.contains(e.target) || e.target === document.body) &&
                document.querySelectorAll('dialog[open]').length === 1) {
                const primary = enabledControl(dialog, 'footer button.primary[type=submit],button.cp-primary[data-action=continue],button.cp-primary[data-action=record]');
                if (primary) { e.preventDefault(); focusField(primary); return false; }
            }
        }
        if (plain && (key === 'F2' || key === 'F9') && !promptOpen() &&
            !document.querySelector('#posnic-lock.is-open,.modal.show,.select2-container--open,dialog[open]')) {
            const panels = $('.infobar-settings-sidebar.sidebarview:visible,.infobar-settings-sidebar.sidebarshow:visible');
            if (panels.length === 1 && e.target?.type !== 'password') {
                const field = panelField(panels, key);
                if (field) { e.preventDefault(); focusField(field); return false; }
            }
        }
        if (saleBlocked()) return;
        if (plain && key === 'ArrowDown' && e.target?.id === 'kv2-search' && !e.target.value) {
            const first = enabledControl('.page_loader:visible', '#kot_v2 .kv2-product');
            if (first) { e.preventDefault(); focusField(first); return false; }
        }
        if (plain && e.target?.matches?.('#kot_v2 .kv2-table,#kot_v2 .kv2-product') &&
            ['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(key)) {
            const row = e.target.matches('.kv2-table') ? '.kv2-table' : '.kv2-product';
            const cells = $('#kot_v2 ' + row + ':visible:enabled').toArray();
            if (!cells.length) return;
            const index = cells.indexOf(e.target);
            const columns = cells.findIndex(item => item.offsetTop > cells[0].offsetTop);
            const step = columns > 0 ? columns : 1;
            const delta = { ArrowLeft:-1, ArrowRight:1, ArrowUp:-step, ArrowDown:step };
            const next = key === 'Home' ? 0 : key === 'End' ? cells.length - 1 : index + delta[key];
            e.preventDefault();
            cells[next]?.focus();
            return false;
        }
        if ($(e.target).is('#sales_table .cart-qty') && !e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey &&
            ['ArrowUp','ArrowDown','Enter'].includes(key)) {
            if (key === 'Enter') TILL_KEYS.F2.run();
            else {
                const id = e.target.id;
                $(e.target).closest('.input-group').find(key === 'ArrowUp' ?
                    '.input-group-append .button_qty_check' : '.input-group-prepend .button_qty_check').trigger('click');
                // The quantity buttons replace the input while recalculating totals.
                const next = document.getElementById(id);
                if (next && !saleBlocked()) { next.focus(); next.select(); }
            }
            return false;
        }
        key = chord(e) || (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey ? key : '');
        if (key === 'Alt+/' || (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && native.code === 'Slash')) {
            e.preventDefault();
            showSaleKeys();
            return false;
        }
        if (key === 'Alt+M' && e.target?.type !== 'password') {
            e.preventDefault();
            showSaleKeys(false, 'create');
            return false;
        }
        if (!validKey(key)) return;
        const target = e.target;
        if (target?.type === 'password') return;
        if (!e.ctrlKey && !e.altKey && !e.metaKey && !/^(?:Shift\+)?F\d+$/.test(key) &&
            (target?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target?.tagName))) return;
        const match = [...mapping()].find(pair => pair[1] === key);
        if (plain && !match?.[0].startsWith('focus:') && !match?.[0].startsWith('page:')) {
            // The item editor hides inactive tabs. Reveal the owning panel only
            // on a real key press, never while the shortcuts guide is listing keys.
            const itemId = { F2: 'iv2-name', F3: 'iv2-price', F4: 'iv2-quantity', F6: 'iv2-barcode' }[key];
            if (itemId) {
                const input = document.getElementById(itemId);
                if (input?.closest('.iv2-tab-panel[hidden]') && !input.disabled &&
                    $(input).closest('#items_v2').is(':visible')) {
                    PosnicPro.itemsV2Workspace?.reveal(input);
                }
            }
            const field = workTarget(key);
            if (field) { e.preventDefault(); focusWorkTarget(field); return false; }
        }
        if (!match) return;
        if (match[0].startsWith('focus:')) {
            const control = visibleControls().find(item => item.id === match[0]);
            if (!control) return;
            e.preventDefault();
            control.run();
            return false;
        }
        if (match[0].startsWith('page:')) {
            e.preventDefault();
            openPage(match[0].slice(5));
            return false;
        }
        if (window.location.hash.slice(1) !== '/sales/new') return;
        var binding = TILL_KEYS[match[0]];
        if (!allowed(binding)) return;
        e.preventDefault();
        binding.run();
        return false;
    }
    // Capture custom keys before legacy navigation can consume them.
    window.addEventListener('keydown', function (event) {
        if (event.target?.closest?.('#quick_sale_modal')) return;
        if (event.target?.id === 'keys_choice' || event.defaultPrevented || event.isComposing ||
            event.getModifierState?.('AltGraph')) return;
        if (event.key === 'F1' && !event.altKey && !event.ctrlKey && !event.shiftKey && !event.metaKey &&
            event.target?.type !== 'password' && ![...mapping().values()].includes('F1')) {
            const guide = document.querySelector('#sale_keys[open]');
            if (!guide && (promptOpen() || document.querySelector('#posnic-lock.is-open,.modal.show,dialog[open],.select2-container--open'))) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            if (!event.repeat) { guide?.close(); showTips(); }
            return;
        }
        if (tips && !['Alt','Shift','Control','Meta'].includes(event.key)) {
            hideTips();
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopImmediatePropagation();
                return;
            }
        }
        if (routeKey($.Event(event)) === false) {
            event.preventDefault();
            event.stopImmediatePropagation();
        }
    }, true);
    $(document).bind('keydown', function (event) {
        if (!event.originalEvent) return routeKey(event);
    });

    $(document).bind("keydown", function (e) {
        var hash = window.location.hash.slice(1);
        if (e.ctrlKey && e.keyCode === 13 && hash === "/sales/new" && aclCan('sales', 'write', e)) {
            if (!e.altKey && !e.metaKey && !e.shiftKey && !saleBlocked() &&
                !e.isDefaultPrevented() && !e.repeat && !(e.originalEvent && (e.originalEvent.repeat || e.originalEvent.isComposing))) {
                e.preventDefault();
                TILL_KEYS.F9.run();
                return !1;
            }
        }
    });
});
