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
        if (document.querySelector('.modal.show, .select2-container--open, #sale_keys[open]') ||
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
            label: 'Complete sale',
            needs: 'write',
            run: function () {
                if (window.PosnicPro && PosnicPro.sales && PosnicPro.sales.addSale &&
                    typeof PosnicPro.sales.addSale.cartOrderSubmit === 'function') {
                    PosnicPro.sales.addSale.cartOrderSubmit();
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
        'Alt+7': saleControl('Coupon code', '#sales_coupon_code', true),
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

    function allowed(binding) {
        var acl = window.PosnicPro && PosnicPro.userACL;
        return (!binding.needs || (acl && acl.sales && acl.sales[binding.needs] === true)) &&
            (!binding.module || (acl && acl[binding.module] && acl[binding.module].write === true)) &&
            (!binding.target || !!binding.target());
    }
    function saleBlocked() {
        return document.querySelector('.modal.show, .infobar-settings-sidebar.sidebarshow, .infobar-settings-sidebar.sidebarview, .select2-container--open, .swal2-container, dialog[open]');
    }
    function showSaleKeys() {
        var dialog = document.getElementById('sale_keys');
        if (!dialog || window.location.hash !== '#/sales/new' || saleBlocked()) return;
        var list = $('#sale_keys_list').empty();
        var search = $(dialog).find('input').val('');
        var empty = $('<p class="text-muted p-2">No matching actions</p>');
        Object.keys(TILL_KEYS).forEach(function (key) {
            var action = TILL_KEYS[key];
            if (!allowed(action)) return;
            var row = $('<button type="button" class="btn btn-light text-left w-100 mb-1">').text(action.label);
            $('<kbd class="float-right">').text(key === 'F9' ? 'F9 / Ctrl+Enter' : key).prependTo(row);
            row.on('click', function () {
                dialog.close();
                if (window.location.hash === '#/sales/new' && !saleBlocked() && allowed(action)) action.run();
            }).appendTo(list);
        });
        empty.prop('hidden', !!list.children().length).appendTo(list);
        search.off('.saleKeys').on('input.saleKeys', function () {
            var term = this.value.toLowerCase().trim();
            list.children('button').each(function () { this.hidden = !this.textContent.toLowerCase().includes(term); });
            empty.prop('hidden', !!list.children('button:not([hidden])').length);
        });
        dialog.showModal();
        search.trigger('focus');
    }
    $(document).on('click', '#sale_keys_open', showSaleKeys);
    $(document).on('click', '#sale_keys_close', function () { this.closest('dialog').close(); });

    /* Label the buttons with their key, or nobody will ever learn them. */
    function labelTillButtons() {
        var pairs = [['#holdSaleButton', 'F4'], ['#clearSaleButton', 'F8'], ['#save_submit', 'F9']];
        for (var i = 0; i < pairs.length; i++) {
            var el = $(pairs[i][0]);
            if (!el.length) continue;
            var existing = (el.attr('title') || '').replace(/\s*\(F\d+\)\s*$/, '');
            el.attr('title', (existing || el.text().trim()) + ' (' + pairs[i][1] + ')');
        }
    }
    $(document).on('shown.bs.modal hidden.bs.modal', labelTillButtons);
    setInterval(labelTillButtons, 4000);   // the cart re-renders constantly

    $(document).bind('keydown', function (e) {
        if (window.location.hash.slice(1) !== '/sales/new') return;

        var key = e.key || (e.originalEvent && e.originalEvent.key) ||
            ({ 113: 'F2', 114: 'F3', 115: 'F4', 117: 'F6', 119: 'F8', 120: 'F9' })[e.which || e.keyCode];
        var native = e.originalEvent || e;
        if (e.ctrlKey || e.metaKey || e.shiftKey || e.repeat || native.repeat || native.isComposing ||
            e.isDefaultPrevented()) return;
        // Tender owns its own keys. Focus only, never apply or submit a payment.
        if (document.querySelector('#infobar-settings-sidebar-tender-details.sidebarview')) {
            if (!e.altKey || document.querySelector('.modal.show, .select2-container--open, .swal2-container, dialog[open]')) return;
            var digit = /^Digit[1-9]$/.test(native.code) ? native.code.slice(-1) : key;
            if (!/^[1-9]$/.test(digit)) return;
            var method = $('#payment_id .btn-payment-method:visible').get(Number(digit) - 1);
            if (!method || method.disabled || method.getAttribute('aria-disabled') === 'true') return;
            e.preventDefault();
            method.focus();
            return false;
        }
        if (saleBlocked()) return;
        if (e.altKey) {
            var code = native.code || '';
            if (code === 'Slash' || key === '/') {
                e.preventDefault();
                showSaleKeys();
                return false;
            }
            key = 'Alt+' + (/^(Key[A-Z]|Digit[0-9])$/.test(code) ? code.slice(-1) : String(key).toUpperCase());
        }
        if (!Object.prototype.hasOwnProperty.call(TILL_KEYS, key)) return;
        var binding = TILL_KEYS[key];
        if (!allowed(binding)) return;
        e.preventDefault();
        binding.run();
        return false;
    });

    $(document).bind("keydown", function (e) {
        var hash = window.location.hash.slice(1);
        if (aclCan('sales', 'write', e) && hash === "/sales/new") {
            if (e.ctrlKey && e.keyCode === 13 && !e.altKey && !e.metaKey && !e.shiftKey && !saleBlocked() &&
                !e.isDefaultPrevented() && !e.repeat && !(e.originalEvent && (e.originalEvent.repeat || e.originalEvent.isComposing))) {
                // Call the New Sale submit handler directly to avoid triggering
                // multiple hidden/duplicate .save_return_submit buttons, which
                // can create duplicate sales for a single key press.
                if (window.PosnicPro && PosnicPro.sales && PosnicPro.sales.addSale &&
                    typeof PosnicPro.sales.addSale.cartOrderSubmit === 'function') {
                    PosnicPro.sales.addSale.cartOrderSubmit();
                }
                return !1;
            }
        }
    });
});
