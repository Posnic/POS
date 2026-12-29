PosnicPro.users = {
    setPasswordEditing: function (enabled) {
        $("#user_change_password").prop("checked", enabled);
        $("#users_password,#users_retype_password").prop("disabled", !enabled).css("cursor", enabled ? "auto" : "not-allowed").val("");
        $("#check_password").val(enabled ? "yes" : "no");
    },
    roleLabel: function (user) {
        var roleId = user.role_id && (user.role_id.$oid || user.role_id);
        var role = (PosnicPro.users.rolesCache || []).find(function (entry) { return String(entry._id || entry.id) === String(roleId); });
        if (user.role_name || role) return user.role_name || role.name;
        if (PosnicPro.authority.installationOwner(user.usertype)) return PosnicPro.i18n.t('lang_owner', 'Owner');
        if (user.usertype === 'admin') return PosnicPro.i18n.t('lang_adminaccess_title', 'Admin');
        if (user.usertype === 'api') return PosnicPro.i18n.t('lang_api_integration', 'API integration');
        return PosnicPro.i18n.t('lang_staff', 'Staff');
    },
    userAction: 'add',
    showAdd: function () {
        var loader = $(".loader-user");
        loader.find(".loadingSpinner:first").remove();
        PosnicPro.HideSideBarModal();
        $(".infobar-settings-sidebar-overlay").css({"background": "transparent", "position": "initial"});
        $(".infobar-settings-sidebar").removeClass("sidebarshow");
        $('#accordionExample').show();
        PosnicPro.showAddModal('users');
        $('.nav-link-active,.tab-pane-active,.dropdown-item').removeClass('active');
        $(".vertical-layout").removeClass("toggle-menu");
        $(".vertical-menu li a").removeClass("active");
        $('#v-pills-manage-tab,.user_new_shortcut').addClass('active');
        $('#v-pills-manage').addClass('show active');
        $('.vertical-menu li a#view_users_page').addClass('active');
        PosnicPro.local.set("register_ids", '');
        var branch_id_set = PosnicPro.local.get('branch_id_set');
        //var branchId = [branch_id_set];
        $('#branchtype').select2('val', [branch_id_set]);
        $('.select2-container .select2-selection--multiple').css('min-height', '55px');
        PosnicPro.users.addUserButton();
        $('#user_reset').show();
        $('.user_edit_reset').hide();
        $('[data-toggle="tooltip"]').on('mouseleave', function () {
            $(this).tooltip('dispose');
        });
//        $("#choose_register").select2({
//            placeholder: "Select Register"
//        });
        if (PosnicPro.users.userAction === 'edit') {
            PosnicPro.users.userClearForm();
        }
        PosnicPro.users.userAction = 'add';
    },
    showEdit: function (id) {
        var loader = $(".loader-user");
        loader.find(".loadingSpinner:first").remove();
        PosnicPro.showEditModal('users');
        $('#v-pills-manage').addClass('show active');
        PosnicPro.users.editUser(id);
        $('#user_reset').hide();
        $('.user_edit_reset').show();
        $('.user_edit_reset').attr("id", id);
        PosnicPro.users.userAction = 'edit';
    },
    showDelete: function (id) {
        PosnicPro.deleteTableRowData(id, 'users');
    },
    /* Deep link #/users/<id>: the list with that employee open in the
       right pane; the full profile sidebar - branch access, activity -
       stays one deliberate click away inside. Recognises its own
       setHash echo. */
    showDetails: function (id) {
        if (PosnicPro.listDoc.activeId('users') === String(id)
            && $('#users_detail_card').is(':visible')) { return; }
        PosnicPro.users.showDataTablePage();
        PosnicPro.users.openDoc(id);
    },
    openDoc: function (id) {
        var esc = function (t) { return $('<span>').text(t == null ? '' : t).html(); };
        var mine = PosnicPro.local.get('userid') === String(id);
        PosnicPro.listDoc.open({ key: 'users', id: id, title: PosnicPro.i18n.t('lang_employee_2', 'Employee') });
        PosnicPro.get('users/' + id, function (response) {
            var d = response && response.data;
            if (response.type !== 'success' || !d) {
                PosnicPro.listDoc.body('users', '<div class="text-danger p-3"><lang class="lang_could_not_open_this_employee">Could not open this employee.</lang></div>');
                return;
            }
            var img = (d.image && d.image !== 'user.svg') ? d.image : 'static/images/default/user.svg';
            var status = d.activate === true
                ? '<span class="badge badge-success-inverse"><lang class="lang_active">Active</lang></span>'
                : '<span class="badge badge-danger-inverse"><lang class="lang_inactive_2">Inactive</lang></span>';
            var branches = $.map(d.branch_access || [], function (b) { return b && b.branch_name; });
            var registers = $.map(d.registers || [], function (r) { return (r && r.register_name) || null; });
            var lastLogin = d.lastLogin || d.last_login;
            PosnicPro.listDoc.title('users', d.username || 'Employee');
            /* super_admin is the shop's root and YOU cannot delete yourself -
               the options simply never show (owner). */
            var canDelete = !PosnicPro.authority.installationOwner(d.usertype) && !mine;
            PosnicPro.listDoc.open({
                key: 'users',
                id: id,
                title: d.username || 'Employee',
                pills: status,
                actions: (mine ? '' : '<button type="button" class="btn btn-sm btn-light" data-module="user" data-access="write" data-toggle="tooltip" title="Edit this employee" data-t-title="lang_edit_this_employee" aria-label="Edit" data-t-aria-label="lang_edit_title"'
                        + ' onclick="hasher.setHash(\'users/' + esc(id) + '/edit\');"><i class="feather icon-edit-2"></i></button>')
                    + (canDelete ? '<button type="button" class="btn btn-sm btn-light" data-module="user" data-access="delete" data-toggle="tooltip" title="Delete this employee" data-t-title="lang_delete_this_employee" aria-label="Delete" data-t-aria-label="lang_delete"'
                        + ' onclick="PosnicPro.listDoc.close(\'users\'); hasher.setHash(\'users/' + esc(id) + '/delete\');"><i class="feather icon-trash-2"></i></button>' : '')
            });
            PosnicPro.ACLForModule('user');
            PosnicPro.listDoc.body('users',
                '<div style="display:flex; gap:20px; align-items:flex-start;">'
                + '<img src="' + esc(img) + '" style="width:84px; height:84px; object-fit:cover; border-radius:50%; flex:0 0 84px; border:1px solid var(--theme-border-color, #e3e7ee);" alt="">'
                + '<div style="flex:1 1 auto; min-width:0;">'
                + '<div class="s-doc-stats" id="u_doc_stats">'
                + '<div class="s-stat"><div class="s-stat-value">' + esc(PosnicPro.users.roleLabel(d)) + '</div><div class="s-stat-label"><lang class="lang_role">Role</lang></div></div>'
                + '</div>'
                + '</div></div>'
                + PosnicPro.listDoc.grid([
                    { label: PosnicPro.i18n.t('lang_contact', 'Contact'), lines: [
                        d.email ? '<div><a href="mailto:' + esc(d.email) + '">' + esc(d.email) + '</a></div>' : '<div class="q-muted"><lang class="lang_no_email_on_record">No email on record</lang></div>',
                        (d.firstname || d.lastname) ? '<div class="q-muted">' + esc([d.firstname, d.lastname].filter(Boolean).join(' ')) + '</div>' : ''
                    ] },
                    { label: PosnicPro.i18n.t('lang_access', 'Access'), lines: [
                        branches.length ? '<div>' + esc(branches.join(', ')) + '</div>' : '<div class="q-muted"><lang class="lang_no_branch_access">No branch access</lang></div>',
                        registers.length ? '<div class="q-muted">Registers: ' + esc(registers.join(', ')) + '</div>'
                            : '<div class="q-muted"><lang class="lang_all_registers_of_the_branch">All registers of the branch</lang></div>'
                    ] },
                    { label: PosnicPro.i18n.t('lang_on_record', 'On record'), lines: [
                        d.created_date ? '<div class="q-muted">Added ' + esc(PosnicPro.convertDate(d.created_date)) + '</div>' : '',
                        lastLogin ? '<div class="q-muted">Last login ' + esc(PosnicPro.convertDate(lastLogin)) + '</div>' : ''
                    ] }
                ])
                + PosnicPro.users._permsBlock(d)
                + '<div class="q-label" style="margin-top:18px;"><lang class="lang_recent_sales">Recent sales</lang></div>'
                + '<div id="u_doc_sales" class="q-muted" style="font-size:13px;"><lang class="lang_loading_4">Loading ...</lang></div>'
                + '<div class="q-label" style="margin-top:18px;"><lang class="lang_login_history">Login history</lang></div>'
                + '<div id="u_doc_logins" class="q-muted" style="font-size:13px;"><lang class="lang_loading_4">Loading ...</lang></div>');
            PosnicPro.users.loadRecentSales(id);
            PosnicPro.users.loadLoginHistory(id);
        }, function () {
            PosnicPro.listDoc.body('users', '<div class="text-danger p-3"><lang class="lang_could_not_open_this_employee">Could not open this employee.</lang></div>');
        });
    },
    /* What this employee may DO, read from the same access matrix the
       server enforces - module by module, then the till authority. */
    _permsBlock: function (d) {
        var esc = function (t) { return $('<span>').text(t == null ? '' : t).html(); };
        var access = d.access || {};
        var MODULES = ['dashboard', 'sales', 'receiving', 'customer', 'supplier',
            'category', 'item', 'expense', 'branch', 'report', 'user'];
        var chips = [];
        MODULES.forEach(function (m) {
            var mod = access[m] || {};
            var letters = [mod.read === true ? 'R' : null, mod.write === true ? 'W' : null,
                mod.delete === true ? 'D' : null].filter(Boolean).join('\u00b7');
            if (letters) {
                chips.push('<span class="badge badge-secondary-inverse mr-1" style="text-transform:capitalize;">'
                    + esc(m) + ' ' + letters + '</span>');
            }
        });
        var pos = access.pos || {};
        var tillCount = Object.keys(pos).filter(function (k) { return pos[k] === true; }).length;
        return '<div class="q-label" style="margin-top:18px;"><lang class="lang_permissions">Permissions</lang></div>'
            + '<div style="font-size:13px; line-height:2;">'
            + (chips.length ? chips.join(' ') : '<span class="q-muted"><lang class="lang_no_module_access_granted">No module access granted</lang></span>')
            + (tillCount ? '<div class="q-muted" style="font-size:12px;">' + tillCount + ' till action' + (tillCount === 1 ? '' : 's') + ' without a manager</div>' : '')
            + '</div>';
    },
    /* The last sign-ins, straight from the staff activity report door -
       when, from which outlet, on what device. */
    loadLoginHistory: function (id) {
        var esc = function (t) { return $('<span>').text(t == null ? '' : t).html(); };
        var fmt = function (dt) {
            return (dt.getMonth() + 1) + '/' + dt.getDate() + '/' + dt.getFullYear();
        };
        var to = new Date();
        var from = new Date();
        from.setDate(from.getDate() - 90);
        PosnicPro.get({
            url: 'users/userstatusReportTable',
            data: {
                page: 1, limit: 5,
                starting_date: fmt(from), ending_date: fmt(to),
                branch: [PosnicPro.local.get('branch_id_set')],
                field_input: id
            }
        }, function (response) {
            var list = (response && response.data && response.data.list) || [];
            if (!list.length) {
                $('#u_doc_logins').html(PosnicPro.i18n.t('lang_no_sign_ins_in_the_last_90_days', 'No sign-ins in the last 90 days.'));
                return;
            }
            var rows = list.map(function (r) {
                var device = [r.device, r.os, r.browser].filter(Boolean).join(' \u00b7 ');
                return '<tr>'
                    + '<td>' + esc(r.string_date ? PosnicPro.convertDate(r.string_date) : '') + '</td>'
                    + '<td>' + esc(r.branch_name || '-') + '</td>'
                    + '<td class="q-muted">' + esc(device || '-') + '</td>'
                    + '<td class="q-muted">' + esc(r.ip || '-') + '</td>'
                    + '</tr>';
            }).join('');
            $('#u_doc_logins').removeClass('q-muted').html(
                '<table class="q-items s-doc-purchases-table"><thead><tr>'
                + '<th><lang class="lang_signed_in">Signed in</lang></th><th><lang class="lang_outlet">Outlet</lang></th><th><lang class="lang_device">Device</lang></th><th><lang class="lang_ip">IP</lang></th>'
                + '</tr></thead><tbody>' + rows + '</tbody></table>');
        }, function () {
            $('#u_doc_logins').html(PosnicPro.i18n.t('lang_login_history_unavailable', 'Login history unavailable.'));
        });
    },
    loadRecentSales: function (id) {
        var esc = function (t) { return $('<span>').text(t == null ? '' : t).html(); };
        var cur = PosnicPro.local.get('currencySign');
        PosnicPro.get({
            url: 'sales/userSalesDetails',
            data: { page: 1, limit: 5, user_id: id, branch: [PosnicPro.local.get('branch_id_set')] }
        }, function (response) {
            var t = response && response.data && response.data.table && response.data.table.data;
            var list = (t && t.list) || [];
            var total = (t && Number(t.total)) || 0;
            if (!list.length) {
                $('#u_doc_sales').html(PosnicPro.i18n.t('lang_no_sales_rung_up_yet', 'No sales rung up yet.'));
                return;
            }
            var totals = new Map();
            var rows = list.map(function (r) {
                var digits = Number.isInteger(r.currencyDigits) && r.currencyDigits >= 0 && r.currencyDigits <= 4 ? r.currencyDigits : 2;
                var code = typeof r.currencyCode === 'string' && /^[A-Z]{3}$/.test(r.currencyCode) ? r.currencyCode : '';
                var label = code || cur;
                var amount = Number(r.items_total) || 0;
                var subtotal = totals.get(code) || { label: label, value: 0, digits: digits };
                subtotal.value += amount;
                subtotal.digits = Math.max(subtotal.digits, digits);
                totals.set(code, subtotal);
                var saleId = r._id && r._id.$oid ? r._id.$oid : r._id;
                return '<tr class="u-doc-sale-row" data-id="' + esc(saleId) + '" style="cursor:pointer;">'
                    + '<td>' + esc(r.sales_id) + '</td>'
                    + '<td class="q-muted">' + esc(r.string_date ? PosnicPro.convertDate(r.string_date) : '') + '</td>'
                    + '<td>' + esc(r.sale_process || 'Add') + '</td>'
                    + '<td class="text-right">' + esc(label) + '&nbsp;' + amount.toFixed(digits) + '</td>'
                    + '</tr>';
            }).join('');
            $('#u_doc_stats').append(
                '<div class="s-stat"><div class="s-stat-value">' + total + '</div>'
                + '<div class="s-stat-label">' + (total === 1 ? PosnicPro.i18n.t('lang_newsale_title', 'Sale') : PosnicPro.i18n.t('lang_rgrp_sales', 'Sales')) + '</div></div>'
                + '<div class="s-stat"><div class="s-stat-value">' + Array.from(totals.values()).map(function (sum) { return '<div>' + esc(sum.label) + '&nbsp;' + sum.value.toFixed(sum.digits) + '</div>'; }).join('') + '</div>'
                + '<div class="s-stat-label">Rung up' + (total > list.length ? ' (last ' + list.length + ')' : '') + '</div></div>');
            $('#u_doc_sales').removeClass('q-muted').html(
                '<table class="q-items s-doc-purchases-table"><thead><tr>'
                + '<th><lang class="lang_bill">Bill #</lang></th><th><lang class="lang_date_title">Date</lang></th><th><lang class="lang_process_title">Process</lang></th><th class="text-right"><lang class="lang_total_title">Total</lang></th>'
                + '</tr></thead><tbody>' + rows + '</tbody></table>');
        }, function () {
            $('#u_doc_sales').html(PosnicPro.i18n.t('lang_sales_history_unavailable', 'Sales history unavailable.'));
        });
    },
    /* The name the OLD table machinery answered to - save flows and the
       shared clearListFilters/refresh doors still call it. */
    usersTable: function () {
        PosnicPro.users.loadList(1);
    },
    _page: 1,
    PAGE_SIZE: 25,
    _lastRows: [],
    mountFilters: function (force) {
        if (!$('#users_filter_panel').length) { return; }
        if (!force && $('#users_filter_panel').data('mounted')) { return; }
        $('#users_filter_panel').data('mounted', true);
        var canSeeEmail = ['owner', 'super_admin'].includes(PosnicPro.local.get('usertype'));
        PosnicPro.listFilter.mount({
            key: 'users',
            rows: '#users_list_rows',
            onRefresh: function () { return PosnicPro.users.loadList(); },
            container: '#users_filter_panel',
            showTotal: true,
            button: '#users_filter_btn',
            dateField: PosnicPro.i18n.t('lang_created_date', 'Created date'),
            searchPlaceholder: canSeeEmail ? PosnicPro.i18n.t('lang_search_employee_records', 'Search employees by name or email') : 'Search employees by name',
            searchFields: [
                { value: 'all', label: PosnicPro.i18n.t('lang_all_fields', 'All fields') },
                { value: 'username', label: PosnicPro.i18n.t('lang_name_title', 'Name') },
                { value: 'email', label: PosnicPro.i18n.t('lang_email_title', 'Email') }
            ].filter(function (field) { return canSeeEmail || field.value !== 'email'; }),
            onChange: function () { PosnicPro.users.loadList(1); }
        });
    },
    loadList: function (page) {
        PosnicPro.users.mountFilters();
        var self = PosnicPro.users;
        if (page) { self._page = page; }
        var state = PosnicPro.listFilter.state('users');
        var filters = {
            term: PosnicPro.listFilter._applied(state) || '',
            field: state.field || 'all',
            exact: !!state.exact,
            from: state.from ? state.from.toISOString() : undefined,
            to: state.to ? state.to.toISOString() : undefined,
            id: state.pickedId && state._picked ? state.pickedId : undefined
        };
        var esc = function (t) { return $('<span>').text(t == null ? '' : t).html(); };
        PosnicPro.listFilter.request('users', {
            url: 'users',
            data: { page: self._page, limit: self.PAGE_SIZE, filters: JSON.stringify(filters) }
        }, function (response) {
            var data = (response && response.data) || {};
            var list = data.list || [];
            self._lastRows = list;
            $('#users_filter_panel .lf-result-total strong').text(Number(data.total) || list.length);
            if (!list.length) {
                var filtered = PosnicPro.listFilter.activeCount('users') > 0;
                $('#users_list_rows').html('<div class="text-center text-muted p-t-20 p-b-20">'
                    + (filtered ? PosnicPro.i18n.t('lang_no_employees_match_this_filter', 'No employees match this filter.') : PosnicPro.i18n.t('lang_no_employees_yet_press_new_to_add_the_firs', 'No employees yet - press New to add the first.')) + '</div>');
                $('#users_list_paging').html('');
                return;
            }
            var html = '<div class="table-responsive"><table class="table table-borderless">'
                + '<thead><tr><th style="width:44px;"></th><th><lang class="lang_name_title">Name</lang></th><th class="us-col-email"><lang class="lang_email_title">Email</lang></th>'
                + '<th class="text-center"><lang class="lang_role">Role</lang></th><th class="text-center"><lang class="lang_userstatus">Status</lang></th></tr></thead><tbody>';
            list.forEach(function (r) {
                var img = (r.image && r.image !== 'user.svg') ? r.image : 'static/images/default/user.svg';
                var roleClass = PosnicPro.authority.installationOwner(r.usertype) ? 'badge badge-success-inverse'
                    : r.usertype === 'admin' ? 'badge badge-primary-inverse' : 'badge badge-info-inverse';
                var status = r.activate === true
                    ? '<span class="badge badge-success-inverse"><lang class="lang_active">Active</lang></span>'
                    : '<span class="badge badge-danger-inverse"><lang class="lang_inactive_2">Inactive</lang></span>';
                html += '<tr class="md-row users-row highlight-select'
                    + (PosnicPro.listDoc.activeId('users') === String(r._id) ? ' is-active' : '') + '" data-id="' + esc(r._id) + '" style="cursor:pointer;">'
                    + '<td><img loading="lazy" decoding="async" src="' + esc(img) + '" style="width:32px; height:32px; object-fit:cover; border-radius:50%;" alt=""></td>'
                    + '<td>' + esc(r.username) + '</td>'
                    + '<td class="us-col-email q-muted">' + esc(r.email || '-') + '</td>'
                    + '<td class="text-center"><span class="' + roleClass + '">' + esc(PosnicPro.users.roleLabel(r)) + '</span></td>'
                    + '<td class="text-center">' + status + '</td>'
                    + '</tr>';
            });
            html += '</tbody></table></div>';
            $('#users_list_rows').html(html);
            PosnicPro.ACLForModule('user');
            self.renderPager(Number(data.total) || list.length);
        }, function () {
            $('#users_filter_panel .lf-result-total strong').empty();
            $('#users_list_rows').html('<div class="text-center text-muted p-t-20 p-b-20"><lang class="lang_could_not_load_employees_try_again">Could not load employees - try again.</lang></div>');
        });
    },
    renderPager: function (total) {
        var self = PosnicPro.users;
        var p = self._page, size = self.PAGE_SIZE;
        var pages = Math.ceil(total / size) || 1;
        var btn = function (to, text, off, cls) {
            return '<button type="button" class="btn btn-sm ' + (cls || 'btn-secondary-rgba') + ' q-pg-btn"' + (off ? ' disabled' : '')
                + ' onclick="PosnicPro.users.goPage(' + to + ');">' + text + '</button>';
        };
        var html = '';
        if (pages > 1) {
            html += btn(p - 1, '&laquo;', p <= 1);
            var end = Math.min(pages, Math.max(1, p - 2) + 4);
            var start = Math.max(1, end - 4);
            for (var n = start; n <= end; n++) {
                html += '<span class="q-pg-num">' + btn(n, n, false, n === p ? 'btn-primary-rgba' : 'btn-secondary-rgba') + '</span>';
            }
        }
        if (pages > 1) html += '<span class="q-pg-count">Page ' + p + ' of ' + pages + '</span>';
        if (pages > 1) { html += btn(p + 1, '&raquo;', p >= pages); }
        $('#users_list_paging').html(html);
    },
    goPage: function (n) {
        if (!n || n < 1) { return; }
        PosnicPro.users._page = n;
        PosnicPro.users.loadList();
    },
    exportCsv: function () {
        var rows = [['Name', 'Email', 'Role', 'Status']];
        (PosnicPro.users._lastRows || []).forEach(function (r) {
            rows.push([r.username, r.email || '', r.usertype || '', r.activate === true ? 'Active' : 'Inactive']);
        });
        var csv = rows.map(function (r) {
            return r.map(function (c) { return '"' + String(c == null ? '' : c).replace(/"/g, '""') + '"'; }).join(',');
        }).join('\n');
        var blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'employees.csv';
        a.click();
        URL.revokeObjectURL(a.href);
    },
    showDataTablePage: function () {
        PosnicPro.HideSideBarModal();
        $('.page_loader,#osk-container').hide();
        $('.nav-link-active,.tab-pane-active,.dropdown-item').removeClass('active');
        $('.vertical-menu li a').removeClass('active');
        $('.page-title-box,#users').show();
        $('#v-pills-manage-tab').addClass('active');
        $('#v-pills-manage').addClass('show active');
        $('.dashboard_img_menu').hide();
        $('#image_sidebar_user').show();
        PosnicPro.users.loadList(1);
    },
    //This Users Function Used To Add & Edit
    user: function () {
        if ($('#user_role_id').prop('disabled') && !$('#apiUser').prop('checked')) {
            PosnicPro.users.showPermissionError(PosnicPro.i18n.t('lang_could_not_load_roles', 'Could not load roles.'));
            return;
        }
        var loader = $(".loader-user");
        $("<div class='loadingSpinner'></div>").appendTo(loader);
        PosnicPro.action = 'add';
        var method = 'POST';
        var url = 'users';
        if ($('#logo_user').val() === '') {
            $('#logo_user').val('user.svg');
        }
        if ($('#users_id').val() !== '') {
            PosnicPro.action = 'edit';
            method = 'PUT';
            url += '/' + $('#users_id').val();
            if ($('#image_upload_file_user').val() === 'user.svg') {
                $('#logo_user').val($('#get_user_image_value').val());
            } else {
                $('#logo_user').val($('#image_upload_file_user').val());
            }
        }
        var appkey = $("#users_api").val();
        var key = {
            app_key: appkey
        };
        var selectBranch = $("#branchtype").select2('data');
        var branchData = [];
        $(selectBranch).each(function (index) {
            var branch_id = selectBranch[index].id;
            var branch_name = selectBranch[index].text;
            var option = selectBranch[index].element;
            var branch_image = (option && option.getAttribute('data-logo')) || 'store.png';
            branchData.push({branch_id: branch_id, branch_name: branch_name, branch_image: branch_image});
        });
        var branchType = {
            branch_data: branchData
        };
        // Registers this user may operate (empty = all of the branch's
        // registers). Sent as explicit {register_id, register_name} pairs.
        var registerData = [];
        if ($('#choose_register').length) {
            $($("#choose_register").select2('data') || []).each(function (index, r) {
                registerData.push({ register_id: r.id, register_name: r.text });
            });
        }
        var registerType = { registers: registerData };
        var formData = PosnicPro.getFormData($('.user_add'));
        // The Till/POS actions matrix travels as an explicit object. With a role
        // selected the server resolves pos from the role and ignores this; for
        // "Custom" users it becomes their access.pos, so till gating never
        // depends on an absent (fail-open) pos object.
        var posType = $('#pos_actions_row').length ? { pos: PosnicPro.users.collectPosForm() } : {};
        var params = {
            method: method,
            url: url,
            data: JSON.stringify(Object.assign(formData, branchType, key, registerType, posType))
        };
        PosnicPro.request(params, function (response) {
            if (response.type === 'success') {
                PosnicPro.alert(response.type, response.message);
                PosnicPro.users.userClearForm();
                loader.find(".loadingSpinner:first").remove();
                $('#show_last_created_user').show();
                var path = '#/users/' + response.data;
                $('#last_created_user').attr('href', path);
                /* ONE reload, not two (saves patch): navigating to #/users
                   loads the table through the route; the direct call is only
                   for saves that stay on the list. */
                if (PosnicPro.action === 'edit') {
                    $(".infobar-settings-sidebar-overlay").css({"background": "transparent", "position": "initial"});
                    $("#infobar-settings-sidebar-users").removeClass("sidebarshow");
                    if (window.location.hash === '#/users') {
                        PosnicPro.users.usersTable('users');
                    } else {
                        hasher.setHash('users');
                    }
                } else {
                    PosnicPro.users.usersTable('users');
                }
            } else {
                PosnicPro.alert(response.type, response.message);
            }
        }, function (xhr) {
            var response = jQuery.parseJSON(xhr.responseText);
            PosnicPro.alert(response.type, response.message);
        });
        return false;
    },
    /*view user details*/
    viewUser: function (id) {
        /*Condition To refresh checkbox*/
        $("input[name='user_admin_chk[]']:checkbox").removeAttr('checked');
        /*condition close*/
        var loader = $(".loader-view-user");
        $("<div class='loadingSpinner'></div>").appendTo(loader);
        PosnicPro.get('users/' + id, function (response) {
            if (response.type === 'success') {
                PosnicPro.users.viewUserData(response);
                PosnicPro.record_id = id;
                loader.find(".loadingSpinner:first").remove();
            } else {
                PosnicPro.alert(response.type, response.message);
            }
        }, function (xhr) {
            var response = jQuery.parseJSON(xhr.responseText);
            PosnicPro.alert(response.type, response.message);
        });
    },
    viewUserData: function (response) {
        $('#v-pills-manage').addClass('show active');
        $('.hide-username').show();
        $(".infobar-settings-sidebar-overlay").css({"background": "rgba(0,0,0,0.4)", "position": "fixed"});
        $("#infobar-settings-sidebar-users-details").addClass("sidebarview");
        $("#user-detail-tab").addClass("active");
        $("#user-sale-tab").removeClass("active");
        $("#user_detail").addClass("active show");
        $("#user_sale").removeClass("active show");
        var data = response.data;
        var branchAccess = [];
        var image_path = (data.image !== "user.svg") ? data.image : 'static/images/default/' + data.image;
        $('.userimageview').attr('src', image_path);
        $('.userimageview').attr('id', data.image);
        $('.userimageview').attr('onClick', 'PosnicPro.viewImage(this.id,\'user\')');
        for (var i = 0; i < data.branch_access.length; i++) {
            branchAccess.push(data.branch_access[i].branch_name);
        }
        var branchAccessText = (branchAccess.length === 0) ? 'No Branch Found' : branchAccess;
        // Linked registers (empty = all of the branch's registers).
        var regNames = $.map(data.registers || [], function (r) {
            return (r && r.register_name) || null;
        }).join(', ');
        $('#user_view_register_name').text(regNames || 'All registers');
        $.each(data, function (key, val) {
            if (val === '') {
                $('#user_view_' + key).text('');
            } else {
                $('.text-change-user').text('email');
                $('#user_view_' + key).text(val);
            }
        });
        if (data.usertype === 'api') {
            $('.text-change-user').text('apikey');
            $('#user_view_email').text(PosnicPro.i18n.t('lang_hidden_for_security', 'Hidden for security'));
            $('.hide-username').hide();
        }
        if (data.activate === true) {
            $('#user-access').removeClass('badge-danger').addClass('badge-success');
            $('#user-view-access').removeClass('fa-times').addClass('fa-check');
            $('#text-change-access-user').html(PosnicPro.i18n.t('lang_active', 'Active'));
        } else {
            $('#user-access').removeClass('badge-success').addClass('badge-danger');
            $('#user-view-access').removeClass('fa-check').addClass('fa-times');
            $('#text-change-access-user').html(PosnicPro.i18n.t('lang_inactive', 'InActive'));
        }
        $('#user_branch_type').text(branchAccessText);
        var registerAccess = [];
        if (data.registers !== null && data.registers.length > 0) {
            for (var i = 0; i < data.registers.length; i++) {
                registerAccess.push(data.registers[i].register_name);
            }
            var registerAccessText = registerAccess;
        } else {
            var registerAccessText = 'No Register Found';
        }
        $('#user_view_register_name').text(registerAccessText);
        var updateCreateDate = PosnicPro.convertDate(data.created_date);
        $('#user_view_created_date').text(updateCreateDate);
        var updateUpdateDate = PosnicPro.convertDate(data.updated_date);
        $('#user_view_updated_date').text(updateUpdateDate);
        $.each(data.access, function (page, val) {
            $.each(val, function (mode, access) {
                if (access === true) {
                    $('#user_' + page + '_' + mode + '_access').removeClass('badge-danger').addClass('badge-success');
                    $('#user_' + page + '_' + mode + '_chk').removeClass('fa-times').addClass('fa-check');
                } else {
                    $('#user_' + page + '_' + mode + '_access').addClass('badge-danger').removeClass('badge-success');
                    $('#user_' + page + '_' + mode + '_chk').addClass('fa-times').removeClass('fa-check');
                }
            });
        });
    },
    /*Edit user details*/
    editUser: function (id) {
        /*Condition To refresh checkbox*/
        $('#user_value_check').val('');
        // The RFID + wage controls apply to an existing user (edit mode). The
        // manager-PIN row shows only once we know the user can approve
        // (updatePinRowVisibility, after details load).
        $('#rfid_row, #wage_row').show();
        $('#manager_pin_row').hide();
        $('#user_manager_pin, #user_rfid_uid').val('');
        var loader = $(".loader-user");
        $("<div class='loadingSpinner'></div>").appendTo(loader);
        $('.onoffswitch-checkbox').removeAttr('checked');
        $('.update-button').attr('disabled', 'disabled').removeClass('btn-outline-success');
        /*condition close*/
        if ($('#update').is(":visible") !== 'true') {
            $('#update').show();
        }
        $(".infobar-settings-sidebar-overlay").css({"background": "rgba(0,0,0,0.4)", "position": "fixed"});
        $("#infobar-settings-sidebar-users").addClass("sidebarshow");
        $('.user-image-label-title').html('<i class="feather icon-edit-2 mr-2"></i>Edit Image');
        var params = {
            url: 'users/getUserDetails',
            data: {
                id: id
            }
        };
        PosnicPro.get(params, function (response) {
            loader.find(".loadingSpinner:first").remove();
            if (response.type === 'success') {
                $('#user_button_title,#submit_user_img').text(PosnicPro.i18n.t('lang_refresh_title', 'Update'));
                $("#check_password").val('no');
                $('#users_new').modal('show');
                $('#admin_table').show();
                data = response.data;
                PosnicPro.record_id = id;
                $('#users_id').val(PosnicPro.record_id);
                $('#users_name').val(data.username);
                $('#users_firstname').val(data.firstname);
                $('#users_lastname').val(data.lastname);
                $('#users_email').val(data.email);
                $('#user_hourly_rate').val(data.hourly_rate || '');
                $('#targets_row').show();
                var st = data.sales_target || {};
                $('#user_target_daily').val(st.daily === null || st.daily === undefined ? '' : st.daily);
                $('#user_target_weekly').val(st.weekly === null || st.weekly === undefined ? '' : st.weekly);
                $('#user_target_monthly').val(st.monthly === null || st.monthly === undefined ? '' : st.monthly);
                $("#user_password_change_row").prop("hidden", data.usertype === "api");
                PosnicPro.users.setPasswordEditing(false);
                $('#usertype').val(data.usertype);
                $('#hide_show_user_type').hide();
                $('#accordionExample').show();
                if (PosnicPro.authority.installationOwner(data.usertype)) {
                    $('#accordionExample').hide();
                    $('.icon-help-circle').show();
                } else {
                    $('.icon-help-circle').hide();
                }
                if (data.usertype === 'api') {
                    $('#app_name').val(data.username);
                    $('#users_api').val('').attr('placeholder', PosnicPro.i18n.t('lang_leave_blank_to_keep_the_existing_api_key', 'Leave blank to keep the existing API key'));
                    $('.hide_show_user_api').show();
                    $('.hide_show_user_password').hide();
                    // Don't set apiMethod radio here - it will trigger apiMethodAccess() which clears checkboxes
                    // We'll set it after populating access permissions
                    $('.adminAccessLabel').hide();
                    $('.apiAccessLabel').show();
                } else {
                    $('.hide_show_user_api').hide();
                    $('.hide_show_user_password').show();
                    $('#defaultMethod').prop('checked', true);
                    $('.adminAccessLabel').show();
                    $('.apiAccessLabel').hide();
                }

                var branchOption = [];
                $.each(data.branch_access, function (key, val) {
                    branchOption.push(val.branch_id.$oid);
                });
                $('#branchtype').select2('val', [branchOption]);
                //PosnicPro.getBranchRegisterList(branchOption);

                var registerOption = [];
                $.each(data.registers, function (key, val) {
                    var rid = val && val.register_id;
                    registerOption.push((rid && rid.$oid) || rid);
                });
                PosnicPro.local.set("register_ids", [registerOption]);
                // Fill the Choose Register options from the user's branches and
                // preselect their linked registers.
                PosnicPro.users.loadRegisterOptions(registerOption);
                if (data.activate === true) {
                    $('#ActiveMethod').prop('checked', true);
                    $('#InActiveMethod').prop('checked', false);
                } else {
                    $('#InActiveMethod').prop('checked', true);
                    $('#ActiveMethod').prop('checked', false);
                }
                // Populate access permissions BEFORE setting user type to prevent onclick from clearing them
                $.each(data.access, function (page, val) {
                    $.each(val, function (mode, access) {
                        if (access === true) {
                            $('#' + page + '_' + mode).prop('checked', true);
                            $('#' + page + '_' + mode).next('label').addClass('badge-success-inverse').removeClass('badge-danger-inverse');
                            if ($('.write-selectall,.delete-selectall').is(':checked')) {
                                var el = $('.write-selectall,.delete-selectall');
                                for (var i = 0; i < el.length; i++) {
                                    if ($(el[i]).is(":checked")) {
                                        var module = $(el[i]).data("id");
                                        $('#' + module + '_read').prop('checked', true).css({"cursor": "not-allowed", "pointer-events": "none"});
                                    }
                                }
                            }
                        } else {
                            $('#' + page + '_' + mode).prop('checked', false);
                            $('#' + page + '_' + mode).next('label').addClass('badge-danger-inverse').removeClass('badge-success-inverse');
                            $('#' + page + '_read').css({"cursor": "pointer", "pointer-events": "auto"});
                        }
                    });
                });
                
                // Show the user's current till permissions; if a role is
                // assigned, renderRoleOptions re-fills and locks them from the
                // role in a moment.
                PosnicPro.users.fillPosForm((data.access && data.access.pos) || {}, false);
                PosnicPro.users.updatePinRowVisibility();

                // Reflect the user's assigned role (if any) in the dropdown +
                // matrix; "Custom" (no role) leaves the boxes editable as before.
                PosnicPro.users.renderRoleOptions(data.role_id || '');

                // Update select-all checkboxes based on individual checkboxes
                var allReadChecked = $('.read-selectall:not(.read-selectall-only)').length === $('.read-selectall:not(.read-selectall-only):checked').length;
                var allWriteChecked = $('.write-selectall:not(.write-selectall_only)').length === $('.write-selectall:not(.write-selectall_only):checked').length;
                var allDeleteChecked = $('.delete-selectall:not(.delete-selectall_only)').length === $('.delete-selectall:not(.delete-selectall_only):checked').length;
                
                $('#all_read').prop('checked', allReadChecked);
                $('#all_write').prop('checked', allWriteChecked);
                $('#all_delete').prop('checked', allDeleteChecked);
                
                // Set user type radio buttons AFTER populating access permissions
                if (PosnicPro.authority.admin(data.usertype)) {
                    $('.adminAccessLabel').show();
                    $('#adminUser').prop('checked', true);
                    $('#normalUser,#apiUser').prop('checked', false);
                    $('.apiAccessLabel,#select_all_checkbox').hide();
                } else if (data.usertype === 'api') {
                    $('.apiAccessLabel,#select_all_checkbox').show();
                    $('#apiUser').prop('checked', true);
                    $('#normalUser').prop('checked', false);
                    $('.adminAccessLabel').hide();
                    // Set flag to prevent apiMethodAccess from clearing checkboxes
                    PosnicPro.users._isEditingUser = true;
                    $('#apiMethod').prop('checked', true);
                    PosnicPro.users._isEditingUser = false;
                } else {
                    $('.adminAccessLabel,#select_all_checkbox').show();
                    $('#normalUser').prop('checked', true);
                    $('#adminUser,#apiUser').prop('checked', false);
                    $('.apiAccessLabel').hide();
                }
                $('#user_title').text(PosnicPro.i18n.t('lang_action_edit', 'Edit'));
                $('#image_upload_file_user').val(data.image);
                $('#get_user_image_value').val(data.image);
                $('#logo_user').val(data.image);
                $('#register_select_id').val(data.register_id);
                $('#register_select_name').val(data.register_name);
                var image_path = (data.image !== "user.svg") ? data.image : 'static/images/default/' + data.image;
                $('#user_image_upload').attr('src', image_path);
            } else {
                PosnicPro.alert(response.type, response.message);
            }
        }, function (xhr) {
            var response = jQuery.parseJSON(xhr.responseText);
            PosnicPro.alert(response.type, response.message);
        });
    },
    resetEditButton: function (id) {
        PosnicPro.users.editUser(id);
    },
    rolesCache: [],
    _escRole: function (s) {
        return String(s == null ? '' : s).replace(/[&<>"]/g, function (m) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m];
        });
    },
    // Load the register options for the currently selected branches into
    // #choose_register (union across branches, deduped), preselecting the
    // user's linked registers. Empty selection = no restriction (all).
    loadRegisterOptions: function (preselect) {
        var $sel = $('#choose_register');
        if (!$sel.length) { return; }
        if (!$sel.data('select2')) {
            $sel.select2({ placeholder: PosnicPro.i18n.t('lang_select_register', 'Select Register'), width: '100%' });
        }
        var branches = $('#branchtype').select2('data') || [];
        var ids = $.map(branches, function (b) { return b.id; });
        $sel.empty();
        if (!ids.length) { $sel.trigger('change'); return; }
        var pending = ids.length;
        var seen = {};
        var finish = function () {
            if (--pending === 0) {
                $sel.val(preselect && preselect.length ? preselect : null).trigger('change');
            }
        };
        ids.forEach(function (branchId) {
            PosnicPro.get({
                url: 'branches/userRegisterBranchSelect',
                data: { id: branchId }
            }, function (res) {
                var rows = (res && res.data && res.data.register_data) || [];
                rows.forEach(function (r) {
                    if (!r.register_id || seen[r.register_id]) { return; }
                    seen[r.register_id] = true;
                    $sel.append('<option value="' + r.register_id + '">'
                        + PosnicPro.users._escRole(r.register_name || '') + '</option>');
                });
                finish();
            }, finish);
        });
    },
    // Load the tenant's roles into #user_role_id (GET /roles auto-seeds the
    // defaults), preselect one, and reflect it on the ACL matrix.
    renderRoleOptions: function (preselectId, newEmployee) {
        if (!$('#user_role_id').length) { return; }
        // getUserDetails returns ObjectIds in EJSON form ({$oid: '...'}); an
        // object never matches an <option> value, which showed an assigned role
        // as unset (and a save in that state would null the role out).
        if (preselectId && preselectId.$oid) { preselectId = preselectId.$oid; }
        var users = PosnicPro.users;
        var request = users.roleRequest = {};
        var select = $('#user_role_id').val('').prop('disabled', true).attr('aria-busy', 'true');
        var failed = function () {
            if (users.roleRequest !== request) return;
            select.removeAttr('aria-busy');
            users.showPermissionError(PosnicPro.i18n.t('lang_could_not_load_roles', 'Could not load roles.'));
        };
        PosnicPro.get('roles', function (res) {
            if (users.roleRequest !== request || select[0] !== $('#user_role_id')[0]) return;
            var roles = (res && res.data) || [];
            if (!Array.isArray(roles)) { roles = []; }
            roles = roles.filter(Boolean).map(function (r) {
                return Object.assign({}, r, { _id: (r._id && r._id.$oid) || r._id || r.id });
            });
            PosnicPro.users.rolesCache = roles;
            var $sel = $('#user_role_id');
            $sel.find('option').not('[value=""]').remove();
            roles.forEach(function (r) {
                $sel.append(new Option(r.name, r._id || r.id));
            });
            if (newEmployee) {
                var cashier = roles.filter(function (r) {
                    return r.is_system === true && r.key === 'cashier' && r.access && r.pos &&
                        r.pos.discount_apply === false && r.pos.price_override === false && (r._id || r.id);
                });
                if (cashier.length !== 1) {
                    // A missing preset must never turn into a silently submitted Custom employee.
                    return failed();
                }
                preselectId = cashier[0]._id || cashier[0].id;
                $('#normalUser').prop('checked', true);
            }
            $sel.val(preselectId || '');
            if (preselectId && !$sel.val()) return failed();
            $sel.prop('disabled', false).removeAttr('aria-busy');
            PosnicPro.users.applyRoleToForm($sel.val());
        }, failed);
    },
    // The granular till permissions shown on the user form. Mirrors
    // POS_PERMISSIONS in api/src/constants/roles.constants.js.
    POS_ACTION_KEYS: ['discount_apply', 'discount_approve_remote', 'price_override', 'void_line', 'void_sale', 'refund',
        'reprint_receipt', 'no_sale_open_drawer', 'register_open', 'register_close',
        'cash_in_out', 'cash_drop', 'quick_sale'],
    // Fill the Till/POS Actions section from a pos object; locked = driven by a
    // role (read-only), unlocked = Custom (editable).
    fillPosForm: function (pos, locked) {
        if (!$('#pos_actions_row').length) { return; }
        pos = (pos && typeof pos === 'object') ? pos : {};
        PosnicPro.users.POS_ACTION_KEYS.forEach(function (k) {
            $('#pos_' + k).prop('checked', pos[k] === true);
        });
        $('#pos_discount_max_percent').val(pos.discount_max_percent != null ? pos.discount_max_percent : 0);
        $('#pos_refund_max_amount').val(pos.refund_max_amount != null ? pos.refund_max_amount : 0);
        $('.pos-action-box, #pos_discount_max_percent, #pos_refund_max_amount').prop('disabled', !!locked);
    },
    collectPosForm: function () {
        var pos = {};
        PosnicPro.users.POS_ACTION_KEYS.forEach(function (k) {
            pos[k] = $('#pos_' + k).is(':checked');
        });
        pos.discount_max_percent = Number($('#pos_discount_max_percent').val()) || 0;
        pos.refund_max_amount = Number($('#pos_refund_max_amount').val()) || 0;
        return pos;
    },
    // The Manager Approval PIN only means something for a user who can approve
    // (admin types, or a till permission that carries authority) - hide it
    // otherwise so a cashier's form stops suggesting they need one. Edit mode
    // only: a new user has no id to attach a PIN to yet.
    updatePinRowVisibility: function () {
        if (!$('#users_id').val()) { $('#manager_pin_row').hide(); return; }
        var isAdmin = $('#adminUser').is(':checked') ||
            PosnicPro.authority.storeManager(String($('#usertype').val() || '').toLowerCase());
        var canApprove = isAdmin ||
            $('#pos_void_sale').is(':checked') || $('#pos_refund').is(':checked') ||
            $('#pos_discount_apply').is(':checked');
        $('#manager_pin_row').toggle(!!canApprove);
    },
    // A chosen role fills the ACL matrix + POS actions (read-only) and replaces
    // the Admin/Normal/Api choice; "Custom" unlocks both for manual editing.
    applyRoleToForm: function (roleId) {
        var $boxes = $('.onoffswitch-checkbox');
        if (!roleId) {
            $boxes.prop('disabled', false).css({ 'pointer-events': 'auto', opacity: 1 });
            $('.userAccessLabel').show();
            $('.pos-action-box, #pos_discount_max_percent, #pos_refund_max_amount').prop('disabled', false);
            $('#pos_mgr_hint').text(PosnicPro.i18n.t('lang_custom_tick_exactly_what_this_user_may_do', 'Custom: tick exactly what this user may do without a manager.'));
            PosnicPro.users.updatePinRowVisibility();
            return;
        }
        var role = (PosnicPro.users.rolesCache || []).filter(function (r) {
            return String(r._id || r.id) === String(roleId);
        })[0];
        if (!role || !role.access) { return; }
        if (role.is_system && role.key === 'cashier' && !$('#users_id').val()) $('#normalUser').prop('checked', true);
        $boxes.prop('checked', false);
        $.each(role.access, function (mod, val) {
            if (val && typeof val === 'object') {
                $.each(val, function (action, on) {
                    $('#' + mod + '_' + action).prop('checked', !!on);
                });
            }
        });
        $boxes.prop('disabled', true).css({ 'pointer-events': 'none', opacity: 0.7 });
        $('.userAccessLabel').hide();
        PosnicPro.users.fillPosForm(role.pos || {}, true);
        var mgr = role.requires_manager_approval;
        $('#pos_mgr_hint').text(Array.isArray(mgr) && mgr.length
            ? 'This role needs a manager’s approval for: ' + mgr.join(', ').replace(/_/g, ' ') + '.'
            : 'Set by the "' + (role.name || 'selected') + '" role.');
        PosnicPro.users.updatePinRowVisibility();
    },
    // Set (or replace) this user's manager-approval PIN. Only meaningful once the
    // user exists (edit mode), so the row is hidden when adding a new user.
    setManagerPin: function () {
        var userId = $('#users_id').val();
        if (!userId) {
            PosnicPro.alert('warning', PosnicPro.i18n.t('lang_save_the_user_first_then_set_a_pin', 'Save the user first, then set a PIN.'));
            return;
        }
        var pin = $('#user_manager_pin').val();
        if (!pin || !/^\d{4,8}$/.test(pin)) {
            PosnicPro.alert('warning', PosnicPro.i18n.t('lang_enter_a_4_to_8_digit_pin', 'Enter a 4 to 8 digit PIN.'));
            return;
        }
        $('#user_manager_pin_btn').prop('disabled', true);
        var done = function () { $('#user_manager_pin_btn').prop('disabled', false); };
        PosnicPro.post({
            url: 'authorizations/set-manager-pin',
            data: JSON.stringify({ user_id: userId, pin: pin }),
        }, function (response) {
            done();
            PosnicPro.alert(response.type, response.message);
            if (response.type === 'success') { $('#user_manager_pin').val(''); }
        }, function () { done(); });
    },
    // Assign / clear this user's RFID swipe card (edit mode only).
    _postRfid: function (cardUid) {
        var userId = $('#users_id').val();
        if (!userId) {
            PosnicPro.alert('warning', PosnicPro.i18n.t('lang_save_the_user_first_then_assign_a_card', 'Save the user first, then assign a card.'));
            return;
        }
        $('#user_rfid_btn,#user_rfid_clear_btn').prop('disabled', true);
        var done = function () { $('#user_rfid_btn,#user_rfid_clear_btn').prop('disabled', false); };
        PosnicPro.post({
            url: 'authorizations/set-rfid',
            data: JSON.stringify({ user_id: userId, card_uid: cardUid }),
        }, function (response) {
            done();
            PosnicPro.alert(response.type, response.message);
            if (response.type === 'success') { $('#user_rfid_uid').val(''); }
        }, function () { done(); });
    },
    setRfid: function () {
        var card = $('#user_rfid_uid').val();
        if (!card || !card.trim()) {
            PosnicPro.alert('warning', PosnicPro.i18n.t('lang_swipe_or_type_a_card_then_assign', 'Swipe or type a card, then Assign.'));
            return;
        }
        PosnicPro.users._postRfid(card.trim());
    },
    clearRfid: function () {
        PosnicPro.users._postRfid('');
    },
    // Save this user's hourly wage for the payout report (edit mode only).
    setRate: function () {
        var userId = $('#users_id').val();
        if (!userId) {
            PosnicPro.alert('warning', PosnicPro.i18n.t('lang_save_the_user_first_then_set_a_wage', 'Save the user first, then set a wage.'));
            return;
        }
        var rate = $('#user_hourly_rate').val();
        if (rate === '' || isNaN(rate) || Number(rate) < 0) {
            PosnicPro.alert('warning', PosnicPro.i18n.t('lang_enter_a_valid_wage_0_or_more', 'Enter a valid wage (0 or more).'));
            return;
        }
        $('#user_wage_btn').prop('disabled', true);
        var done = function () { $('#user_wage_btn').prop('disabled', false); };
        PosnicPro.post({
            url: 'shifts/set-rate',
            data: JSON.stringify({ user_id: userId, hourly_rate: Number(rate) }),
        }, function (response) {
            done();
            PosnicPro.alert(response.type, response.message);
        }, function () { done(); });
    },
    // Save this user's sales targets (LS1) - edit mode only, like the wage.
    setTargets: function () {
        var userId = $('#users_id').val();
        if (!userId) {
            PosnicPro.alert('warning', PosnicPro.i18n.t('lang_save_the_user_first_then_set_targets', 'Save the user first, then set targets.'));
            return;
        }
        $('#user_targets_btn').prop('disabled', true);
        var done = function () { $('#user_targets_btn').prop('disabled', false); };
        PosnicPro.post({
            url: 'shifts/set-targets',
            data: JSON.stringify({
                user_id: userId,
                daily: $('#user_target_daily').val(),
                weekly: $('#user_target_weekly').val(),
                monthly: $('#user_target_monthly').val()
            }),
        }, function (response) {
            done();
            PosnicPro.alert(response.type, response.message);
        }, function () { done(); });
    },
    addUserButton: function () {
        var loader = $(".loader-user");
        loader.find(".loadingSpinner:first").remove();
        // A new user has no id yet, so the manager-PIN + RFID + wage controls can't apply.
        $('#manager_pin_row, #rfid_row, #wage_row, #targets_row').hide();
        $('#user_manager_pin, #user_rfid_uid, #user_hourly_rate').val('');
        $('#user_title').text(PosnicPro.i18n.t('lang_new_title', 'Add'));
        $('.user-image-label-title').html('<i class="feather icon-plus-circle mr-2"></i>Add Image');
        $('#user_button_title,#submit_user_img').text(PosnicPro.i18n.t('lang_save_title', 'Save'));
        $("#user_password_change_row").prop("hidden", true);
        PosnicPro.users.setPasswordEditing(true);
        $('.update-button').attr('disabled', 'disabled').removeClass('btn-outline-success');
        $("#check_password").val('yes');
        $('.icon-help-circle').hide();
        $('#show_last_created_user').hide();
        $('#users_id').val('');
        $('#logo_user').val('user.svg');
        // New user: start the till permissions from nothing - what you tick is
        // exactly what they get (a picked role overrides this).
        PosnicPro.users.fillPosForm({}, false);
        $('#choose_register').empty().trigger('change');
        PosnicPro.users.renderRoleOptions('', !document.getElementById('apiMethod').checked);
        if (document.getElementById('apiMethod').checked) {
            $('#apiMethod').prop('checked', true);
            $('.adminAccessLabel').hide();
            $('.hide_show_user_api').show();
            $('.apiAccessLabel').show();
            $('.hide_show_user_password').hide();
        } else {
            $('#defaultMethod').prop('checked', true);
            $('.hide_show_user_api').hide();
            $('.adminAccessLabel').show();
            $('.apiAccessLabel').hide();
            $('.hide_show_user_password').show();
        }
    },
    userForm: function () {
        if ($('#user_value_check').val() !== '' && $('#branchtype option:selected').length > 0) {
            var data = new FormData(document.getElementById("user_form_upload"));
            PosnicPro.requestImage('POST', "users/uploadUserImage", data, false, function (response) {
                if (response.type === 'success') {
                    var imgdata = response.data.replace(/\s/g, '');
                    $('#logo_user').val(imgdata);
                    $("#user_image_upload").html(response.data);
                    $('#image_upload_file_user').val(response.data);
                    PosnicPro.users.user();
                } else {
                    PosnicPro.alert(response.type, response.message);
                }
            });
        } else {
            PosnicPro.users.user();
        }
        return false;
    },
    /*user access details store in Localstorage*/
    insertLocalStorage: function (resultData) {
        var getdata = resultData.data;
        $.each(getdata, function (index, val) {
            PosnicPro.local.set(index, val);
        });
    },
    /*Reset forget password  */
    forgotPassword: function () {
        var email = String($("#email").val() || '').trim();
        $("#email").val(email);
        if (email !== '') {
            if (PosnicPro.validateEmail(email)) {
                var params = {
                    url: 'setting/forgotPassword',
                    data: JSON.stringify({email: email})
                };
                PosnicPro.post(params, function (response) {
                    PosnicPro.alert(response.type, response.message);
                    $("#email").val('');
                }, function (xhr) {
                    var response = jQuery.parseJSON(xhr.responseText);
                    PosnicPro.alert(response.type, response.message);
                });
            } else {
                $('#email').focus();
                PosnicPro.alert('error', PosnicPro.i18n.t('lang_enter_a_valid_email_address', 'Enter a valid email address.'));
            }
        } else {
            $('#email').focus();
            PosnicPro.alert('error', PosnicPro.i18n.t('lang_fill_in_the_required_fields', 'Fill in the required fields.'));
        }
    },

    // Preserve the text while editing. A character filter can turn -35 into 35
    // or a decimal comma into a hundredfold increase before the cashier submits.
    openingFloatError: function ($field, digits) {
        var id = $field.attr('id') + '_error';
        var $error = $('#' + id);
        if (!$error.length) $error = $('<div class="invalid-feedback register-amount-error" role="alert"></div>').attr('id', id).insertAfter($field);
        var message = Number.isInteger(digits) ?
            PosnicPro.i18n.t('lang_assist_tender_precision','Enter an amount with up to {digits} decimal places.').replace('{digits}', digits) :
            PosnicPro.i18n.t('lang_enter_a_valid_amount','Enter a valid amount.');
        $error.text(message).show();
        $field.attr({'aria-invalid':'true','aria-describedby':id}).addClass('is-invalid')
            .off('.openingFloat').one('input.openingFloat', function () {
                $field.removeAttr('aria-invalid aria-describedby').removeClass('is-invalid');
                $error.hide();
            }).trigger('focus');
    },
    // A refusal is final. A lost reply may mean the session already opened.
    registerOpenFailure: function (xhr) {
        var message = xhr && xhr.responseJSON && xhr.responseJSON.message;
        if (xhr && xhr.status === 403 && (!message || message === 'Unauthorized')) {
            return PosnicPro.i18n.t('lang_you_do_not_have_permission_for_that', 'You do not have permission for that.');
        }
        if (xhr && [400, 403, 409].includes(xhr.status) && typeof message === 'string' && message.trim()) {
            return message;
        }
        return PosnicPro.i18n.t('lang_register_open_unknown', 'Check the register status before trying again.');
    },
    // Register opening and reconciliation accept the same keyboard numerals.
    // Keep the canonical decimal string until the caller checks currency precision.
    registerAmountText: function (value) {
        var text = String(value ?? '').trim().replace(/[^0-9.]/gu, function (ch) {
            if (ch === '٫') return '.';
            for (var zero of '٠۰०০੦૦୦௦౦೦൦෦๐໐၀០０') {
                var n = ch.codePointAt(0) - zero.codePointAt(0);
                if (n >= 0 && n <= 9) return String(n);
            }
            return ch;
        });
        // A comma with three trailing digits could be a grouping separator.
        if (text.length > 32 || !/^(?:\d+|\d*[.]\d{1,4}|\d*,\d{1,2})$/.test(text)) {
            return null;
        }
        return text.replace(',', '.').replace(/^\./, '0.');
    },
    readOpeningFloat: function ($field) {
        var text = PosnicPro.users.registerAmountText($field.val());
        if (text === null) PosnicPro.users.openingFloatError($field);
        return text;
    },

    /*
     * One way to fill a register dropdown, everywhere one exists.
     *
     * The server annotates each register with who holds it right now
     * (in_use / in_use_by / in_use_by_me), so the screen can say "in use by
     * Priya" BESIDE THE NAME instead of letting the cashier pick it, type a
     * float, press Open and only then meet the session lock. Selecting an
     * in-use register shows a note under the select; opening your OWN open
     * register is fine (the server resumes the session) and says so.
     */
    fillRegisterSelect: function ($selects, list, previous, previousDrafts) {
        var label = PosnicPro.i18n.t('lang_select_register', 'Select Register');
        var unavailable = PosnicPro.i18n.t('lang_unavailable', 'Unavailable');
        $selects.each(function () {
            var $sel = $(this);
            if ($sel.data('openingBranch') === PosnicPro.local.get('branch_id_set') && $sel.data('openingBranch')) return;
            var sales = this.id === 'sales_choose_register_model';
            var $float = $(sales ? '#sales_opening_float' : '#opening_float');
            var $open = $(sales ? '#sales_open_register' : '#open_register_log');
            var branch = PosnicPro.local.get('branch_id_set');
            var $refresh = $open.siblings('.register-refresh');
            if (!$refresh.length) {
                $refresh = $('<button type="button" class="btn register-refresh"></button>').insertAfter($open);
            }
            $refresh.text(PosnicPro.i18n.t('lang_refresh', 'Refresh')).prop('disabled', false);
            $sel.removeAttr('aria-busy').prop('disabled', false);
            $float.prop('readOnly', false).triggerHandler('input.openingFloat');
            if (!sales) $('#posnic_app_card').hide();
            $sel.off('.registerPicker');
            if ($sel.data('select2')) $sel.select2('destroy');
            $sel.empty().attr('aria-label', label);
            list.forEach(function (row) {
                var mine = !row.read_only && row.in_use_by_me;
                var occupied = !!(row.read_only || row.in_use);
                var reason = row.read_only ? PosnicPro.i18n.t('lang_read_only', 'Read only') : unavailable;
                var status = mine ? PosnicPro.i18n.t('lang_resume', 'Resume') :
                    occupied ? reason + (row.in_use_by ? ' · ' + row.in_use_by : '') : '';
                var option = new Option(row.register_name + (status ? ' (' + status + ')' : ''), row.register_id);
                option.dataset.inuse = occupied ? '1' : '';
                option.dataset.mine = mine ? '1' : '';
                option.dataset.name = row.register_name;
                option.dataset.status = status;
                if (mine && row.resume_session_id) option.dataset.session = row.resume_session_id;
                $sel.append(option);
            });
            // Opening cash belongs to one physical drawer. Keep raw localized
            // input only for this prompt, including a refresh of the same branch.
            var drafts = new Map();
            var activeDrawer = null;
            var rememberCash = function () {
                if (activeDrawer) drafts.set(activeDrawer, $float.val());
            };
            if (previousDrafts && $sel.data('registerBranch') === branch) {
                $sel.find('option').each(function () {
                    if (!this.dataset.inuse && !this.dataset.session && previousDrafts.has(this.value)) {
                        drafts.set(this.value, previousDrafts.get(this.value));
                    }
                });
            }
            if (previous) $sel.val(previous);
            var $note = $sel.parent().find('.register-inuse-note');
            if (!$note.length) {
                $note = $('<div class="register-inuse-note" role="status"></div>').attr('id', this.id + '_status');
                $sel.after($note);
            }
            var update = function () {
                var $opt = $sel.find(':selected');
                var blocked = !PosnicPro.users.canOpenRegister($sel);
                var drawer = blocked || $opt.attr('data-session') ? null : $opt.val();
                if (drawer !== activeDrawer || !drawer) {
                    rememberCash();
                    activeDrawer = drawer;
                    $float.val(drafts.has(drawer) ? drafts.get(drawer) : '0.00')
                        .triggerHandler('input.openingFloat');
                }
                $open.prop('disabled', blocked).text($opt.attr('data-session') ?
                    PosnicPro.i18n.t('lang_resume', 'Resume') : PosnicPro.i18n.t('lang_openregbutton', 'Open Register'));
                $float.closest('.form-group').toggle(!blocked && !$opt.attr('data-session'));
                if (blocked) {
                    $note.text($opt.length ? ($opt.attr('data-status') || unavailable) : list.length ? label : unavailable).show();
                } else if ($opt.attr('data-session')) {
                    $note.text(PosnicPro.i18n.t('lang_this_is_your_open_session_opening_will_res', 'This is your open session - opening will resume it.')).show();
                } else {
                    $note.hide();
                }
            };
            $sel.on('change.registerPicker', update);
            var current = function () {
                return $sel[0].isConnected && $sel.data('registerPicker') === update &&
                    branch === PosnicPro.local.get('branch_id_set');
            };
            $sel.data('registerPicker', update).data('registerBranch', branch);
            $refresh.off('.registerPicker').on('click.registerPicker', function () {
                if (!branch || !current() || $refresh.prop('disabled')) return;
                var selected = $sel.val();
                $refresh.add($open).add($sel).prop('disabled', true);
                $float.prop('readOnly', true);
                $sel.attr('aria-busy', 'true');
                $note.text(PosnicPro.i18n.t('lang_refresh', 'Refresh') + '…').show();
                var failed = function () {
                    if (!current()) return;
                    $sel.removeAttr('aria-busy');
                    $float.prop('readOnly', false);
                    $note.text(PosnicPro.i18n.t('lang_refresh_failed_try_again', 'Refresh failed. Try again.')).show();
                    $refresh.prop('disabled', false).trigger('focus');
                };
                PosnicPro.get({ url: 'branches/userRegisterBranchSelect', data: { id: branch }, timeout: 12000 }, function (response) {
                    if (!current()) return;
                    if (!response || response.type !== 'success' || !response.data || !Array.isArray(response.data.register_data)) {
                        failed();
                        return;
                    }
                    var data = response.data;
                    if (data.cash_register_enable === false || !data.register_data.length) {
                        PosnicPro.users.restoreRegisterSession(data);
                        if (sales) {
                            $('#salesRegisterModal').modal('hide');
                        } else {
                            PosnicPro.users.createCookie('loginuser', 'yes', 1);
                            window.location = 'dashboard.html#/dashboard';
                        }
                        return;
                    }
                    rememberCash();
                    PosnicPro.users.fillRegisterSelect($sel, data.register_data, selected, drafts);
                    $sel.next('.select2').find('.select2-selection').trigger('focus');
                }, failed);
            });
            if ($.fn.select2) {
                $sel.select2({
                    width: '100%',
                    dropdownParent: sales ? $sel.closest('.modal') : $(document.body),
                    minimumResultsForSearch: 0,
                    templateSelection: function (data) {
                        return data.element && data.element.dataset.name || data.text;
                    },
                    language: { noResults: function () { return PosnicPro.i18n.t('lang_no_matches', 'No matches.'); } },
                    dir: document.documentElement.dir || 'ltr'
                });
                var $selection = $sel.next('.select2').find('.select2-selection').attr({
                    'aria-label': label, 'aria-describedby': $note.attr('id')
                });
                var dropdown = $sel.data('select2').$dropdown[0];
                // A still pointer can emit mouseover after a list reflow or window repaint.
                // Keep the keyboard highlight until the operator actually moves or clicks.
                var navigating = false;
                // Filtering redraws results before the first arrow key. The
                // old pointer position must not replace the current match.
                function keepHighlight() { navigating = true; }
                dropdown.addEventListener('keydown', keepHighlight, true);
                dropdown.addEventListener('input', keepHighlight, true);
                dropdown.addEventListener('mouseover', function (event) {
                    if (navigating) event.stopPropagation();
                }, true);
                dropdown.addEventListener('mousemove', function (event) {
                    if (!navigating || !(event.movementX || event.movementY)) return;
                    navigating = false;
                    $(event.target).closest('.select2-results__option[aria-selected]').trigger('mouseenter');
                });
                dropdown.addEventListener('mousedown', function () { navigating = false; });
                // Select2 4.0.6 focuses its selection on close, then repeats
                // that call on a timer. Never blur a field the cashier has
                // already moved to. Restoring focus later can lose digits.
                // Scope the guard to this picker's jQuery object only. Native
                // Tab, Shift+Tab and pointer focus remain untouched.
                var instance = $sel.data('select2');
                var selection = instance.selection.$selection;
                var focus = selection.focus;
                var closing = 0;
                selection.focus = function () {
                    if (closing && !arguments.length && document.activeElement !== document.body &&
                        document.activeElement !== this[0]) return this;
                    return focus.apply(this, arguments);
                };
                $sel.on('select2:closing.registerPicker', function () {
                    clearTimeout(closing);
                    closing = 0;
                });
                $sel.on('select2:close.registerPicker', function () {
                    navigating = false;
                    closing = setTimeout(function () { closing = 0; }, 0);
                });
                $sel.on('select2:open.registerPicker', function () {
                    keepHighlight();
                    var $dropdown = $sel.data('select2').$dropdown;
                    $dropdown.addClass('register-picker-list');
                    $dropdown.find('.select2-search__field').attr('aria-label', label);
                });
            }
            if (sales) {
                var $dialog = $('#salesRegisterModal');
                var focusPicker = function () {
                    if (document.activeElement !== $dialog[0] || !current()) return;
                    var picker = $sel.next('.select2').find('.select2-selection')[0] || $sel[0];
                    if (!$sel.prop('disabled')) picker.focus();
                };
                $dialog.off('.registerPicker').on('focus.registerPicker shown.bs.modal.registerPicker', focusPicker);
                focusPicker();
            }
            update();
        });
    },

    canOpenRegister: function ($select) {
        var $option = $select.find(':selected');
        return !$select.prop('disabled') && !!$option.val() && (!$option.attr('data-inuse') || !!$option.attr('data-session'));
    },

    restoreRegisterSession: function (data) {
        var disabled = data && data.cash_register_enable === false;
        PosnicPro.local.set('branch_has_no_registers', disabled ? 'true' : '');
        if (disabled) {
            PosnicPro.local.set('cash_register_id', '');
            PosnicPro.local.set('register_id', '');
            PosnicPro.local.set('register_name', '');
        }
        var open = !disabled && data && data.open_register;
        // Multiple local shifts require a choice unless this exact session is
        // still assigned to the cashier and verified on the requesting device.
        if (!disabled && !open && data && Array.isArray(data.register_data)) {
            var saved = PosnicPro.local.get('cash_register_id');
            var matches = data.register_data.filter(function (row) {
                return saved && row.resume_session_id === saved && row.in_use_by_me === true &&
                    row.resume_required === false && row.register_id;
            });
            if (matches.length === 1) {
                open = { cash_register_id: saved, register_id: matches[0].register_id,
                    register_name: matches[0].register_name, resume_required: false, register_status: 'Opened' };
            }
        }
        if (!open || !open.cash_register_id || !open.register_id || open.register_status !== 'Opened' || open.resume_required !== false) {
            PosnicPro.local.set('userRegisterStatus', 'Closed');
            db.currentregister.put({id: '1', register_status: 'closed'});
            return false;
        }
        PosnicPro.local.set('cash_register_id', open.cash_register_id);
        PosnicPro.local.set('register_id', open.register_id);
        PosnicPro.local.set('register_name', open.register_name);
        PosnicPro.local.set('userRegisterStatus', 'Open');
        db.currentregister.put({id: '1', register_id: open.register_id,
            register_name: open.register_name, register_status: 'open'});
        return true;
    },

    selectedRegisterActiveBranchUser: function (id) {
        var params = {
            url: 'branches/userRegisterBranchSelect',
            data: {id: id}
        };
        PosnicPro.get(params, function (response) {
            if (response.type === 'success') {
                var data = response.data;
                $('#containerbar_sso').show();
                $('#login_form').hide();
                $('#Branch_selection_form').hide();

                /*
                 * The cash-register module is optional (Settings > Modules).
                 * Off = no register ceremony at login: straight to selling.
                 * The flag rides the server response because localStorage is
                 * not populated yet on a fresh browser at this point.
                 */
                if (data.cash_register_enable === false) {
                    PosnicPro.users.restoreRegisterSession(data);
                    $('.loginform_card').hide();
                    PosnicPro.users.createCookie('loginuser', 'yes', 1);
                    window.location = 'dashboard.html#/dashboard';
                    return;
                }

                // Check if there's an open register in database
                if (PosnicPro.users.restoreRegisterSession(data)) {
                    // Continue to dashboard without showing modal
                    $('.loginform_card').hide();
                    PosnicPro.users.createCookie('loginuser', 'yes', 1);
                    window.location = 'dashboard.html#/dashboard';
                } else if (data.register_data.length > 0) {
                    // No open register - show modal to select one
                    let loader = $(".loader-login");
                    loader.find(".loadingSpinner:first").remove();
                    $('#registerselect_form').show();
                    PosnicPro.users.fillRegisterSelect($('.choose_register_model'), data.register_data);
                } else {
                    // No registers for this branch
                    $('.cashRegisterModule').remove();
                    PosnicPro.local.set('Registerstatus', 'Closed');
                    PosnicPro.local.set('RegisterId', '');
                    $('.loginform_card').hide();
                    PosnicPro.users.createCookie('loginuser', 'yes', 1);
                    window.location = 'dashboard.html#/dashboard';
                }
            } else {
                PosnicPro.alert(response.type, response.message);
            }
        }, function (xhr) {
            var response = jQuery.parseJSON(xhr.responseText);
            PosnicPro.alert(response.type, response.message);
        });
    },
    loginregisterSelectFormSubmit: function () {
        return PosnicPro.users.submitSelectedRegister($('#choose_register_model'), function () {
            $('.loginform_card').hide();
            PosnicPro.users.createCookie('loginuser', 'yes', 1);
            window.location = 'dashboard.html#/dashboard';
        });
    },

    // The reply can be lost after the drawer opens. Never resend blindly.
    // Refresh verifies the current owner before allowing an explicit resume.
    submitSelectedRegister: function ($sel, onSuccess) {
        var branch = $sel.data('registerBranch');
        var picker = $sel.data('registerPicker');
        if (!branch || branch !== PosnicPro.local.get('branch_id_set') ||
                !picker || !PosnicPro.users.canOpenRegister($sel)) return false;
        var sales = $sel.attr('id') === 'sales_choose_register_model';
        var $float = $(sales ? '#sales_opening_float' : '#opening_float');
        var $open = $(sales ? '#sales_open_register' : '#open_register_log');
        var $refresh = $open.siblings('.register-refresh');
        var $note = $sel.parent().find('.register-inuse-note');
        var $opt = $sel.find(':selected');
        var registerId = $opt.val();
        var registerName = $opt.attr('data-name');
        var resume = $opt.attr('data-session');
        var opening = resume ? 0 : PosnicPro.users.readOpeningFloat($float);
        if (opening === null) return false;
        var request = {
            method: 'POST', url: 'registers/registerAdd', timeout: 20000, quietStatuses: [400, 403, 409],
            data: JSON.stringify({
                register_name: registerName, register_Id: registerId,
                resume_session_id: resume || undefined,
                opening_float: opening
            })
        };
        $sel.data('openingBranch', branch).attr('aria-busy', 'true');
        $sel.add($open).add($refresh).prop('disabled', true);
        $float.prop('readOnly', true);
        var finish = function (response) {
            if ($sel.data('registerPicker') !== picker) return;
            $sel.removeData('openingBranch').removeAttr('aria-busy');
            if (!$sel[0].isConnected || branch !== PosnicPro.local.get('branch_id_set')) return;
            if (!response || response.type !== 'success' || !response.data) {
                var message = response && response.message ||
                    PosnicPro.i18n.t('lang_register_open_unknown', 'Check the register status before trying again.');
                $note.text(message).show();
                $refresh.prop('disabled', false).trigger('focus');
                return;
            }
            db.currentregister.put({id: '1', register_id: registerId, register_name: registerName, register_status: 'open'});
            PosnicPro.local.set('cash_register_id', response.data);
            PosnicPro.local.set('register_id', registerId);
            PosnicPro.local.set('register_name', registerName);
            PosnicPro.local.set('userRegisterStatus', 'Open');
            PosnicPro.local.set('hourAlertregister', 'false');
            onSuccess(response);
        };
        PosnicPro.request(request, finish, function (xhr) {
            var detail = xhr && xhr.responseJSON && xhr.responseJSON.data;
            if (!resume && xhr && xhr.status === 400 && detail && detail.field === 'opening_float') {
                if ($sel.data('registerPicker') !== picker || !$sel[0].isConnected ||
                    branch !== PosnicPro.local.get('branch_id_set')) return;
                $sel.removeData('openingBranch').removeAttr('aria-busy');
                $sel.add($refresh).prop('disabled', false);
                $float.prop('readOnly', false);
                picker();
                PosnicPro.users.openingFloatError($float, detail.digits);
                return;
            }
            finish({type: 'error', message: PosnicPro.users.registerOpenFailure(xhr)});
        });
        return false;
    },
    registerMenuDetails: function () {
        // IndexedDB and the session flag can disagree after local storage loss.
        // Resolve the drawer first so two overview requests cannot race.
        var branch = PosnicPro.local.get('branch_id_set');
        var request = {};
        PosnicPro.users.registerMenuRequest = request;
        function current() {
            return PosnicPro.users.registerMenuRequest === request && branch === PosnicPro.local.get('branch_id_set');
        }
        // A browser that has never opened a register here simply has no
        // currentregister record - which is exactly the case for admins, who
        // skip register selection at login. That used to fall through to a
        // catch that REMOVED the whole Cash Register menu: the people who
        // administer the tills were the ones the menu vanished for, until
        // the next full reload. No record is the 'closed' state, not an error.
        var renderClosed = function () {
            if (!current()) return;
            $('.register_details_data').hide();
            $('#close_register_card').show();
            $(".register_details_visibledata").hide();

            // Load registers for the current branch immediately
            let id = PosnicPro.local.get("branch_id_set");
            var params = {
                url: 'branches/userRegisterBranchSelect',
                data: {id: id}
            };
            PosnicPro.get(params, function (response) {
                if (!current()) return;
                if (response.type === 'success' && response.data.register_data.length > 0) {
                    PosnicPro.users.fillRegisterSelect(
                        $('#choose_register_model'), response.data.register_data);
                }
                if (PosnicPro.registers && PosnicPro.registers.renderOverview) {
                    PosnicPro.registers.renderOverview(response && response.data, true);
                }
            });
        };
        db.currentregister.get('1').then(function (data) {
            if (!current()) return;
            if (data && data.register_status === 'open') {
                $('.register_details_data').show();
                $('#close_register_card').hide();
                $(".register_details_visibledata").show();
                PosnicPro.registers.renderOverview();
                PosnicPro.registers.cashReportRegister(data.register_id);
            } else {
                renderClosed();
            }
        }).catch(function (err) {
            // A storage hiccup must degrade to the closed view, never take
            // the menu away.
            console.error('currentregister lookup failed:', err);
            renderClosed();
        });
    },

    /*User Selected Branch will OPen*/
    selectedUserBranchDisplay: function (id, printing, recover) {
        var params = {
            url: 'users/userDefaultBranchSet',
            quietStatuses: recover ? [403, 404] : [],
            data: {id: id}
        };
        PosnicPro.get(params, function (response) {
            Object.keys(printing || {}).forEach(function (key) {
                if (printing[key] != null) PosnicPro.local.set(key, printing[key]);
            });
            PosnicPro.local.set("branch_id_set", response.data.branch_id);
            PosnicPro.local.set('branchname', response.data.branch_name);
            PosnicPro.local.set('branchimage', response.data.branch_logo);
            PosnicPro.local.set('customerName', response.data['customer_name']);
            PosnicPro.local.set('customerPhone', response.data['customer_phone']);
            PosnicPro.local.set('customerEmail', response.data['customer_email']);
            PosnicPro.local.set('customerAddress', response.data['customer_address']);
            var customerRecord = [];
            customerRecord.push({name: response.data['customer_name'], phone: response.data['customer_phone'], email: response.data['customer_email'], address: response.data['customer_address']});
            db.customerDisplay.put({id: '1', 'clear': 'no', 'get': 'no', customer: customerRecord});
            var branchRecord = [];
            branchRecord.push({name: response.data.branch_name, phone: response.data.branch_phone, email: response.data.branch_email, address: response.data.branch_address, image: response.data.branch_logo});
            db.customerDisplay.put({id: '2', 'clear': 'no', 'get': 'no', branch: branchRecord});
            db.currentbranch.put({id: '1', branch_id: response.data.branch_id, branch_name: response.data.branch_name, user_id: response.data.user_id});
            db.saleAutoFocus.put({id: '1', branch_id: response.data.branch_id, addSale: true, editSale: true, holdSale: true});
            db.recevingAutoFocus.put({id: '1', branch_id: response.data.branch_id, addReceiving: true, editReceiving: true});

            db.currentregister.get('1').then(function (data) {
                if (data.register_status === 'close') {
                    PosnicPro.users.selectedRegisterActiveBranchUser(response.data.branch_id);
                } else {
                    PosnicPro.users.createCookie('loginuser', 'yes', 1);
                    window.location = 'dashboard.html#/dashboard';
                }
            }).catch(function () {
                PosnicPro.users.selectedRegisterActiveBranchUser(response.data.branch_id);
            });
        }, function (xhr) {
            if (recover) {
                recover(xhr.status === 403 || xhr.status === 404 ? id : null);
                return;
            }
            var response = xhr.responseJSON || {};
            if (response.message) PosnicPro.alert(response.type, response.message);
        });
    },
    userVerify: function () {
        $('.user_verify').show();
        $('.hideconfirm').hide();
    },
    /* Turn a failed sign-in into something the cashier can act on. The old
       handler parsed the body without a guard and let the page reload, so a
       wrong password looked exactly like nothing happening. */
    showLoginError: function (xhr) {
        var box = $('#login_error');
        var body = (xhr && xhr.responseJSON) || null;
        if (!body && xhr && xhr.responseText) {
            try {
                body = JSON.parse(xhr.responseText);
            } catch (e) {
                body = null;
            }
        }
        var message;
        if (!xhr || xhr.status === 0) {
            // No product name here on purpose. JavaScript is never rebranded
            // for a white-label build, because PosnicPro.js holds the pattern
            // that does the rebranding at runtime. A named service would put
            // our name in front of a customer's staff at the one moment
            // something has already gone wrong.
            message = 'Cannot reach the service. Please wait for the application to finish starting, then try again.';
        } else if (body && body.data === 'incorrect') {
            message = 'Username or password is incorrect. Please check and try again.';
        } else if (body && body.data === 'inactive') {
            message = body.message || 'This account is inactive. Please contact your administrator.';
        } else if (body && Array.isArray(body.data) && body.data.length) {
            message = body.data.join(' ');
        } else if (body && body.message) {
            message = body.message;
        } else {
            message = 'Sign-in failed (error ' + xhr.status + '). Please try again.';
        }
        if (box.length) {
            box.html(message).show();
        } else {
            PosnicPro.alert('error', message);
        }
        $('#password').val('').focus();
    },
    /*Login username and password check*/
    loginCheck: function () {
        var loader = $(".loader-login");
        $('#login_error').hide().html('');
        $("<div class='loadingSpinner'></div>").appendTo(loader);
        var username = $('#username').val();
        var password = $('#password').val();
        if (username !== '') {
            if (password !== '') {
                var params = {
                    url: 'users/verify',
                    data: JSON.stringify({
                        username: username,
                        password: password
                    })
                };
                PosnicPro.post(params, function (response) {
                    if (response.type === 'success') {
                        // Store JWT token for Electron authentication
                        if (response.data.jwt_token && navigator.userAgent.indexOf('Electron') !== -1) {
                            localStorage.setItem('posnic_jwt_token', response.data.jwt_token);
                            console.log('JWT token stored for Electron authentication');
                        }
                        
                        db.customerPlan.put({id: '1', read: response.data['userACLPlan']});
                        PosnicPro.users.createCookie('loginuser', '', -1);
                        PosnicPro.local.set('userid', response.data['sid']);
                        PosnicPro.local.set('userfirstname', response.data['firstname']);
                        PosnicPro.local.set('userlastname', response.data['lastname']);
                        PosnicPro.local.set('username', response.data['user_name']);
                        PosnicPro.local.set('userimage', response.data['user_image']);
                        PosnicPro.local.set('usertype', response.data['usertype']);
                        PosnicPro.local.set('branchimage', response.data['branch_image']);
                        PosnicPro.local.set('branchname', response.data['branch_name']);
                        PosnicPro.local.setVolatile('branchphone', response.data['branch_phone']);
                        PosnicPro.local.set('branchemail', response.data['branch_email']);
                        PosnicPro.local.set('branchaddress', response.data['branch_address']);
                        PosnicPro.local.set('timezone', response.data['branch_timezone']);
                        PosnicPro.local.set('timeformat', response.data['branch_timeformat']);
                        PosnicPro.local.set('currencySign', response.data['currency_type']);
                        PosnicPro.local.set('checkout_digits_' + response.data.branchId, String(response.data.checkout_currency_digits ?? 2));
                        PosnicPro.local.set('userplan', response.data['plan']);
                        PosnicPro.users.insertLocalStorage(response);
                        PosnicPro.local.set('countryStateStorage', '');
                        PosnicPro.local.set('useBranchForm', true);
                        PosnicPro.local.set('language', '');
                        /*
                         * Remember who, never the password.
                         *
                         * This used to write the password itself into a cookie
                         * in the clear, readable by anything with access to the
                         * machine's profile and carried on every request to the
                         * API. Remembering the name is what the checkbox is for
                         * and what every other application means by it - the
                         * saving is the typing, and the password was never the
                         * long part.
                         *
                         * The stale password cookie is cleared either way, so a
                         * machine that stored one before this change is cleaned
                         * up the next time anybody signs in on it.
                         */
                        PosnicPro.users.createCookie('password', "", -1);
                        if ($('#rememberme').is(":checked")) {
                            PosnicPro.users.createCookie('username', username, 30);
                        } else {
                            PosnicPro.users.createCookie('username', "", -1);
                        }
                        $('.loader').show();
                        $("#body").addClass("body");
                        // A saved branch is a preference, never proof of current membership.
                        db.currentbranch.get('1').then(function (saved) {
                            var preferred = saved && saved.user_id && saved.user_id === response.data.sid
                                ? saved.branch_id : null;
                            PosnicPro.users.selectedBranch(response, preferred);
                        }, function () {
                            PosnicPro.users.selectedBranch(response);
                        });

                    } else {
                        $('#user_img_show').attr('src', 'static/images/default/user.svg');
                        PosnicPro.alert(response.type, response.message);
                    }
                }, function (xhr) {
                    loader.find(".loadingSpinner:first").remove();
                    $(".loadingSpinner").remove();
                    PosnicPro.users.showLoginError(xhr);
                    return false;
                });
            } else {
                $('#password').focus();
                PosnicPro.alert('error', PosnicPro.i18n.t('lang_please_enter_password', 'Please enter password'));
            }
        } else {
            $('#username').focus();
            PosnicPro.alert('error', PosnicPro.i18n.t('lang_please_enter_username', 'Please enter username'));
        }
    },
    selectedBranch: function (response, preferred, rejected, forcePicker) {
        var user = response.data;
        var designs = Array.isArray(user.print_type) ? user.print_type : [];
        var t = function (key, fallback) { return PosnicPro.i18n.t(key, fallback); };
        var open = function (row) {
            var design = designs.find(function (entry) {
                var branch = entry.branch_id;
                return branch && (branch.$oid || branch) === row.branch_access;
            }) || {};
            PosnicPro.users.selectedUserBranchDisplay(row.branch_access, {
                print_type: row.printing_design || design.printing_design,
                printing_max_char: row.printing_max_char || design.printing_max_char,
                printing_size: row.printing_size || design.printing_size
            }, function (id) {
                PosnicPro.users.selectedBranch(response, null, id, true);
            });
        };
        if (!forcePicker && !rejected && user.branchCount === 1 && user.branchId && (!preferred || preferred === user.branchId)) {
            open({ branch_access: user.branchId });
            return;
        }

        $('#containerbar_sso').show();
        $('#login_form,#forgotslide,.loader').hide();
        $('#Branch_selection_form').show().off('submit.branch').on('submit.branch', function (event) { event.preventDefault(); });
        var panel = $('.multi_branch_selection').empty().removeClass('row').addClass('text-left');
        var status = $('<p class="mb-2 text-dark" role="status" tabindex="-1">').appendTo(panel);
        var choices = $('<div>').appendTo(panel);
        var actions = $('<div class="d-flex flex-wrap justify-content-between align-items-center mt-3">').appendTo(panel);
        var refresh = $('<button type="button" class="btn btn-sm btn-outline-primary">').text(t('lang_refresh', 'Refresh')).appendTo(actions);
        $('<button type="button" class="btn btn-sm btn-link">').text(t('lang_recovery_back_to_login', 'Back to sign in'))
            .on('click', function () { PosnicPro.users.logoutCheck(); }).appendTo(actions);
        var unavailable = t('lang_login_branch_unavailable', 'Your previous branch is no longer available. Choose a branch below to continue.');
        function retry() {
            refresh.prop('disabled', false).text(t('lang_retry', 'Retry'));
            status.text(t('lang_login_branches_retry', 'We couldn’t load your branches. Try again or sign in with another account.')).focus();
        }
        function load() {
            refresh.prop('disabled', true);
            choices.empty();
            status.removeClass('border rounded p-2');
            status.text(t('lang_login_branches_loading', 'Loading your branches…'));
            PosnicPro.get({ url: 'users/userBranchSelection', quietStatuses: [0, 403, 404, 500, 502, 503, 504] }, function (result) {
                if (!result.data || !Array.isArray(result.data.branch_id)) return retry();
                var rows = result.data.branch_id.filter(function (row) { return row && row.branch_access && row.branch_access !== rejected; });
                var match = preferred && rows.find(function (row) { return row.branch_access === preferred; });
                if (match) return open(match);
                refresh.prop('disabled', false).text(t('lang_refresh', 'Refresh'));
                if (!rows.length) {
                    status.text(t('lang_login_no_branches', 'No branches are available for this account. Ask your administrator for access, then refresh.')).focus();
                    return;
                }
                PosnicPro.useBranchList = true;
                var previous = PosnicPro.local.get('branch_id_set');
                var stale = previous && !rows.some(function (row) { return row.branch_access === previous; });
                if (preferred || rejected || stale) status.addClass('border rounded p-2').text(unavailable);
                else status.empty();
                var search;
                if (rows.length > 10) {
                    var label = t('lang_search', 'Search');
                    search = $('<input type="search" class="form-control mb-2">').attr({ placeholder: label, 'aria-label': label }).appendTo(choices);
                }
                var list = $('<div class="list-group">').css({ maxHeight: '35vh', overflowY: 'auto' }).appendTo(choices);
                rows.forEach(function (row) {
                    var button = $('<button type="button" class="list-group-item list-group-item-action d-flex align-items-center">');
                    $('<i class="ti-location-pin mr-2" aria-hidden="true">').appendTo(button);
                    $('<span class="text-break">').text(row.branch_name || t('lang_select_branch', 'Select branch')).appendTo(button);
                    $('<span class="ml-auto px-1" aria-hidden="true">').text('›').appendTo(button);
                    button.on('click', function () {
                        list.find('button').prop('disabled', true);
                        refresh.prop('disabled', true);
                        open(row);
                    }).appendTo(list);
                });
                var empty = $('<p role="status" class="mt-2">').text(t('lang_no_branches_match_this_filter', 'No branches match this filter.')).hide().appendTo(choices);
                if (search) search.on('input', function () {
                    var query = this.value.trim().toLocaleLowerCase();
                    list.find('button').each(function () {
                        this.hidden = !this.querySelector('span').textContent.toLocaleLowerCase().includes(query);
                        $(this).toggleClass('d-flex', !this.hidden);
                    });
                    empty.toggle(!list.find('button:not([hidden])').length);
                });
                choices.off('keydown.branch').on('keydown.branch', function (event) {
                    var buttons = list.find('button:not([hidden]):enabled');
                    var at = buttons.index(event.target);
                    if (event.key === 'Escape' && search) {
                        event.preventDefault();
                        search.val('').trigger('input').focus();
                    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || (event.key === 'Enter' && at < 0)) {
                        event.preventDefault();
                        if (!buttons.length) return;
                        if (event.key === 'Enter') buttons.first().trigger('click');
                        else if (event.key === 'ArrowUp' && at === 0 && search) search.focus();
                        else buttons.eq(at < 0 ? (event.key === 'ArrowDown' ? 0 : -1) : (at + (event.key === 'ArrowDown' ? 1 : -1)) % buttons.length).focus();
                    }
                });
                (search || list.find('button').first()).focus();
            }, retry);
        }
        refresh.on('click', function () { preferred = null; rejected = null; load(); });
        load();
    },
    logoutCheck: function () {
        PosnicPro.get('users/logOut', function (response) {
            if (response.type === 'success') {
                let loader = $(".loader-login");
                $("<div class='loadingSpinner'></div>").appendTo(loader);
                localStorage.removeItem("dropdown-menu");
                localStorage.removeItem("dropdown-submenu");
                localStorage.removeItem("dropdown-href");
                PosnicPro.local.set("branch_id_set", '');
                PosnicPro.local.set('userfirstname', '');
                PosnicPro.local.set('userlastname', '');
                PosnicPro.local.set('username', '');
                PosnicPro.local.set('userimage', '');
                PosnicPro.local.set('usertype', '');
                PosnicPro.local.set('branchimage', '');
                PosnicPro.local.set('branchname', '');
                PosnicPro.local.setVolatile('branchphone', '');
                PosnicPro.local.set('branchemail', '');
                PosnicPro.local.set('branchaddress', '');
                PosnicPro.local.set('timezone', '');
                PosnicPro.local.set('timeformat', '');
                PosnicPro.local.set('currencySign', '');
                PosnicPro.local.set('countryStateStorage', '');
                PosnicPro.local.set('useBranchForm', '');
                PosnicPro.local.set('print_type', '');
                PosnicPro.local.set('printing_max_char', '');
                PosnicPro.local.set('printing_size', '');
                PosnicPro.local.set('customerName', '');
                PosnicPro.local.set('customerPhone', '');
                PosnicPro.local.set('customerEmail', '');
                PosnicPro.local.set('customerAddress', '');
                PosnicPro.local.set('hourAlertregister', 'false');
                PosnicPro.local.set('language', '');
                PosnicPro.local.set('outstandingModalShown', ''); // Clear outstanding modal flag
                // Clear JWT token on logout
                if (navigator.userAgent.indexOf('Electron') !== -1) {
                    localStorage.removeItem('posnic_jwt_token');
                    console.log('JWT token cleared on logout');
                }

                /*
                 * A deliberate logout forgets the PIN too.
                 *
                 * Logging out has to mean something, and if a PIN still opened
                 * the till afterwards it would not. The way back in after this
                 * is the password, which is the whole distinction: a PIN
                 * resumes a session, a password creates one.
                 */
                if (PosnicPro.lockScreen) {
                    var lockUser = PosnicPro.local.get('username');
                    if (lockUser) PosnicPro.lockScreen.forget(lockUser);
                }
                PosnicPro.users.createCookie('loginuser', '', -1);
                window.location.href = "login.html?msg=You%20have%20been%20logged%20out!&type=information";
            }
        });
    },
    /*To set checkboxes on*/
    userAdminAccess: function () {
        $("#checkbox_error").text("").removeClass('error');
        var usertype = $('#adminUser').val();
        $('#admin_table').show();
        $('#select_all_checkbox').hide();
        if (PosnicPro.authority.admin(usertype)) {
            $('.onoffswitch-checkbox').prop('checked', true).css({"cursor": "not-allowed", "pointer-events": "none"});
            $('.onoffswitch-checkbox-userreport').prop('checked', false).css({"cursor": "not-allowed", "pointer-events": "none"});
            $('.active_user_access_class').addClass('badge badge-success-inverse').removeClass('badge badge-danger-inverse');
        }
    },
    /*To set checkboxes off*/
    userNormalAccess: function () {
        var usertype = $('#normalUser').val();
        $('#admin_table').show();
        $('#select_all_checkbox').show();
        if (usertype === 'normal') {
            $('.onoffswitch-checkbox,.read-selectall-only,.read-selectall,.write-selectall,.delete-selectall').prop('checked', false).css({"cursor": "pointer", "pointer-events": "auto"});
            $('.onoffswitch-checkbox-userreport').prop('checked', true).css({"cursor": "not-allowed", "pointer-events": "none"});
            $('.active_user_access_class').addClass('badge badge-danger-inverse').removeClass('badge badge-success-inverse');
        }
    },
    /*To set checkboxes off*/
    userApiAccess: function () {
        var usertype = $('#apiUser').val();
        $('#admin_table').show();
        if (usertype === 'api') {
            $('#select_all_checkbox').show();
            $('.onoffswitch-checkbox').prop('checked', false).css({"cursor": "pointer", "pointer-events": "auto"});
            $('.onoffswitch-checkbox-userreport').prop('checked', true).css({"cursor": "not-allowed", "pointer-events": "none"});
            $('.active_user_access_class').addClass('badge badge-danger-inverse').removeClass('badge badge-success-inverse');
        }
    },
    defaultMethodAccess: function () {
        if (!$('#users_id').val() && $('#apiUser').prop('checked')) PosnicPro.users.renderRoleOptions('', true);
        $('#apiUser').prop('checked', false);
        $('#normalUser').prop('checked', true);
        $('.onoffswitch-checkbox').prop('checked', false).css({"cursor": "pointer", "pointer-events": "auto"});
        $('.onoffswitch-checkbox-userreport').prop('checked', true).css({"cursor": "not-allowed", "pointer-events": "none"});
        $('.active_user_access_class').addClass('badge badge-danger-inverse').removeClass('badge badge-success-inverse');
        $('.hide_show_user_api,.apiAccessLabel').hide();
        $('.hide_show_user_password,.adminAccessLabel').show();
    },
    apiMethodAccess: function () {
        // Don't clear checkboxes if we're editing an existing user
        if (PosnicPro.users._isEditingUser) {
            return;
        }
        $('#select_all_checkbox').show();
        PosnicPro.users.roleRequest = null;
        $('#user_role_id').val('').prop('disabled', false).removeAttr('aria-busy');
        PosnicPro.users.applyRoleToForm('');
        $('#adminUser,#normalUser').prop('checked', false);
        $('#apiUser').prop('checked', true).css({"cursor": "pointer", "pointer-events": "auto"});
        $('.onoffswitch-checkbox').prop('checked', false).css({"cursor": "pointer", "pointer-events": "auto"});
        $('.active_user_access_class').addClass('badge badge-danger-inverse').removeClass('badge badge-success-inverse');
        $('.hide_show_user_api,.apiAccessLabel').show();
        $('.hide_show_user_password,.adminAccessLabel').hide();
        PosnicPro.users.generateApiKey();
    },
    /*profile user image upload form*/

    profileImageFormSubmit: function () {
        if ($('#name_users').val() !== '') {
            var file_data = $("#profile_file").prop("files")[0];
            var data = new FormData();
            data.append("ImageUser", file_data);
            PosnicPro.requestImage('POST', "users/uploadUserImage", data, false, function (response) {
                if (response.type === 'success') {
                    let username = $('#editableusername').text();
                    let lastname = $('#editablelastname').text();
                    PosnicPro.users.updateUserImage(response.data, username, lastname);
                }
                PosnicPro.alert(response.type, response.message);
            });
            return false;
        }
    },
    updateUserImageform: function () {
        var id = PosnicPro.local.get('sid');
        PosnicPro.get('users/' + id, function (response) {
            if (response.type === 'success') {
                $(".infobar-settings-sidebar-overlay").css({"background": "rgba(0,0,0,0.4)", "position": "fixed"});
                $("#infobar-settings-sidebar-profile-details").addClass("sidebarview");
                var data = response.data;
                $('#profile_value_check').val('');
                $('.profile_username').val(data.firstname).html(data.firstname);
                $('#editableusername').editable('setValue', data.firstname);
                $('#editablelastname').editable('setValue', data.lastname);
                $('.profile_useremail').val(data.email).html(data.email);
                var image_path = (data.image !== "user.svg") ? data.image : 'static/images/default/' + data.image;
                $('#profile_image_upload').attr('src', image_path).width('205px').height('160px');
                $('#get_profile_image_value').val(data.image);
                $.each(data.access, function (page, val) {
                    $.each(val, function (mode, access) {
                        if (access === true) {
                            $('#' + page + '_' + mode + '_access').removeClass('badge-danger').addClass('badge-success');
                            $('#' + page + '_' + mode + '_chk').removeClass('fa-times').addClass('fa-check');
                        }
                    });
                });
            } else {
                PosnicPro.alert(response.type, response.message);
            }
        });
    },
    /*Update user image here*/
    updateUserImage: function (user_img, username, lastname) {
        var params = {
            url: 'users/userProfile',
            data: JSON.stringify({
                image: user_img,
                name: username,
                lastname: lastname
            })
        };
        PosnicPro.post(params, function (response) {
            if (response.type === 'success') {
                var data = response.data;
                var image_path = (data.imagename !== "user.svg") ? data.imagename : 'static/images/default/' + data.imagename;
                $('.profile-img').attr('src', image_path);
                $("#user-image").attr('src', image_path);
                var nameSet = data.firstname + ' ' + data.lastname;
                PosnicPro.local.set('userimage', data.imagename);
                PosnicPro.local.set('userfirstname', response.data['firstname']);
                PosnicPro.local.set('userlastname', response.data['lastname']);
                $('.user-name').html(nameSet);
                $('#profile_img').modal('hide');
                $('#profile_value_check').val('');
                PosnicPro.alert(response.type, response.message);
            } else {
                PosnicPro.alert(response.type, response.message);
            }
        }, function (xhr) {
            var response = jQuery.parseJSON(xhr.responseText);
            PosnicPro.alert(response.type, response.message);
        });
    },
    removePopupUserImage: function () {
        $('#deleteUserImagePopup').modal('show');
    },
    removeProfileImage: function () {
        var image_value = $('#get_profile_image_value').val();
        var params = {
            url: 'users/userImageDelete',
            data: JSON.stringify({data: image_value})
        };
        PosnicPro.delete(params, function (response) {
            if (response.type === 'success') {
                var image_path = 'static/images/default/user.svg';
                $('#profile_image_upload,#user-image').attr('src', image_path);
                $('#get_profile_image_value').val('user.svg');
                PosnicPro.local.set('userimage', 'user.svg');
                $('#profile_value_check').val('');
                $('#deleteUserImagePopup').modal('hide');
            }
            PosnicPro.alert(response.type, response.message);
        }, function (xhr) {
            var response = jQuery.parseJSON(xhr.responseText);
            PosnicPro.alert(response.type, response.message);
        });
    },
    removeUserImage: function () {
        var image_value = $('#get_user_image_value').val();
        var id = $('#users_id').val();
        var params = {
            url: 'users/userImageDelete',
            data: JSON.stringify({data: image_value, id: id})
        };
        PosnicPro.delete(params, function (response) {
            if (response.type === 'success') {
                var image_path = 'static/images/default/user.svg';
                $('#user_image_upload,#user-image,#profile_image_upload').attr('src', image_path);
                $('#get_user_image_value,#image_upload_file_user,#logo_user').val('user.svg');
                PosnicPro.local.set('userimage', 'user.svg');
                $('#user_value_check').val('');
            }
            PosnicPro.alert(response.type, response.message);
        }, function (xhr) {
            var response = jQuery.parseJSON(xhr.responseText);
            PosnicPro.alert(response.type, response.message);
        });
    },
    changeUserPassword: function () {
        var regexPassword = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&])[A-Za-z\d@$!%*?&]{8,20}$/;
        var new_password = $('#retype_new_password').val();
        var confirm_password = $('#update_new_password').val();
        if ((regexPassword.test(confirm_password)) && (regexPassword.test(new_password))) {
            if (new_password === confirm_password) {
                var params = {
                    url: 'users/updateNewPassword',
                    data: JSON.stringify(PosnicPro.getFormData($('#forgotpassword_form')))
                };
                PosnicPro.post(params, function (resultData) {
                    if (resultData.type === 'success') {
                        PosnicPro.alert(resultData.type, resultData.message);
                        setTimeout(function () {
                            location.href = "/login.html";
                        }, 1000);
                    } else if (resultData.type === 'exist') {
                        PosnicPro.alert('error', resultData.message);
                        setTimeout(function () {
                            location.href = "error-404.html";
                        }, 1000);
                    } else {
                        PosnicPro.alert(resultData.type, resultData.message);
                    }
                });
            } else {
                PosnicPro.alert('error', PosnicPro.i18n.t('lang_passwords_do_not_match', 'Passwords do not match.'));
                $('#update_new_password').focus();
            }
        } else {
            PosnicPro.alert('error', PosnicPro.i18n.t('lang_fill_in_the_required_fields', 'Fill in the required fields.'));
        }
    },
    /*Change user account password*/
    changePassword: function () {
        var regexPassword = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&])[A-Za-z\d@$!%*?&]{8,20}$/;
        var confirm_password = $('#confirm_password').val();
        var new_password = $('#new_password').val();
        if ((regexPassword.test(confirm_password)) && (regexPassword.test(new_password))) {

            var params = {
                url: 'setting/changePassword',
                data: JSON.stringify(PosnicPro.getFormData($('#changed_password')))
            };
            PosnicPro.post(params, function (response) {
                if (response.type === 'success') {
                    $('#changePasswordView').modal('toggle');
                    $('#password_new').modal('hide');
                    $('#session-timeout-dialog').modal('show');
                    $.sessionTimeout({
                        message: '',
                        keepAliveUrl: 'dashboard.html',
                        redirUrl: 'logout.html',
                        warnAfter: 5000, // 5 Seconds 
                        redirAfter: 5010, // 20 Seconds 
                        ignoreUserActivity: true,
                        countdownMessage: 'Redirecting in 5 seconds.',
                        countdownBar: true,
                        onRedir: function () {
                            PosnicPro.users.logoutCheck()
                        }
                    });
                }
                PosnicPro.alert(response.type, response.message);
            }, function (xhr) {
                var response = jQuery.parseJSON(xhr.responseText);
                PosnicPro.alert(response.type, response.message);
            });
            return false;
        }
    },
    createCookie: function (name, value, days) {
        var expires;
        if (days) {
            var date = new Date();
            date.setTime(date.getTime() + (days * 30 * 24 * 60 * 60 * 1000));
            expires = "; expires=" + date.toGMTString();
        } else {
            expires = "";
        }
        document.cookie = encodeURIComponent(name) + "=" + encodeURIComponent(value) + expires + "; path=/";
    },
    readCookie: function (name) {
        var nameEQ = encodeURIComponent(name) + "=";
        var ca = document.cookie.split(';');
        for (var i = 0; i < ca.length; i++) {
            var c = ca[i];
            while (c.charAt(0) === ' ')
                c = c.substring(1, c.length);
            if (c.indexOf(nameEQ) === 0)
                return decodeURIComponent(c.substring(nameEQ.length, c.length));
        }
        return null;
    },
    generateApiKey: function () {
        var bytes = new Uint8Array(20);
        window.crypto.getRandomValues(bytes);
        var apikey = Array.from(bytes, function (byte) {
            return byte.toString(16).padStart(2, '0');
        }).join('');
        $('#users_api').val(apikey);
    },
    showPermissionError: function (message) {
        var error = $('#checkbox_error').text(message || PosnicPro.i18n.t('lang_permission_is_required', 'Permission is required')).addClass('error').attr({ role: 'alert', tabindex: '-1' }).show();
        var access = $('#click_collapse').closest('.accordion');
        access.prepend(error);
        $('#user_form_upload').trigger('record-reveal', [error[0]]);
        access.find('.collapse').addClass('show');
        error[0].focus();
        error[0].scrollIntoView({ block: 'nearest' });
    },
    clickNormalForm: function () {
        if ($('#user_role_id').prop('disabled')) {
            PosnicPro.users.showPermissionError(PosnicPro.i18n.t('lang_could_not_load_roles', 'Could not load roles.'));
            return;
        }

        var validator = $("#user_form_upload").validate({
            // Tabs and Select2 hide real required controls. Only omit the API account fields.
            ignore: 'input[type="hidden"], :disabled, #app_name, #users_api',
            errorPlacement: function (error, element) {
                var select = element.next('.select2');
                error.insertAfter(select.length ? select : element);
            },
            errorClass: 'error error_users',
            highlight: function (element, errorClass) {
                $(element).css("border-color", "#f9616d");
            },
            unhighlight: function (element, errorClass) {
                $(element).css("border-color", "#eae8e8");
            },
            rules: {
                firstname: {
                    required: true,
                    lettersonly: true,
                    minlength: 3,
                    maxlength: 20

                },
                lastname: {
                    lettersonly: true,
                    minlength: 3,
                    maxlength: 20

                },
                name: {
                    required: true,
                    maxlength: 30,
                    username: true

                },
                password: {
                    required: true,
                    minlength: 8,
                    maxlength: 20
                },
                retype_password: {
                    required: true,
                    maxlength: 20,
                    equalTo: "#users_password"
                },
                branch_id: {
                    required: true
                },
                email: {
                    required: true,
                    maxlength: 250
                },
                usertype: {
                    required: true
                }
            },
            messages: {
                firstname: {
                    required: "Enter the first name",
                    minlength: "Firstname must be at least 3 Characters",
                    maxlength: "Firstname should not be more than 20 characters"
                },
                lastname: {
                    required: "Enter the last name",
                    minlength: "Last Name must be at least 3 Characters",
                    maxlength: "Lastname should not be more than 20 characters"
                },
                name: {
                    required: "Enter the username",
                    minlength: "UserName must be at least 6 Characters",
                    maxlength: "UserName should not be more than 30 characters"
                },
                password: {
                    required: "Enter a password",
                    minlength: "Password must be at least 8 characters",
                    maxlength: "Password should not be more than 20 characters"
                },
                retype_password: {
                    required: "Type the password again",
                    minlength: "Password must be at least 8 characters",
                    maxlength: "Password should not be more than 20 characters",
                    equalTo: "Passwords do not match. Enter the same password in both fields."
                },
                email: {
                    required: "Enter the email address",
                    minlength: "Password must be at least 8 characters",
                    maxlength: "Password should not be more than 20 characters"
                },
                branch_id: {
                    required: "Choose a shop"
                },
                usertype: {
                    required: "Choose a user type"
                }
            }
        });
        jQuery.validator.addMethod("lettersonly", function (value, element) {
            return this.optional(element) || /^[a-z\s]+$/i.test(value);
        }, "Use letters, numbers and spaces only");
        var valid = $('#user_form_upload').valid();
        var checked = $("#user_form_upload .onoffswitch-checkbox[data-id]:checked, #user_form_upload .pos-action-box:checked").length;
        $('#user_save_errors').remove();
        if (!checked) PosnicPro.users.showPermissionError();
        else $('#checkbox_error').text('').removeClass('error').hide();
        if (!valid || !checked) {
            var summary = $('<div id="user_save_errors" class="alert alert-danger" role="alert" tabindex="-1"></div>');
            (validator.errorList || []).forEach(function (item) {
                $('<div>').text(item.message).appendTo(summary);
            });
            if (!checked) $('<div>').text($('#checkbox_error').text()).appendTo(summary);
            $('#user_form_upload .record-actions').before(summary);
            // Field errors take priority, but the summary also explains missing access.
            if (!valid && validator.errorList && validator.errorList.length) {
                var first = validator.errorList[0].element;
                $('#user_form_upload').trigger('record-reveal', [first]);
                var focus = $(first).next('.select2').find('.select2-selection')[0] || first;
                focus.focus();
                focus.scrollIntoView({ block: 'nearest' });
            }
            return;
        }
        PosnicPro.users.userForm();
    },
    clickApiForm: function () {
        $("#app_name,#users_api").on('keyup', function () {
            if ($("#app_name").val().length >= 3) {
                $("#app_name").css('border-color', 'rgba(0,0,0,0.03)');
                $("#error_app_name").hide();
            }
            if ($("#users_api").val().length >= 30) {
                $("#users_api").css('border-color', 'rgba(0,0,0,0.03)');
                $("#error_users_api").hide();
            }
        });
        if ($("#app_name").val() !== '' || $("#users_api").val() !== '') {

            if ($("#app_name").val().length <= 2) {
                $("#error_app_name").show();
                $("#error_app_name").html('<label for="app_name" class="error" style=""><lang class="lang_app_name_must_be_at_least_3_characters">App Name must be at least 3 Characters</lang></label>');
                $("#app_name").css('border-color', 'rgb(249, 97, 109)').focus();
            } else if ($("#users_api").val().length <= 29 && !( $("#users_id").val() && !$("#users_api").val() )) {
                $("#error_users_api").show();
                $("#error_users_api").html('<label for="app_name" class="error" style=""><lang class="lang_api_key_must_be_at_least_30_characters">Api key must be at least 30 Characters</lang></label>');
                $("#users_api").css('border-color', 'rgb(249, 97, 109)').focus();
            } else {
                $("#error_app_name,#error_users_api").hide();
                var checked = $("#user_form_upload .onoffswitch-checkbox[data-id]:checked, #user_form_upload .pos-action-box:checked").length;
                if (checked > 0) {
                    $("#checkbox_error").text("").removeClass('error');
                    PosnicPro.users.userForm();
                } else {
                    PosnicPro.users.showPermissionError();
                }

            }
        } else {

            if ($("#app_name").val() === '') {
                $("#error_app_name").show();
                $("#error_app_name").html('<label for="app_name" class="error" style=""><lang class="lang_app_name_must_be_at_least_3_characters">App Name must be at least 3 Characters</lang></label>');
                $("#app_name").css('border-color', 'rgb(249, 97, 109)').focus();
            }
            if ($("#users_api").val() === '' && !$("#users_id").val()) {
                $("#error_users_api").show();
                $("#error_users_api").html('<label for="app_name" class="error" style=""><lang class="lang_api_key_must_be_at_least_30_characters">Api key must be at least 30 Characters</lang></label>');
                $("#users_api").css('border-color', 'rgb(249, 97, 109)').focus();
            }
        }
    },
    userClearForm: function () {
        $('#user_password_change_row').prop('hidden', true);
        PosnicPro.users.setPasswordEditing(true);
        $('#user_save_errors').remove();
        $('#checkbox_error').text('').removeClass('error').hide();
        $("#branchtype").select2({
            placeholder: "Select branch"
        });
//        $("#choose_register > option").prop("selected", false);
//        $("#choose_register").select2({
//            placeholder: "Select Register"
//        });
        PosnicPro.local.set("register_ids", '');
        var branch_id_set = PosnicPro.local.get('branch_id_set');
        $('#branchtype').select2('val', [branch_id_set]);
        //var branchId = [branch_id_set];
        //PosnicPro.getBranchRegisterList(branchId);
        $("#user_image_upload").attr('src', 'static/images/default/user.svg');
        $('#logo_user').val('user.svg');
        $('.password_clear').val('');
        $(".user-text-clear").val('');
        $('#normalUser').prop('checked', true);
        $('#defaultMethod').prop('checked', true);
        $('#admin_table').hide();
        $('#users_id').val('');
        $('#user_value_check').val('');
        $(".hide_show_user_api,.apiAccessLabel").hide();
        $(".hide_show_user_password,.adminAccessLabel").show();
        $('.onoffswitch-checkbox,.read-selectall-only,.read-selectall,.write-selectall,.delete-selectall').prop('checked', false).css({"cursor": "pointer", "pointer-events": "auto"});
        $('.read-selectall-label,.write-selectall-label,.delete-selectall-label').addClass('badge-danger-inverse');
        $('.read-selectall-label,.write-selectall-label,.delete-selectall-label,.write-select-only-label').removeClass('badge-success-inverse');
        $('#ActiveMethod').prop('checked', true);
        PosnicPro.users.renderRoleOptions('', true);
        $('.error_users').css('display', 'none');
    },
    accountGoToWebsiteURL: function () {
        var params = {
            url: 'users/ssoClientLogin'
        };
        PosnicPro.post(params, function (response) {
            var data = response.data;
            window.open(data, '_blank');
        }, function (xhr) {
            var response = jQuery.parseJSON(xhr.responseText);
            PosnicPro.alert(response.type, response.message);
        });
    }
};
PosnicPro.usersdetails = {

    usersdetailsTable: function (type) {
        PosnicPro.appendReportTableBody('usersdetails');
        var loader = $(".loader-useractivity");
        $("<div class='loadingSpinner'></div>").appendTo(loader);
        var table = $('#view_usersdetails');
        if ($('a#view_users_page').hasClass('active')) {
            var branch = [];
            branch.push(PosnicPro.local.get("branch_id_set"));
        } else {
            var branch = $("#user_branch_value").val()
        }
        if (type === 'userreportexport') {
            var per_page = table.data('total');
        } else {
            var current_page = table.data('current_page');
            var per_page = $('#view_usersdetails_per_page').val();
        }
        let user_id = currentHash.split('/');
        var data = {
            page: current_page,
            limit: per_page,
            user_id: user_id[1],
            branch: branch
        };
        var params = {
            url: 'sales/userSalesDetails',
            data: data
        };
        PosnicPro.get(params, function (response) {
            if (response.type === 'success') {
                if (type !== 'userreportexport') {
                    table.data('total', response.data.table.data.total);
                    table.data('total_pages', response.data.table.data.total_pages);
                    table.data('current_page', response.data.table.data.current_page);
                    table.data('per_page', response.data.table.data.per_page);
                    PosnicPro.paging(response.data.table.data.total_pages, response.data.table.data.current_page);
                    table.children('tbody').text('');
                    $('#view_usersdetails_total,.users_details_noofsale').text(response.data.table.data.total);
                    var row_total = (table.data('current_page') - 1) * table.data('per_page') + 1;
                    $('#view_usersdetails_page_total').text(row_total);
                    var page_totals = (table.data('current_page') - 1) * table.data('per_page');
                    $('#view_usersdetails_page_perpage_total').text(page_totals + response.data.table.data.list.length);
                    var currency = PosnicPro.local.get('currencySign');
                    var rowTotal = response.data.table.data.total;
                    if (rowTotal === 0) {
                        $('.useractivity_content').hide();
                        $('#useractivity_img_hide').show();
                    } else {
                        $('#useractivity_img_hide').hide();
                        $('.useractivity_content').show();
                    }
                    for (var i = 0; i < response.data.table.data.list.length; i++) {
                        var row = response.data.table.data.list[i];
                        var row_no = (table.data('current_page') - 1) * table.data('per_page') + i + 1;
                        var updateDate = PosnicPro.convertDate(row.string_date);
                        var trow = '<tr> <td scope="row">' + row_no + '</td> <td>' + row.sales_id + '</td> <td class="export-date">' + updateDate + '</td> <td class="text-right">' + currency + '&nbsp;<span class="number">' + row.sales_total + '</span></td></tr>';
                        $('#view_usersdetails').children('tbody').append(trow);
                        $('span.number').number(true, 2);
                    }
                    var total = 0;
                    if (response.data.total.length !== 0) {
                        total = response.data.total[0];
                    }
                    $('.users_details_totalsale').number(total, 2);
                    $('.users_details_avgsale').html('0.00');
                    if (total > 0) {
                        var avg = (total / response.data.table.data.total);
                        $('.users_details_avgsale').number(avg, 2);
                    }
                } else {
                    var usersalesreport = [];
                    data = response.data.table.data.list;
                    $(data).each(function (key, val) {
                        var date = PosnicPro.convertDate(val.string_date);
                        var Date = date;
                        var Salesid = val.sales_id;
                        var Total = val.sales_total;
                        usersalesreport.push({SalesId: Salesid, Date: Date, Amount: Total});
                    });
                    PosnicPro.JSONToCSVConvertor(usersalesreport, 'user-sales-reports', true);
                    PosnicPro.usersdetails.usersdetailsTable();
                }
            }
            loader.find(".loadingSpinner:first").remove();
        }, function (xhr) {
            var response = jQuery.parseJSON(xhr.responseText);
            PosnicPro.alert(response.type, response.message);
        });
    },
    userdetailsreportexport: function (index) {
        var type = $(index).data('id');
        PosnicPro.usersdetails.usersdetailsTable(type);
    }
};
$(".onoffswitch-checkbox").click(function () {
    $("#checkbox_error").text("").removeClass('error');
    if ($("#adminUser").is(":checked")) {
        $(this).prop('checked', true).css({"cursor": "not-allowed", "pointer-events": "none"});
        $('.active_user_access_class').addClass('badge-success-inverse').removeClass('badge-danger-inverse');
        return false;
    }
    $('#all_read, #all_write, #all_delete').prop('checked', false);
    if ($('.read-selectall:checked').length == $('.read-selectall').length) {
        $('#all_read').prop('checked', true);
    } else {
        $('#all_read').prop('checked', false);
    }
    if ($(this).is(':checked')) {
        $(this).next('label').addClass('badge-success-inverse').removeClass('badge-danger-inverse');
        var module = $(this).data("id");
        var readSelectVal = $('input:checkbox.read-selectall:checked').length;
        (readSelectVal == '11') ? $('.read-selectall-only').prop('checked', true) : $('.read-selectall-only').prop('checked', false);
        var writeSelectVal = $('input:checkbox.write-select_only:checked').length;
        var deleteSelectVal = $('input:checkbox.delete-select_only:checked').length;
        (deleteSelectVal == '7') ? $('.delete-selectall_only').prop('checked', true) : $('.delete-selectall_only').prop('checked', false);
        (writeSelectVal == '7') ? $('.write-selectall_only').prop('checked', true) : $('.write-selectall_only').prop('checked', false);
        if ($('#' + module + '_write').is(':checked') || $('#' + module + '_delete').is(':checked')) {
            $('#' + module + '_read').prop('checked', true).css({"cursor": "not-allowed", "pointer-events": "none"});
            $('#' + module + '_read').next('label').addClass('badge-success-inverse').removeClass('badge-danger-inverse');
        }
    } else {
        var readSelectVal = $('input:checkbox.read-selectall:checked').length;
        (readSelectVal == '11') ? $('.read-selectall-only').prop('checked', true) : $('.read-selectall-only').prop('checked', false);
        var writeSelectVal = $('input:checkbox.write-select_only:checked').length;
        var deleteSelectVal = $('input:checkbox.delete-select_only:checked').length;
        (deleteSelectVal == '7') ? $('.delete-selectall_only').prop('checked', true) : $('.delete-selectall_only').prop('checked', false);
        (writeSelectVal == '7') ? $('.write-selectall_only').prop('checked', true) : $('.write-selectall_only').prop('checked', false);
        $(this).next('label').addClass('badge-danger-inverse').removeClass('badge-success-inverse');
        var module = $(this).data("id");
        if ($('#' + module + '_write').is(':unchecked') && $('#' + module + '_delete').is(':unchecked')) {
            $('#' + module + '_read').css({"cursor": "pointer", "pointer-events": "auto"});
        }
    }

});
$('#all_read').click(function () {
    $("#checkbox_error").text("").removeClass('error');
    if ($(this).is(':checked')) {
        $('.read-selectall,.read-selectall-only').prop('checked', true);
        $('.read-selectall-label').addClass('badge-success-inverse').removeClass('badge-danger-inverse');
        if ($('.delete-selectall').is(':checked') || $('.write-selectall').is(':checked')) {
            var el = $('.delete-selectall,.write-selectall');
            for (var i = 0; i < el.length; i++) {
                if ($(el[i]).is(":checked")) {
                    var module = $(el[i]).data("id");
                    $('#' + module + '_read').prop('checked', true).css({"cursor": "not-allowed", "pointer-events": "none"});
                    $('#' + module + '_read').next('label').addClass('badge-success-inverse').removeClass('badge-danger-inverse');
                }
            }
        }
    } else {
        $('.read-selectall,.read-selectall-only').prop('checked', false);
        $('.read-selectall-label').css({"cursor": "not-allowed", "pointer-events": "none"});
        $('.read-selectall-label').removeClass('badge-success-inverse').addClass('badge-danger-inverse');
        if ($('.delete-selectall').is(':checked') || $('.write-selectall').is(':checked')) {
            var el = $('.read-selectall,.delete-selectall,.write-selectall');
            for (var i = 0; i < el.length; i++) {
                if ($(el[i]).is(":checked")) {
                    var module = $(el[i]).data("id");
                    $('#' + module + '_read').prop('checked', true).css({"cursor": "not-allowed", "pointer-events": "none"});
                    $('#' + module + '_read').next('label').addClass('badge-success-inverse').removeClass('badge-danger-inverse');
                }
            }
            var ml = $('.read-selectall');
            for (var i = 0; i < ml.length; i++) {
                if ($(ml[i]).is(":checked")) {
                } else {
                    var module = $(ml[i]).data("id");
                    $('#' + module + '_read').prop('checked', false).css({"cursor": "pointer", "pointer-events": "auto"});
                }
            }
        }
    }
});
$('#all_write').click(function () {
    $("#checkbox_error").text("").removeClass('error');
    if ($(this).is(':checked')) {
        $('.write-selectall').prop('checked', true);
        $('.write-selectall-label').addClass('badge-success-inverse').removeClass('badge-danger-inverse');
        $('.write-select-only').css({"cursor": "pointer", "pointer-events": "auto"});
        if ($('.write-selectall').is(':checked')) {
            var el = $('.write-selectall');
            for (var i = 0; i < el.length; i++) {
                if ($(el[i]).is(":checked")) {
                    var module = $(el[i]).data("id");
                    $('#' + module + '_read').prop('checked', true).css({"cursor": "not-allowed", "pointer-events": "none"});
                    $('#' + module + '_read').next('label').addClass('badge-success-inverse').removeClass('badge-danger-inverse');
                }
            }
        }

    } else {
        $('.write-selectall').prop('checked', false);
        $('.write-selectall-label').removeClass('badge-success-inverse').addClass('badge-danger-inverse');
        if ($('.delete-selectall').is(':checked')) {
            var el = $('.delete-selectall');
            for (var i = 0; i < el.length; i++) {
                if ($(el[i]).is(":checked")) {
                    var module = $(el[i]).data("id");
                    $('#' + module + '_read').prop('checked', true).css({"cursor": "not-allowed", "pointer-events": "none"});
                    $('#' + module + '_read').next('label').addClass('badge-success-inverse').removeClass('badge-danger-inverse');
                }
            }
        }

    }
});
$('#all_delete').click(function () {
    $("#checkbox_error").text("").removeClass('error');
    if ($(this).is(':checked')) {
        $('.delete-selectall').prop('checked', true);
        $('.delete-selectall-label').addClass('badge-success-inverse').removeClass('badge-danger-inverse');
        if ($('.delete-selectall').is(':checked')) {
            var el = $('.delete-selectall');
            for (var i = 0; i < el.length; i++) {
                if ($(el[i]).is(":checked")) {
                    var module = $(el[i]).data("id");
                    $('#' + module + '_read').prop('checked', true).css({"cursor": "not-allowed", "pointer-events": "none"});
                    $('#' + module + '_read').next('label').addClass('badge-success-inverse').removeClass('badge-danger-inverse');
                }
            }
        }
    } else {
        $('.delete-selectall').prop('checked', false);
        $('.delete-selectall-label').removeClass('badge-success-inverse').addClass('badge-danger-inverse');
        if ($('.write-selectall').is(':checked')) {
            var el = $('.write-selectall');
            for (var i = 0; i < el.length; i++) {
                if ($(el[i]).is(":checked")) {
                    var module = $(el[i]).data("id");
                    $('#' + module + '_read').prop('checked', true).css({"cursor": "not-allowed", "pointer-events": "none"});
                    $('#' + module + '_read').next('label').addClass('badge-success-inverse').removeClass('badge-danger-inverse');
                }
            }
        }
    }
});
$('.write-selectall_only,.delete-selectall_only').click(function () {
    if ($('#all_write').is(':unchecked') && $('#all_delete').is(':unchecked')) {
        var module = $(this).data("id");
        var el = $('.write-selectall,.delete-selectall');
        for (var i = 0; i < el.length; i++) {
            if ($(el[i]).is(":unchecked")) {
                var module = $(el[i]).data("id");
                $('#' + module + '_read').css({"cursor": "pointer", "pointer-events": "auto"});
            }
        }
    }
});
$('input[name="user_admin_chk[]"]').click(function () {
    if (!$(this).is(':checked')) {
        return false;
    } else {
        return false;
    }
});
$(document).ready(function () {
    $('.select2-container .select2-selection--multiple').css('min-height', '55px');
    $("#changed_password").validate({
        highlight: function (element, errorClass) {
            $(element).css("border-color", "#f9616d");
        },
        unhighlight: function (element, errorClass) {
            $(element).css("border-color", "#eae8e8");
        },
        errorPlacement: function (error, element) {
            var placement = element.closest('.input-group');
            if (!placement.get(0)) {
                placement = element;
            }
            placement.after(error);
        },
        rules: {
            old_password: {
                required: true
            },
            new_password: {
                required: true,
                minlength: 8,
                strong_password: true,
                maxlength: 20
            },
            confirm_password: {
                required: true,
                minlength: 8,
                maxlength: 20,
                equalTo: "#new_password"
            }
        },
        messages: {
            old_password: {
                required: "Enter Your Current Password"
            },
            new_password: {
                required: "Enter New Password",
                minlength: "Password must be at least 8 characters",
                maxlength: "Password should not be more than 20 characters"
            },
            confirm_password: {
                required: "Enter Confirm Password",
                minlength: "Password must be at least 8 characters",
                maxlength: "Password should not be more than 20 characters",
                equalTo: "Not match confirm Password"
            }
        }
    });
    $("#changed_password").submit(function (event) {
        event.preventDefault();
        if ($('#changed_password').valid()) {            // checks form for validity
            PosnicPro.users.changePassword();
        }
    });
    if ($("#user_access").is(":checked")) {
        $("#usersAccess").val(true);
        $("#active_class_add").addClass('badge badge-success-inverse');
        $("#deactive_class_add").removeClass('badge badge-danger-inverse');
    } else {
        $("#usersAccess").val(false);
        $("#deactive_class_add").addClass('badge badge-danger-inverse');
        $("#active_class_add").removeClass('badge badge-success-inverse');
    }

    $("#user_access").click(function () {
        var checked = $("#user_access").attr('checked');
        if (checked) {
            $("#usersAccess").val(false);
            $("#user_access").attr('checked', false);
            $("#deactive_class_add").addClass('badge badge-danger-inverse');
            $("#active_class_add").removeClass('badge badge-success-inverse');
        } else {
            $("#usersAccess").val(true);
            $("#user_access").attr('checked', true);
            $("#active_class_add").addClass('badge badge-success-inverse');
            $("#deactive_class_add").removeClass('badge badge-danger-inverse');
        }

    });
    $(".uploadprofileimage").validate({
        highlight: function (element, errorClass) {
            $(element).css("border-color", "#f9616d");
        },
        unhighlight: function (element, errorClass) {
            $(element).css("border-color", "#eae8e8");
        },
        rules: {
            name_users: {
                required: true,
                minlength: 3,
                maxlength: 20
            }
        },
        messages: {
            name_users: {
                required: "Enter a name",
                minlength: "Name must be at least 3 characters",
                maxlength: "Name should not be more than 20 characters"
            }
        }
    });
    $(".uploadprofileimage").submit(function (event) {
        event.preventDefault();
        if ($('.uploadprofileimage').valid()) {            // checks form for validity
            if ($('#profile_value_check').val() !== '') {
                PosnicPro.users.profileImageFormSubmit();
            } else {
                let image = $('#get_profile_image_value').val();
                let username = $('#editableusername').text();
                let lastname = $('#editablelastname').text();
                PosnicPro.users.updateUserImage(image, username, lastname);
            }

        }
    });
});
// The user editor is a drawer, not a modal, so its controls are wired
// directly: the Choose Register options track the selected branches -
// picking or removing a branch reloads them (keeping current picks).
$(document).on('change', '#branchtype', function () {
    PosnicPro.users.loadRegisterOptions($('#choose_register').val() || []);
});
$('#panel-collapse').find('.panel-default:has(".in")').addClass('panel-primary');
$('#panel-collapse').on('show.bs.collapse', function (e) {
    $(e.target).closest('.panel-default').addClass(' panel-primary');
    $('.collapse').collapse('hide');
}).on('hide.bs.collapse', function (e) {
    $(e.target).closest('.panel-default').removeClass(' panel-primary');
});
$("#users_password").on("input", function () {
    $("#check_password").val('yes');
});
$(function () {
    $('#search_user_name').autocomplete({
        deferRequestBy: 120,
        lookup: function (query, done) {
            var result = {};
            var suggestions = [];
            var params = {
                url: 'users/getUserAjaxList',
                data: { query: query }
            };
            PosnicPro.get(params, function (response) {
                $.map(response.data.suggestions, function (dataItem) {
                    suggestions.push({"value": dataItem.name, "data": dataItem});
                });
                result["suggestions"] = suggestions;
                done(result);
            }, function (xhr) {
                var response = jQuery.parseJSON(xhr.responseText);
                PosnicPro.alert(response.type, response.message);
            });
        },
        autoSelectFirst: true,
        onSelect: function (suggestion) {
            $('#search_user_id').val(suggestion.data.id);
            $('#search_register_id').val(suggestion.data.registerid);
            $('#search_register_name').val(suggestion.data.registername);
        }
    });
});
$('#upload_file_user').change(function () {
    $('#get_user_image_value').val(this.files && this.files.length ? this.files[0].name.split('.')[0] : '');
    $('#image_upload_file_user').val(this.files[0].name);
    $('#user_value_check').val(this.files[0].name);
});
$('#profile_file').change(function () {
    $('#profile_value_check').val(this.files[0].name);
});
$("#password_close").click(function (element, errorClass) {
    var validator = $("#changed_password").validate();
    validator.resetForm();
    $('.pass_valid').css("border-color", "#eae8e8");
});
$("#clicksubmit").click(function () {
    var usertype = $("input[name='usertype']:checked").val();
    if (usertype !== 'api') {
        PosnicPro.users.clickNormalForm();
    } else {
        PosnicPro.users.clickApiForm();
    }
});
$('#user_form_upload').on('submit.recordUser', function (event) {
    event.preventDefault();
    $('#clicksubmit').trigger('click');
});
$('#click_collapse').click(function () {
    $(this).find('#change_collapse_icon').toggleClass('feather icon-chevron-down feather icon-chevron-up');
});
$('#branchtype').on("select2:select", function () {
    PosnicPro.local.set("register_ids", '');
//    var branchId = $("#branchtype").val();
//    PosnicPro.getBranchRegisterList(branchId);
}).trigger('change');
$('#branchtype').on("select2:unselect", function () {
    PosnicPro.local.set("register_ids", '');
//    var branchId = $("#branchtype").val();
//    PosnicPro.getBranchRegisterList(branchId);
}).trigger('change');
$(document).ready(function () {
    $('.onoffswitch-checkbox,.read-selectall-only,.read-selectall,.write-selectall,.delete-selectall').prop('checked', false);
    $('.read-selectall-label,.write-selectall-label,.delete-selectall-label').addClass('badge-danger-inverse');
});
$('.userimageview').click(function () {
    $('#user_img_popup').modal('show');
});
/*end*/

/* Standard list wiring: Filter button, row click peeks the employee in
   place, row action buttons never also open the row. */
$(document).on('click', '#users_filter_btn', function () {
    PosnicPro.users.mountFilters(true);
    PosnicPro.listFilter.toggle('users');
});
$(document).on('click', '#users_list_rows tr.users-row', function () {
    PosnicPro.users.openDoc($(this).data('id'));
});

/* A recent-sale row in the employee pane opens that bill in Sales history -
   a deliberate navigation, labelled by the row itself. */
$(document).on('click', '#u_doc_sales tr.u-doc-sale-row', function () {
    var id = $(this).data('id');
    if (id) { hasher.setHash('sales/' + id); }
});
