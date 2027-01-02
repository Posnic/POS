var currentHash = '';
/*
 * The report pages live in a lazy chunk (bundle-split slice 2). A route
 * whose module is not on the window yet loads the chunk once and retries;
 * a module the chunk does not know either is a real error and says so.
 */
function withModule(module, run) {
    var indianReport = ['gstrone', 'gstrtwo', 'gstrtwob', 'gstrthree', 'gstrnine', 'gstreadiness'].includes(String(module).toLowerCase());
    if (indianReport && !['india', 'in', 'ind'].includes(String(PosnicPro.local.get('country_setting') || '').trim().toLowerCase())) {
        hasher.setHash('taxsummaryreport');
        return;
    }
    if (PosnicPro[module]) { run(); return; }
    if (PosnicPro.lazy && PosnicPro.lazy._sets && PosnicPro.lazy._sets.reports) {
        PosnicPro.lazy.load('reports').then(function () {
            if (PosnicPro[module]) { run(); }
            else { console.error('[routes] unknown module: ' + module); }
        });
        return;
    }
    console.error('[routes] unknown module: ' + module);
}

$(document).ready(function () {
    var DEFAULT_HASH = 'dashboard';
    var RECORD_ID = 1;
    var previousHash;
    crossroads.addRoute('lowstockitems/filter/positive', function () {
        withModule('lowstockitems', function () {
            PosnicPro.lowstockitems.showDataTablePage('lowstockitems', { positive: true });
        });
    });
    crossroads.addRoute('lowstockitems/filter/at', function () {
        withModule('lowstockitems', function () {
            PosnicPro.lowstockitems.showDataTablePage('lowstockitems', { at: true });
        });
    });
    crossroads.addRoute('lowstockitems/filter/below', function () {
        withModule('lowstockitems', function () {
            PosnicPro.lowstockitems.showDataTablePage('lowstockitems', { below: true });
        });
    });
    crossroads.addRoute('expiryreport/range/{from}/{through}', function (from, through) {
        withModule('expiryreport', function () {
            PosnicPro.expiryreport.showDataTablePage('expiryreport', {from: from === 'any' ? '' : from, through: through});
        });
    });
    crossroads.addRoute('{module}/new', function (module) {
        // The customer dialog sits over a live cart. Keep the router in sync
        // without starting a second sale on Close, Save or browser Back.
        if (module === 'sales' && previousHash === 'sales/customers/new') {
            $('#infobar-settings-sidebar-customer').removeClass('sidebarshow');
            $('.infobar-settings-sidebar-overlay').css({ background: 'transparent', position: 'initial' });
            $('.error_customer').hide();
            PosnicPro.customers.saleFields(false);
            if ($('#sales_new').is(':visible')) {
                const search = $('#sales_new_item_name:visible')[0] || $('#sale_new_customer:visible')[0];
                search?.focus({ preventScroll: true });
                return;
            }
        }
        withModule(module, function () { PosnicPro[module].showAdd(); });
    });
    crossroads.addRoute('{module}/{id}/return', function (module, id) {
        // A sales refund is a restricted action - a cashier who can't refund on
        // their own needs a manager to approve it before the return screen opens.
        if (module === 'sales' && PosnicPro.posCan && !PosnicPro.posCan('refund')) {
            PosnicPro.requireManagerApproval('refund',
                { saleId: id, prompt: "A refund needs a manager's approval." },
                function (approval) {
                    // Stash the token so the return submission can prove approval
                    // to the server (valid ~5 min, i.e. long enough to finish).
                    PosnicPro._refundApprovalToken = approval && approval.approval_token;
                    withModule(module, function () { PosnicPro[module].view.returnPage(module, id); });
                });
            return;
        }
        withModule(module, function () { PosnicPro[module].view.returnPage(module, id); });
    });
    crossroads.addRoute('{module}/{id}/edit', function (module, id) {
        RECORD_ID = id;
        withModule(module, function () { PosnicPro[module].showEdit(id); });
    });
    crossroads.addRoute('{module}/{id}/delete', function (module, id) {
        RECORD_ID = id;
        withModule(module, function () { PosnicPro[module].showDelete(id); });
    });
    crossroads.addRoute('{module}/{id}/transaction', function (module, id) {
        RECORD_ID = id;
        withModule(module, function () { PosnicPro[module].showTransaction(id); });
    });
    crossroads.addRoute('{module}/{id}/pdf', function (module, id) {
        RECORD_ID = id;
        withModule(module, function () { PosnicPro[module].showPdf(id); });
    });
    crossroads.addRoute('{module}/{id}/received', function (module, id) {
        RECORD_ID = id;
        withModule(module, function () { PosnicPro[module].showReceived(id); });
    });
    crossroads.addRoute('{module}/{id}/print', function (module, id) {
        RECORD_ID = id;
        withModule(module, function () { PosnicPro[module].showPrint(id); });
    });
    crossroads.addRoute('{module}/new/{id}/print', function (module, id) {
        withModule(module, function () { PosnicPro[module].showPrint(id); });
    });
    crossroads.addRoute('{module}/{id}/whatsapp', function (module, id) {
        RECORD_ID = id;
        withModule(module, function () { PosnicPro[module].showWhatsapp(id); });
    });
    crossroads.addRoute('{module}/{id}/{phone}/{name}/sms', function (module, id, phone, name) {
        RECORD_ID = id;
        withModule(module, function () { PosnicPro[module].showSMS(id, phone, name); });
    });
    crossroads.addRoute('{module}/{id}/returnprint', function (module, id) {
        RECORD_ID = id;
        withModule(module, function () { PosnicPro[module].showReturnPrint(id); });
    });
    crossroads.addRoute('{module}/{id}/restore', function (module, id) {
        RECORD_ID = id;
        withModule(module, function () { PosnicPro[module].restoreDetails(id); });
    });
    crossroads.addRoute('{module}/{id}/hold', function (module, id) {
        RECORD_ID = id;
        withModule(module, function () { PosnicPro[module].showHold(id); });
    });
    crossroads.addRoute('kotorder/new/{table_number}/', function (table_number) {
        if (PosnicPro.kotorder && typeof PosnicPro.kotorder.showAdd === 'function') {
            PosnicPro.kotorder.preSelectedTable = table_number;

            if (PosnicPro.sales) {
                PosnicPro.sales.selectedTable = null;
            }

            PosnicPro.kotorder.showAdd();
            $('.kotorder').click();
        }
    });
    crossroads.addRoute('kotorder/new/{table_number}/{pax_count}', function (table_number, pax_count) {
        if (PosnicPro.kotorder && typeof PosnicPro.kotorder.showAdd === 'function') {
            PosnicPro.kotorder.preSelectedTable = table_number;
            PosnicPro.kotorder.preSelectedPax = pax_count;

            if (PosnicPro.sales) {
                PosnicPro.sales.selectedTable = null;
            }

            PosnicPro.kotorder.showAdd();
            $('.kotorder').click();
        }
    });
    crossroads.addRoute('kot/{table_number}', function (table_number) {
        if (PosnicPro.kot && typeof PosnicPro.kot.showDataTablePage === 'function') {
            PosnicPro.kot.showDataTablePage('kot', table_number);
            $('.kot').click();
        }
    });
    crossroads.addRoute('extensions/{extensionId}/find/{target}/{recordId}', function (extensionId, target, recordId) {
        if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(target) || !/^[A-Za-z0-9_-]{1,96}$/.test(recordId)) return;
        withModule('extensions', function () { PosnicPro.extensions.showDetails(extensionId, null, {target: target, id: recordId}); });
    });
    crossroads.addRoute('extensions/installation', function () {
        withModule('extensions', function () { PosnicPro.extensions.showDataTablePage('installation'); });
    });
    crossroads.addRoute('{module}/{id}', function (module, id) {
        RECORD_ID = id;
        withModule(module, function () { PosnicPro[module].showDetails(id); });
    });
    crossroads.addRoute('{module}/{id}/barcode', function (module, id) {
        RECORD_ID = id;
        withModule(module, function () { PosnicPro[module].showBarcode(id); });
    });
    crossroads.addRoute('{module}/{id}/clone', function (module, id) {
        RECORD_ID = id;
        withModule(module, function () { PosnicPro[module].showClone(id); });
    });
    crossroads.addRoute('{module}/{id}/change', function (module, id) {
        RECORD_ID = id;
        withModule(module, function () { PosnicPro[module].showChange(id); });
    });
    crossroads.addRoute('{module}/{id}/details', function (module, id) {
        RECORD_ID = id;
        withModule(module, function () { PosnicPro[module].showModuleDetails(id); });
    });
    crossroads.addRoute('{module}/{id}/product', function (module, id) {
        RECORD_ID = id;
        withModule(module, function () { PosnicPro[module].showModuleProductDetails(id); });
    });
    crossroads.addRoute('{module}/{id}/sales', function (module, id) {
        RECORD_ID = id;
        withModule(module, function () { PosnicPro[module].showModuleSalesDetails(id); });
    });
    crossroads.addRoute('{module}/{id}/receivings', function (module, id) {
        RECORD_ID = id;
        withModule(module, function () { PosnicPro[module].showModuleReceivingsDetails(id); });
    });
    crossroads.addRoute('{module}', function (module) {
        withModule(module, function () {
            if (typeof PosnicPro[module].showDataTablePage === 'function') {
                PosnicPro[module].showDataTablePage(module);
                $('.' + module).click();
                // A first visit can finish after parseHash when the reports bundle loads.
                if (currentHash === module && PosnicPro.reportGroupForRoute(module)) markSidebar(module);
            } else {
                console.error('Module not found or showDataTablePage not defined for:', module);
            }
        });
    });
    crossroads.addRoute('{page}/new/{name}', function (module, name) {
        withModule(module, function () { PosnicPro[module].triggerAddNew(module, name); });
    });
    crossroads.addRoute('{page}/default/{name}', function (module, name) {
        withModule(module, function () { PosnicPro[module].triggerDefault(name); });
    });

    crossroads.addRoute('{page}/{module}/{name}', function (page, module) {
        withModule(module, function () { PosnicPro[module].triggerModules(); });
    });
    crossroads.addRoute('{page}/{module}/{id}/edit', function (page, module, id) {
        RECORD_ID = id;
        withModule(module, function () { PosnicPro[module].triggerTaxEdit(id); });
    });
    crossroads.addRoute('{page}/{module}/{id}/delete', function (page, module, id) {
        RECORD_ID = id;
        withModule(module, function () { PosnicPro[module].triggerTaxDelete(id); });
    });
    crossroads.routed.add(function (request, data) {
        crossroads.resetState()
    });

    /*
     * SAY WHERE YOU ARE, in the left menu.
     *
     * The highlight was set in exactly one place: a shown.bs.tab handler in
     * settings.js, which fires when somebody CLICKS a pill. So it was right
     * after a click and wrong every other way a page is reached - a refresh, a
     * bookmark, the back button, a Features switch that routes you to the page
     * it configures, or any hasher.setHash() in the code. Land on
     * #/settings/tableorder any of those ways and the menu said nothing at
     * all, which on a settings screen that looks like every other settings
     * screen leaves nothing to tell you which one you are on.
     *
     * Done HERE because this is the one place every route change passes
     * through, whatever caused it. One rule, no list of callers to keep up to
     * date, and nothing to forget when a page is added.
     */
    function markSidebar(hash) {
        var $menu = $('.vertical-menu');
        if (!$menu.length) { return; }

        $menu.find('> li').removeClass('active');
        $menu.find('a.active').removeClass('active');

        /*
         * The longest matching prefix, so a page below a section still lights
         * the section: #/settings/tableorder/tables has no menu entry of its
         * own and belongs under Restaurant.
         */
        var parts = String(hash || '').split('/');
        var group = PosnicPro.reportGroupForRoute(parts[0]);
        var link = group ? $menu.find('#rgrp_' + group.name.toLowerCase() + '_page') : null;
        while (parts.length && !link) {
            var candidate = $menu.find('a[href="#/' + parts.join('/') + '"]').first();
            if (candidate.length) { link = candidate; break; }
            parts.pop();
        }
        if (!link) { return; }

        link.addClass('active');
        link.closest('li').addClass('active');

        /*
         * And open the rail panel it lives in, or the highlight is on a list
         * nobody can see. A refresh resets the rail to its first tab, so
         * without this the marked entry sits inside a hidden pane.
         *
         * The pane is switched, never the hash: settings.js listens for
         * shown.bs.tab and writes the hash back, so driving the tab from a
         * hash change is a loop waiting to happen. That listener is delegated
         * from #settings and this rail is not inside it, but the rule is worth
         * keeping anyway - a route handler that navigates is a route handler
         * that fights the user.
         */
        var pane = link.closest('.tab-pane');
        if (pane.length && !pane.hasClass('active')) {
            var rail = $('.vertical-menu-icon [href="#' + pane.attr('id') + '"]');
            if (rail.length && rail.tab) { rail.tab('show'); }
        }
    }

    function parseHash(newHash, oldHash) {
        previousHash = oldHash;
        currentHash = newHash;
        crossroads.parse(newHash);
        /*
         * After the route, not before. A route may redirect - a Features
         * switch lands on #/settings/modules - and marking first would light
         * the page nobody ended up on.
         */
        try {
            markSidebar(newHash);
        } catch (e) {
            /* A menu that fails to highlight must never stop a page loading. */
            console.warn('[routes] could not mark the sidebar:', e && e.message);
        }
    }

    hasher.initialized.add(parseHash);
    hasher.changed.add(parseHash);
    hasher.init();
    if (!hasher.getHash()) {
        hasher.setHash(DEFAULT_HASH)
    }
    /*
     * A '.page_url' click handler used to live here. It was dead twice over:
     * it bound non-delegated at ready to elements only created later (so it
     * attached to nothing), and its condition contained a non-empty string
     * literal as an || operand, making the else branch unreachable anyway.
     * The .page_url elements are plain hash links; the router handles them.
     */
})
