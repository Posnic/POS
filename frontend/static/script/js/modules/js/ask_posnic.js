PosnicPro.askposnic = {
    conversationId: null,
    enabled: false,
    setEnabled: function (enabled) {
        this.enabled = enabled === true;
        $('#ask_feature_notice').toggle(!this.enabled);
        $('[data-ask-entry]').toggle(this.enabled);
        if (!this.enabled) {
            this.checkout = null;
            $('#ask_checkout_payment').remove();
        }
    },
    showDataTablePage: function () {
        window.location.replace('#/dashboard');
    },
    showSettings: function () {
        if (this.settingsLoading) return;
        this.settingsLoading = true;
        this.settingsOpen = true;
        this.admin = false;
        $('#ask_posnic_admin').hide();
        $('#ask_settings_access').show().text(PosnicPro.i18n.t('lang_ask_checking_access', 'Checking access to AI Assist settings…'));
        this.bind();
        this.showAdminTabs(false);
        this.loadStatus();
    },
    showAdminTabs: function (available) {
        $('[data-ask-tab]').not('#ask-tab-models,#ask-tab-history').prop('hidden', !available);
        var modelsSelected = this.preferredSettingsTab === 'models' && !$('#ask-tab-models').prop('hidden');
        this.settingsTab(modelsSelected ? 'models' : available ? (this.preferredSettingsTab || 'general') : 'history');
    },
    settingsTab: function (key, focus) {
        if (['general', 'knowledge', 'access', 'usage', 'schedules', 'models', 'history'].indexOf(key) === -1) return;
        if ($('#ask-tab-' + key).prop('hidden')) return;
        if (key !== 'models' && key !== 'history' && (!this.enabled || !this.admin)) return;
        if (focus) this.preferredSettingsTab = key;
        this.activeSettingsTab = key;
        $('[data-ask-tab]').each(function () {
            var active = $(this).attr('data-ask-tab') === key;
            $(this).attr({ 'aria-selected': String(active), tabindex: active ? '0' : '-1' });
        });
        $('.ask-settings-panel').prop('hidden', true);
        $('#ask-settings-' + key).prop('hidden', false);
        if (focus) $('#ask-tab-' + key).trigger('focus');
        if (key === 'knowledge') this.loadDocuments();
        if (key === 'schedules') this.loadSchedules();
        if (key === 'usage') { PosnicPro.settings.ai.load(); this.loadAudit(); this.loadRecovery(); }
    },
    resetConversation: function () {
        this.conversationId = null;
        $('#ask_posnic_thread,#ask_history_list').empty();
        $('#ask_posnic_welcome').prop('hidden', false);
        $('#ask_history_panel').prop('hidden', true);
        $('#ask_load_history').attr('aria-expanded', 'false');
        $('#ask_posnic_question').val('').trigger('focus');
    },
    esc: function (value) { return $('<span>').text(value == null ? '' : value).html(); },
    add: function (kind, text, data) {
        var self = this;
        var details = '';
        if (data && data.metrics && data.metrics.length) {
            details = '<div class="ask-posnic-metrics">' + data.metrics.map(function (metric) {
                return '<span class="ask-posnic-metric"><strong>' + self.esc(metric.value) + '</strong>' + self.esc(metric.label) + '</span>';
            }).join('') + '</div>';
        }
        if (data && data.source) details += '<span class="ask-posnic-source">Source: ' + self.esc(data.source) + '</span>';
        if (data && data.scope) details += '<span class="ask-posnic-source">' + (Array.isArray(data.scope.outlets) ? 'Outlets: ' + self.esc(data.scope.outlets.map(function (row) { return row.outlet; }).join(', ')) : 'Outlet: ' + self.esc(data.scope.outlet || 'Current outlet')) + (data.scope.from ? ' · ' + self.esc(new Date(data.scope.from).toLocaleString()) + ' to ' + self.esc(new Date(data.scope.to).toLocaleString()) : '') + (data.scope.as_of ? ' · as of ' + self.esc(new Date(data.scope.as_of).toLocaleString()) : '') + '</span>';
        if (data && data.citations && data.citations.length) details += '<span class="ask-posnic-source">Sources: ' + data.citations.map(function (citation, index) { return '<button type="button" class="btn btn-sm btn-link ask-citation" data-id="' + self.esc(citation.document_id) + '" data-revision="' + self.esc(citation.revision) + '" data-chunk="' + self.esc(citation.chunk) + '">[' + (index + 1) + '] ' + self.esc(citation.title + ' · ' + citation.revision + (Array.isArray(citation.pages) && citation.pages.length ? ' · PDF ' + citation.pages.join(', ') : '')) + '</button>'; }).join(' ') + '</span>';
        if (data && data.link) details += '<a class="ask-posnic-source" href="' + self.esc(data.link) + '">Open source page</a>';
        if (data && Array.isArray(data.suggestions)) details += '<div class="ask-posnic-suggestions">' + data.suggestions.slice(0, 3).map(function (question) { return '<button type="button" class="ask-followup" data-question="' + self.esc(question) + '">' + self.esc(question) + '</button>'; }).join('') + '</div>';
        if (data && data.intent === 'low_stock') details += '<button type="button" class="btn btn-sm btn-primary-rgba ask-posnic-action" id="ask_posnic_prepare_po"><lang class="lang_prepare_purchase_order_draft">Prepare purchase order draft</lang></button>';
        if (data && data.action) details += '<button type="button" class="btn btn-sm btn-primary-rgba ask-posnic-action ask-posnic-draft-action" data-action="' + self.esc(data.action.type) + '" data-source="' + self.esc(data.action.source || '') + '" data-lookback-days="' + self.esc(data.action.lookback_days || '') + '" data-coverage-days="' + self.esc(data.action.coverage_days || '') + '">' + self.esc(data.action.label) + '</button>';
        if (kind === 'answer' && data && data.intent) details += '<span class="ask-posnic-feedback"><button type="button" class="btn btn-sm btn-link ask-feedback" data-rating="helpful" data-intent="' + self.esc(data.intent) + '">Helpful</button><button type="button" class="btn btn-sm btn-link ask-feedback" data-rating="not_helpful" data-intent="' + self.esc(data.intent) + '">Not helpful</button></span>';
        $('#ask_posnic_thread').append('<div class="ask-posnic-message ' + kind + '">' + self.esc(text) + details + '</div>');
        if (data && data.action && data.action.lines_text) $('#ask_posnic_thread .ask-posnic-message').last().find('.ask-posnic-draft-action').data('lines', data.action.lines_text);
        $('#ask_posnic_welcome').prop('hidden', true);
        var node = $('#ask_posnic_thread')[0];
        if (node) node.scrollTop = node.scrollHeight;
    },
    ask: function (question) {
        var self = this;
        if (self.asking || !self.enabled) return;
        self.asking = true;
        $('#ask_posnic_progress').prop('hidden', false);
        $('#ask_posnic_form button,#ask_new_conversation,#ask_load_history,#ask_delete_history,#ask_history_list button').prop('disabled', true);
        $('#ask_posnic_thread').attr('aria-busy', 'true');
        self.add('user', question);
        $('#ask_posnic_question').prop('disabled', true);
        PosnicPro.request({ url: 'ask-posnic/ask', method: 'POST', data: JSON.stringify({ question: question, conversation_id: self.conversationId }) }, function (response) {
            self.asking = false;
            self.finishQuestion();
            $('#ask_posnic_question').prop('disabled', false).focus();
            if (response && response.type === 'success' && response.data) {
                self.conversationId = response.data.conversation_id || self.conversationId;
                self.add('answer', response.data.answer, response.data);
                if (response.data.action && response.data.action.type === 'sale_checkout' && response.data.action.lines_text) self.previewSale(response.data.action.lines_text);
            }
            else self.add('answer', response && response.message || 'I could not answer that question.');
        }, function (xhr) {
            self.asking = false;
            self.finishQuestion();
            $('#ask_posnic_question').prop('disabled', false).focus();
            var message = xhr && xhr.responseJSON && xhr.responseJSON.message;
            self.add('answer', message || 'I could not reach the shop data. Please try again.');
        });
    },
    finishQuestion: function () {
        $('#ask_posnic_progress').prop('hidden', true);
        $('#ask_posnic_form button,#ask_new_conversation,#ask_load_history,#ask_delete_history,#ask_history_list button').prop('disabled', false);
        $('#ask_posnic_thread').attr('aria-busy', 'false');
    },
    preferenceFields: function () {
        var roles = {};
        $('.ask-role-group').each(function () {
            roles[this.dataset.roles] = $(this).find('div input:checked').map(function () { return this.value; }).get();
        });
        return {
            store_conversations: $('#ask_pref_history').is(':checked'),
            retention_days: Number($('#ask_pref_retention').val()),
            default_period: $('#ask_pref_period').val(),
            response_language: $('#ask_pref_language').val(),
            help_instructions: $('#ask_help_instructions').val(),
            help_enabled: $('#ask_pref_help').is(':checked'),
            insights_enabled: $('#ask_pref_insights').is(':checked'),
            actions_enabled: $('#ask_pref_actions').is(':checked'),
            roles: roles,
            allowed_actions: $('.ask-allowed-action:checked').map(function () { return this.value; }).get(),
            own_key_semantic: $('#ask_pref_own_semantic').is(':checked'),
            own_key_semantic_budget: Number($('#ask_pref_embedding_budget').val())
        };
    },
    loadStatus: function () {
        var self = this, request = self.statusRequest = {};
        self.preferenceVersion = null;
        PosnicPro.get('ask-posnic/status', function (response) {
            if (request !== self.statusRequest) return;
            var data = response && response.data;
            self.setEnabled(!!data && data.enabled === true);
            self.settingsLoading = false;
            if (!data) {
                $('#ask_posnic_admin').hide();
                $('#ask_settings_access').show().text(PosnicPro.i18n.t('lang_ask_settings_failed', 'Settings could not be loaded. Reopen this page to try again.'));
                return;
            }
            var scope = data.scope && data.scope.license + ':' + data.scope.branch_id + ':' + data.scope.user_id;
            if (self.scope && self.scope !== scope) { self.resetConversation(); $('#ask_supplier_messages').empty(); self.activeSettingsTab = self.preferredSettingsTab = 'general'; }
            self.scope = scope;
            var preferences = data.preferences || {};
            self.preferenceVersion = data.admin && data.preference_version;
            $('.ask-policy-conflict').remove();
            $('button[form="ask_posnic_preferences_form"]').prop('disabled', !self.preferenceVersion);
            var language = $('#ask_pref_language');
            language.find('[data-assist-language]').remove();
            Object.keys(data.response_languages || {}).forEach(function (code) {
                if (code !== 'auto' && code !== 'en')
                    $('<option data-assist-language>').val(code).text(data.response_languages[code]).appendTo(language);
            });
            $('#ask_load_supplier_messages').toggle(data.can_supplier_messages === true);
            if (!data.can_supplier_messages) $('#ask_supplier_messages').empty();
            $('#ask_pref_help').prop('checked', preferences.help_enabled !== false);
            $('#ask_pref_insights').prop('checked', preferences.insights_enabled !== false);
            $('#ask_pref_actions').prop('checked', preferences.actions_enabled !== false);
            $('#ask_pref_history').prop('checked', preferences.store_conversations !== false);
            $('#ask_pref_retention').val(preferences.retention_days || 30);
            $('#ask_retention_summary').text(preferences.retention_days || 30);
            $('#ask_pref_own_semantic').prop('checked', preferences.own_key_semantic === true);
            $('#ask_pref_embedding_budget').val(preferences.own_key_semantic_budget || 1);
            $('#ask_pref_period').val(preferences.default_period || 'today');
            $('#ask_pref_language').val(preferences.response_language || 'auto');
            $('#ask_help_instructions').val(preferences.help_instructions || '');
            $('.ask-role-group').each(function () {
                var roles = (preferences.roles || {})[this.dataset.roles] || [];
                $(this).find('div input').each(function () { this.checked = roles.indexOf(this.value) !== -1; });
            });
            $('.ask-allowed-action').each(function () { $(this).prop('checked', (preferences.allowed_actions || []).indexOf($(this).val()) !== -1); });
            self.admin = data.admin === true;
            self.originalPreferences = self.preferenceFields();
            self.renderFeatureCatalog(data.feature_catalog || []);
            $('#ask_posnic_admin').toggle(self.admin && self.settingsOpen === true);
            $('#ask_settings_access').toggle(!self.admin).text(PosnicPro.i18n.t('lang_ask_owner_settings', 'Only shop owners and administrators can manage these settings.'));
            $('#ask_billing_link').toggle(!!data.billing_url && data.admin === true);
            $('#ask_billing_message').toggle(data.billing_unavailable === true);
            var usage = data.usage || {};
            $('#ask_posnic_usage').html([
                { label: PosnicPro.i18n.t('lang_questions', 'Questions'), value: usage.questions || 0 },
                { label: PosnicPro.i18n.t('lang_published_sources', 'Published sources'), value: usage.published_documents || 0 },
                { label: PosnicPro.i18n.t('lang_confirmed_drafts', 'Confirmed drafts'), value: usage.confirmed_actions || 0 },
                { label: PosnicPro.i18n.t('lang_unanswered', 'Unanswered'), value: usage.unanswered || 0 },
                data.managed ? { label: PosnicPro.i18n.t('lang_managed_allowance_remaining_estimate', 'Managed allowance remaining (estimate)'), value: (data.managed.currency || '') + ' ' + (Number(data.managed.remaining_minor || 0) / 100).toFixed(2) } : null,
                data.own_key_search ? { label: PosnicPro.i18n.t('lang_own_key_search_budget_remaining_estimate', 'Own-key search budget remaining (estimate)'), value: data.own_key_search.currency + ' ' + (Number(data.own_key_search.remaining_minor || 0) / 100).toFixed(4) } : null,
                data.own_key_search && data.own_key_search.pending_calls ? { label: PosnicPro.i18n.t('lang_search_calls_pending_settlement_or_review', 'Search calls pending settlement or review'), value: data.own_key_search.pending_calls } : null
            ].filter(Boolean).map(function (item) { return '<span class="ask-posnic-metric"><strong>' + self.esc(item.value) + '</strong>' + self.esc(item.label) + '</span>'; }).join(''));
            if (self.settingsOpen) {
                self.showAdminTabs(self.admin && self.enabled);
                var manager = PosnicPro.pendingScheduleOwner;
                delete PosnicPro.pendingScheduleOwner;
                if (manager && self.enabled && self.admin && location.hash === '#/settings/ai' &&
                    data.scope && data.scope.branch_id === manager.branch_id && data.scope.user_id === manager.user_id) {
                    self.settingsTab('schedules', true);
                }
                var draft = PosnicPro.pendingAssistSchedule;
                delete PosnicPro.pendingAssistSchedule;
                if (draft && self.enabled && self.admin && location.hash === '#/settings/ai' &&
                    [draft.license, draft.branch_id, draft.user_id].join(':') === scope) {
                    self.settingsTab('schedules', true);
                    self.openScheduleDraft(draft);
                }
            }
        }, function () {
            if (request !== self.statusRequest) return;
            self.settingsLoading = false;
            $('#ask_posnic_admin').hide();
            $('#ask_settings_access').show().text(PosnicPro.i18n.t('lang_ask_settings_failed', 'Settings could not be loaded. Reopen this page to try again.'));
        });
    },
    renderFeatureCatalog: function (rows) {
        var target = $('#ask_feature_catalog').empty(), group = '';
        rows.forEach(function (row) {
            if (row.group !== group) { group = row.group; $('<h6 class="mt-4">').text(group).appendTo(target); }
            var item = $('<div class="ask-posnic-document">').appendTo(target);
            var text = $('<div>').appendTo(item);
            $('<strong>').text(row.name).appendTo(text);
            $('<small>').text(row.description).appendTo(text);
            $('<small>').text(row.mode === 'module' ? PosnicPro.i18n.t('lang_ask_module_workflow', 'Use the module page; its permissions apply') : row.enabled ? PosnicPro.i18n.t('lang_ask_available_here', 'Available in AI Assist') : PosnicPro.i18n.t('lang_ask_access_disabled', 'Disabled by AI Assist or role permissions')).appendTo(text);
            if (/^#\/[a-zA-Z0-9/-]+$/.test(row.route)) $('<a class="btn btn-sm btn-outline-primary">').attr('href', row.route).text(PosnicPro.i18n.t('lang_open', 'Open')).appendTo(item);
        });
    },
    previewSale: function (lines) {
        var self = this;
        PosnicPro.request({ url: 'ask-posnic/checkout/preview', method: 'POST', data: JSON.stringify({ lines_text: lines }) }, function (response) {
            if (!response || !response.data) return self.add('answer', response && response.message || 'Could not prepare the sale.');
            var payload = response.data.payload;
            var target = $('#ask_checkout_content').empty();
            var table = $('<table class="table table-sm">').appendTo($('<div class="table-responsive">').appendTo(target));
            var heading = $('<tr>').appendTo($('<thead>').appendTo(table));
            [PosnicPro.i18n.t('lang_newitem_title', 'Item'), PosnicPro.i18n.t('lang_quantity', 'Quantity'), PosnicPro.i18n.t('lang_unit_price', 'Unit price')].forEach(function (label) { $('<th scope="col">').text(label).appendTo(heading); });
            var body = $('<tbody>').appendTo(table);
            (payload.lines || []).forEach(function (line) {
                var row = $('<tr>').appendTo(body);
                $('<td>').text(line.item_name).appendTo(row);
                $('<td>').text(line.qty).appendTo(row);
                $('<td>').text(Number(line.unit_price).toFixed(2)).appendTo(row);
            });
            $('<p class="font-weight-bold">').text(PosnicPro.i18n.t('lang_total_title', 'Total') + ': ' + (PosnicPro.local.get('currencySign') || '') + ' ' + Number(payload.total).toFixed(2)).appendTo(target);
            $('#ask_checkout_continue').prop('disabled', false).off('click').on('click', function () { self.startCheckout(payload, response.data.scope); });
            $('#ask_checkout_modal').modal('show');
        }, function (xhr) { self.add('answer', xhr && xhr.responseJSON && xhr.responseJSON.message || 'Could not prepare the sale. Check the item names and quantities, then try again.'); });
    },
    startCheckout: function (payload, scope) {
        var self = this;
        if (!scope || String(scope.branch_id) !== String(PosnicPro.local.get('branch_id_set'))) {
            PosnicPro.alert('warning', PosnicPro.i18n.t('lang_ask_checkout_changed', 'The cart or outlet changed. Review it and use the normal payment controls.'));
            return;
        }
        if (PosnicPro.sales.addSalesLineTable.length || $('#sales_new_items_table [name="addSalesLineItemId"]').length) {
            PosnicPro.alert('warning', PosnicPro.i18n.t('lang_ask_finish_cart', 'Finish or hold the current sale before starting this basket.'));
            return;
        }
        $('#ask_checkout_continue').prop('disabled', true);
        $('#ask_checkout_modal').one('hidden.bs.modal', function () {
            var branch = PosnicPro.local.get('branch_id_set');
            PosnicPro.sales.loadDocumentIntoCart({ lines: payload.lines, honour: false,
                isCurrent: function () { return branch === PosnicPro.local.get('branch_id_set') && window.location.hash === '#/sales/new'; },
                onSkipped: function () { PosnicPro.alert('warning', PosnicPro.i18n.t('lang_ask_checkout_incomplete', 'Some items need attention. Review the cart before taking payment.')); },
                onLoaded: function () {
                    if (branch !== PosnicPro.local.get('branch_id_set') || window.location.hash !== '#/sales/new') return;
                    // Native checkout owns the final tax, stock checks, charges,
                    // approvals and payment. Never post a separate AI sale.
                    self.checkout = { branch: branch, lines: payload.lines, total: Number(PosnicPro.sales.extraDiscount.sale_new_tot) };
                    PosnicPro.sales.saleProcess = 'Add';
                    PosnicPro.sales.openTenderModel();
                }
            });
        }).modal('hide');
    },
    checkoutPaymentReady: function () {
        var self = this, checkout = self.checkout;
        $('#ask_checkout_payment').remove();
        if (!checkout || checkout.branch !== PosnicPro.local.get('branch_id_set') || PosnicPro.sales.SaleAction !== 'add') return;
        var box = $('<div id="ask_checkout_payment" class="alert alert-light border mb-3">').insertBefore('#payment_id');
        $('<h5>').text(PosnicPro.i18n.t('lang_ask_how_paid', 'How is the customer paying?')).appendTo(box);
        $('<p>').text(PosnicPro.i18n.t('lang_ask_payment_confirm', 'Review the receipt and total. Choose Cash after receiving the money, or Card paid after the terminal confirms payment. This completes the sale and requests receipt printing.')).appendTo(box);
        $('#payment_id .payment_mode').each(function () {
            var mode = this.id, key = mode.trim().toLowerCase();
            if (key !== 'cash' && key !== 'card') return;
            $('<button type="button" class="btn btn-primary mr-2 mb-2">').text(key === 'cash' ? PosnicPro.i18n.t('lang_ask_cash_complete', 'Cash - complete & print') : PosnicPro.i18n.t('lang_ask_card_complete', 'Card paid - complete & print')).on('click', function () { self.completeCheckout(mode); }).appendTo(box);
        });
    },
    completeCheckout: function (mode) {
        var checkout = this.checkout, sales = PosnicPro.sales;
        if (!checkout || sales.submissionInProgress || checkout.submitted) return;
        var valid = Number.isFinite(checkout.total) && checkout.total >= 0 && checkout.branch === PosnicPro.local.get('branch_id_set') && window.location.hash === '#/sales/new'
            && sales.SaleAction === 'add' && !sales.paymentOnlyMode && sales.saleProcess === 'Add'
            && Number(sales.extraDiscount.sale_new_tot) === checkout.total
            && $('#sales_new_items_table [name="addSalesLineItemId"]').length === checkout.lines.length
            && checkout.lines.every(function (line) { return Number($('#touchsale_item_qty' + line.item_id).val()) === line.qty; });
        if (!valid) { this.checkout = null; $('#ask_checkout_payment').remove(); PosnicPro.alert('warning', PosnicPro.i18n.t('lang_ask_checkout_changed', 'The cart or outlet changed. Review it and use the normal payment controls.')); return; }
        var input = $('#payment_id .payment_mode').filter(function () { return this.id === mode; });
        if (input.length !== 1 || !/^(cash|card)$/i.test(mode.trim())) return;
        $('#unpaid_payment_toggle').prop('checked', true).trigger('change');
        $('#wallet_balance').prop('checked', false);
        $('#Partial_amount').val(checkout.total.toFixed(2));
        input.closest('.btn-payment-method,.btn-payment-mode').trigger('click');
        $('.payment_mode').val(mode);
        input.prop('checked', true);
        $('.payment-amount-input').val('0.00');
        input.closest('.payment-method-card').find('.payment-amount-input').val(checkout.total.toFixed(2)).trigger('input');
        $('#tendered_amount').val(checkout.total.toFixed(2)).trigger('keyup');
        checkout.submitted = true;
        checkout.print = true;
        $('#ask_checkout_payment button').prop('disabled', true);
        sales.addSale.cartOrderSubmit();
    },
    loadDocuments: function () {
        var term = String($('#ask_library_term').val() || '').trim();
        this.loadDocumentPage('shop', term, []);
        this.loadDocumentPage('shared', term, []);
    },
    loadDocumentPage: function (library, term, previous, focus) {
        var self = this, scope = self.scope;
        var list = $(library === 'shop' ? '#ask_posnic_documents' : '#ask_posnic_shared_documents');
        var request = { library: library, term: term, previous: previous }, query = { library: library, search: term };
        if (previous.length) query.before = previous[previous.length - 1];
        var t = function (key, fallback) { return PosnicPro.i18n.t(key, fallback); };
        function current() { return list.data('request') === request && scope === self.scope; }
        function control(label, callback) {
            return $('<button type="button" class="btn btn-outline-primary">').text(label).on('click', callback);
        }
        function failed() {
            if (!current()) return;
            list.removeAttr('aria-busy').empty();
            control(t('lang_retry', 'Retry'), function () {
                self.loadDocumentPage(library, term, previous, true);
            }).appendTo(list);
        }
        list.data('request', request).attr('aria-busy', 'true').text(t('lang_loading_3', 'Loading…'));
        PosnicPro.get('ask-posnic/documents?' + $.param(query), function (response) {
            if (!current()) return;
            if (!response || !Array.isArray(response.data)) return failed();
            var docs = response.data;
            function render(rows) { return rows.map(function (doc) {
                var action = '<button type="button" class="btn btn-sm btn-outline-primary ask-doc-review" data-id="' + self.esc(doc._id) + '">' + PosnicPro.i18n.t('lang_review_title', 'Review') + '</button>';
                var searchState = doc.semantic && ({ ready: 'Semantic search ready', pending: 'Search indexing queued', processing: 'Search indexing in progress', needs_review: 'Search indexing needs operator review' })[doc.semantic.state];
                if ($('#ask_pref_own_semantic').is(':checked') && doc.own_semantic) searchState = ({ ready: 'Own-key search ready', pending: 'Own-key indexing queued', processing: 'Own-key indexing in progress', needs_review: 'Own-key indexing needs operator review' })[doc.own_semantic.state];
                return '<div class="ask-posnic-document"><div><strong>' + self.esc(doc.title) + '</strong><small>' + self.esc(doc.kind + ' · ' + doc.status + ' · ' + doc.revision) + '</small>' + (searchState ? '<small>' + self.esc(searchState) + '</small>' : '') + '</div>' + action + '</div>';
            }).join(''); }
            list.removeAttr('aria-busy').empty();
            if (docs.length) list.html(render(docs));
            else $('<p role="status">').text(term ? t('lang_no_records', 'No Records') :
                t('lang_no_knowledge_documents_yet', 'No knowledge documents yet.')).appendTo(list);
            if (previous.length || response.next) {
                var bar = $('<div class="ask-library-pager">').appendTo(list);
                control(t('lang_previous', 'Previous'), function () {
                    self.loadDocumentPage(library, term, previous.slice(0, -1), true);
                }).prop('disabled', !previous.length).appendTo(bar);
                $('<span role="status">').text(t('lang_page', 'Page') + ' ' + (previous.length + 1)).appendTo(bar);
                control(t('lang_next', 'Next'), function () {
                    self.loadDocumentPage(library, term, previous.concat(response.next), true);
                }).prop('disabled', !response.next).appendTo(bar);
            }
            if (focus) {
                var target = list.find('.ask-doc-review').filter(function () { return this.dataset.id === focus; });
                (target.length ? target : list.find('button:enabled').first()).trigger('focus');
            }
        }, failed);
    },
    stockTargetLabel: function (target) {
        return (target.name||target.sku)+(target.name&&target.sku?' ('+target.sku+')':'')+(target.inclusive?' at or below ':' below ')+target.below+(target.unit?' '+target.unit:'');
    },
    setStockTarget: function (target) {
        var form=$('#ask_posnic_schedule_form'), group=$('#ask_schedule_stock_mode');
        form.removeData('stock-target');
        group.find('.assist-target').remove();
        group.children('label').toggleClass('d-flex',!target);
        group.children('label,small').prop('hidden',!!target).toggleClass('d-none',!!target);
        $('#ask_schedule_report').prop('disabled',!!target);
        if(target){
            form.data('stock-target',target);
            $('<strong class="assist-target">').text(this.stockTargetLabel(target)).appendTo(group);
        }
    },
    openScheduleDraft: function (draft) {
        var self=this, form=$('#ask_posnic_schedule_form');
        if (!form.length || $('#ask_schedule_editor')[0].open ||
            [draft.license,draft.branch_id,draft.user_id].join(':')!==self.scope) return;
        form.data('schedule-scope',self.scope).removeData('schedule-request schedule-input editing schedule-seed');
        if (draft.schedule_request_id) form.data('schedule-seed',draft.schedule_request_id);
        document.getElementById('ask_posnic_schedule_form').reset();
        $('#ask_schedule_exceptions').prop('checked',draft.exceptions_only===true);
        self.setStockTarget(draft.stock_target);
        $('#ask_schedule_stock_alert').prop('checked',draft.stock_alert===true);
        $('#ask_schedule_expiry_alert').prop('checked',draft.expiry_alert===true);
        if (draft.hour != null) $('#ask_schedule_time').val(self.scheduleTime(draft));
        ['report','frequency','channel','weekday','timezone','expiry_days','decline_percent','stale_hours','proposal_limit'].forEach(function (key) {
            if (draft[key] != null) $('#ask_schedule_' + key).val(draft[key]);
        });
        $('#ask_schedule_report, #ask_schedule_frequency').trigger('change');
        document.getElementById('ask_schedule_editor').showModal();
        const report = $('#ask_schedule_report');
        if (!draft.stock_target && report.data('select2')) report.select2('focus');
        else document.getElementById(draft.stock_target?'ask_schedule_frequency':'ask_schedule_report').focus({preventScroll:true});
        document.querySelector('#ask_schedule_editor .assist-dialog-body').scrollTop=0;
    },
    // The API stores a currency code and fixed precision. Compare decimal
    // strings exactly so a rounded value or a different currency cannot pass.
    scheduleLimitMatches: function (input, saved) {
        if (input == null) return saved == null;
        if (typeof input !== 'string' || typeof saved !== 'string') return false;
        var requested=/^(?:([a-z]{3}|rs\.?|[₹$€£])\s*)?(\d+(?:\.\d+)?)$/i.exec(input.trim());
        var actual=/^([A-Z]{3}) (\d+(?:\.\d+)?)$/.exec(saved);
        if (!requested || !actual) return false;
        var prefix=(requested[1]||'').toUpperCase();
        var code=({'₹':'INR',RS:'INR','RS.':'INR','$':'USD','€':'EUR','£':'GBP'})[prefix] || prefix;
        function decimal(value) {
            var parts=value.split('.');
            return parts[0].replace(/^0+(?=\d)/,'')+'.'+(parts[1]||'').replace(/0+$/,'');
        }
        return (!code || code===actual[1]) && /[1-9]/.test(actual[2]) && decimal(requested[2])===decimal(actual[2]);
    },
    scheduleTime: function (row) {
        return String(row.hour).padStart(2, '0') + ':' + String(row.minute || 0).padStart(2, '0');
    },
    loadSchedules: function (savedId) {
        var self = this;
        var scope=self.scope, request={};
        self.scheduleRequest=request;
        PosnicPro.get('ask-posnic/schedules', function (response) {
            if(self.scheduleRequest!==request || self.scope!==scope)return;
            var rows = response && response.data || [];
            var list = $('#ask_posnic_schedules');
            // A refresh may finish after the operator moved on to a different task.
            if (list.find('dialog[open]').length) return;
            var current = $(document.activeElement);
            var restore = current.closest(list).length || (savedId && current.is('[data-assist-dialog="ask_schedule_editor"]'));
            var targetId = savedId || current.closest('.assist-schedule-row').data('scheduleId');
            var targetAction = savedId ? 'History' : current.data('scheduleAction');
            list.empty();
            $('<button type="button" class="btn btn-outline-primary assist-refresh-schedules"><lang class="lang_refresh_schedules">Refresh schedules</lang></button>')
                .on('click',function(){ self.loadSchedules(); }).appendTo(list);
            if(!Array.isArray(response?.data)){
                if (restore) list.find('.assist-refresh-schedules').trigger('focus');
                $('<p role="alert">').text(PosnicPro.i18n.t('lang_could_not_load_schedules_refresh_to_try_ag', 'Could not load schedules. Refresh to try again.')).appendTo(list);
                return;
            }
            var labels = {business_alerts:'Unusual business activity',business_health:'Business health check',refund_patterns:'Unusual returns',cancellation_patterns:'Repeated invoice cancellations',reversal_review:'Returns and invoice cancellations',staff_signals:'Employee activity review',business_review:'Business performance review',replenishment:'Low-stock purchase proposals',branch_performance:'Branch performance',stockout_alert:'Stockout alert',sales_drop:'Sales decline alert',slow_items:PosnicPro.i18n.t('lang_slow_moving_stock','Slow-moving stock'),dormant_stock:'Potential dead stock',clearance_review:'Clearance recommendations',purchase_increases:'Supplier price increases',customer_balances:'Outstanding customer payments',payment_reminders:'Payment reminder drafts',sales:'Sales',profit:'Profit and loss',low_stock:'Low stock',
                product_loss:'Products sold at a loss',register_outliers:'Unusual cash differences',stale_registers:'Open tills needing review',register_variance:'Cash register discrepancies'};
            var days = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
            if (!rows.length) $('<p class="assist-no-schedules">').text(PosnicPro.i18n.t('lang_no_schedules_yet_add_a_report_and_choose_w', 'No schedules yet. Add a report and choose when to receive it.')).appendTo(list);
            rows.forEach(function (row) {
                var title = row.report === 'stock_expiry' ? 'Stock approaching expiry · ' +
                    (row.expiry_days === 0 ? 'today' : 'within ' + row.expiry_days + ' days') + (row.expiry_alert?' · Changes only':'') :
                    row.report === 'sales_drop' ? 'Sales decline of at least ' + row.decline_percent + '%' : labels[row.report] || row.report.replace(/_/g,' ');
                if(row.report==='stale_registers')title+=' · '+row.stale_hours+'h+';
                var cadence = row.frequency === 'weekly' ? 'Every ' + days[row.weekday ?? 1] :
                    row.frequency === 'monthly' ? PosnicPro.i18n.t('lang_first_day_of_each_month', 'First day of each month') : PosnicPro.i18n.t('lang_every_day', 'Every day');
                var card = $('<article class="ask-posnic-document assist-schedule-row">').data('scheduleId',row._id).appendTo(list);
                var body = $('<div>').appendTo(card);
                var heading = $('<div class="assist-schedule-heading">').appendTo(body);
                if(row.exceptions_only)title+=' · Alerts only';
                if(row.stock_target)title+=' · '+self.stockTargetLabel(row.stock_target);
                else if(row.report==='low_stock' && row.stock_alert)title+=' · Changes only';
                if(row.report==='replenishment' && row.proposal_limit)title+=' · '+row.proposal_limit+' per review';
                $('<strong>').text(title).appendTo(heading);
                var uncertain=row.last_status==='needs_review';
                $('<span>').toggleClass('is-enabled', !!row.enabled).toggleClass('is-uncertain',uncertain).text(uncertain?'Review required':row.enabled ?
                    PosnicPro.i18n.t('lang_enabled','Enabled') : PosnicPro.i18n.t('lang_paused','Paused')).appendTo(heading);
                $('<div>').text((row.frequency === 'watch' ? 'Every check (about 1 minute)' : cadence + ' at ' + self.scheduleTime(row)) + ' · ' + row.timezone).appendTo(body);
                $('<div>').text(({email:'Email',whatsapp:'WhatsApp',sms:'SMS'}[row.channel] || 'Email') + ' · ' + row.destination).appendTo(body);
                var actions = $('<div class="assist-schedule-actions">').appendTo(card);
                if (row.report==='replenishment' && row.enabled)
                    $('<button type="button" class="btn btn-outline-primary" data-review-replenishment>')
                        .attr('data-outlet',row.branch_id).attr('data-schedule-id',row._id).text(PosnicPro.i18n.t('lang_review_current_orders', 'Review current orders')).appendTo(actions);
                var editable = self.scope === [row.license,row.branch_id,row.user_id].join(':') && row.source!=='messaging';
                var busy = row.running_at || ['queued','needs_review','requested'].includes(row.last_status);
                var labelsByStatus = {sent:'Sent',queued:'Queued for delivery',requested:'Run requested',no_changes:'No changes',
                    interrupted:'Preparation interrupted',suspended:'Retries exhausted',needs_review:'Review required',failed:'Preparation failed',paused:'Paused',resumed:'Resumed',edited:'Schedule edited',reviewed:'Reviewed'};
                function when(value){
                    return new Date(value).toLocaleString(undefined,{timeZone:row.timezone||'UTC',dateStyle:'medium',timeStyle:'short'});
                }
                if(row.enabled && row.next_run_at && !busy)
                    $('<div class="assist-next-run">').text((row.preparation_failures?'Retry '+row.preparation_failures+' of '+(row.retry_limit??2):'Next check')+' · '+when(row.next_run_at)).appendTo(body);
                var status=row.last_status==='suspended' && row.retry_limit===0?'Retries disabled':
                    row.last_status==='needs_review'?labelsByStatus.needs_review:
                    row.running_at?(row.run_phase==='preparing'?'Preparing report':'Processing'):labelsByStatus[row.last_status]||'Waiting for first run';
                if(uncertain){
                    $('<div class="assist-delivery-warning">').text('Delivery paused. The recipient may already have this report. Check delivery history with support before resuming.').appendTo(body);
                }else $('<small>').text(status+(row.last_error?' · '+row.last_error:'')).appendTo(body);
                function action(label,handler,danger){
                    return $('<button type="button" class="btn">').addClass(danger?'btn-outline-danger':'btn-outline-primary')
                        .data('scheduleAction',label).attr('aria-label',label+' · '+title).text(label).on('click',handler).appendTo(actions);
                }
                function dialog(label){
                    var modal=$('<dialog class="assist-settings-dialog assist-run-dialog">').attr('aria-label',label+' · '+title).appendTo(list);
                    var header=$('<header>').appendTo(modal);
                    $('<h5>').text(label+' · '+title).appendTo(header);
                    $('<button type="button" aria-label="Close" data-t-aria-label="lang_close_title">×</button>').on('click',function(){modal[0].close();}).appendTo(header);
                    modal.one('close',function(){modal.remove();});
                    return modal;
                }
                function showDialog(modal){
                    var descriptions=[];
                    modal.find('.assist-dialog-body > p:not([role=alert])').each(function(index){
                        this.id='assist-schedule-message-'+row._id+'-'+index;
                        descriptions.push(this.id);
                    });
                    modal.attr('aria-describedby',descriptions.join(' '));
                    modal[0].showModal();
                }
                function send(operation,modal){
                    if(modal.attr('aria-busy')==='true')return;
                    modal.attr('aria-busy','true');
                    var buttons=modal.find('button').prop('disabled',true);
                    function failed(msg){
                        modal.removeAttr('aria-busy');
                        buttons.prop('disabled',false);
                        if(!modal[0].open)return PosnicPro.alert('error',msg||'Refresh the schedule and check its status before retrying.');
                        modal.find('[role=alert]').text(msg||'Refresh the schedule and check its status before retrying.').attr('tabindex','-1').trigger('focus');
                    }
                    PosnicPro.request({url:'ask-posnic/schedules/'+encodeURIComponent(row._id)+(operation?'/'+operation:''),
                        method:operation?'POST':'DELETE',data:JSON.stringify({revision:row.updated_at})},function(response){
                        if(!response || response.type!=='success')return failed(response && response.message);
                        modal[0].close();
                        self.loadSchedules();
                        PosnicPro.alert('success',response.message);
                    },function(xhr){failed(xhr?.responseJSON?.message);});
                }
                function confirmAction(label,operation,description){
                    action(label,function(){
                        var modal=dialog(label);
                        var content=$('<div class="assist-dialog-body">').appendTo(modal);
                        $('<p>').text(description).appendTo(content);
                        $('<p role="alert">').appendTo(content);
                        var footer=$('<div class="assist-schedule-actions">').appendTo(content);
                        $('<button type="button" class="btn btn-outline-secondary"><lang class="lang_cancel_title">Cancel</lang></button>').on('click',function(){modal[0].close();}).appendTo(footer);
                        $('<button type="button" class="btn">').addClass(operation?'btn-primary':'btn-danger').text(label)
                            .on('click',function(){send(operation,modal);}).appendTo(footer);
                        showDialog(modal);
                    },!operation);
                }
                action('History',function(){
                    var modal=dialog('Schedule history');
                    var content=$('<div class="assist-dialog-body">').appendTo(modal);
                    var history=(row.activity||[]).slice().reverse();
                    if(!history.length && row.last_run_at)history.push({at:row.last_run_at,status:row.last_status});
                    $('<p>').text(history.length?(history.length===1?'1 event':'Latest '+history.length+' events')+' · '+row.timezone:'No recorded runs or changes yet.').appendTo(content);
                    if(uncertain)$('<p class="assist-delivery-warning">').text('This report will not be resent automatically. Ask support to check the delivery to '+row.destination+' before restoring future runs.').appendTo(content);
                    var events=$('<ol>').appendTo(content);
                    history.forEach(function(entry){
                        var item=$('<li>').appendTo(events);
                        $('<strong>').text(entry.status==='suspended'?'Preparation stopped':labelsByStatus[entry.status]||entry.status).appendTo(item);
                        $('<time>').text(when(entry.at)).appendTo(item);
                    });
                    showDialog(modal);
                });
                var canResume=!row.enabled && ['paused','reviewed','suspended'].includes(row.last_status);
                if(editable && !busy && (row.enabled || canResume)){
                    action('Edit',function(){
                        var form=$('#ask_posnic_schedule_form');
                        form[0].reset();
                        $('#ask_schedule_exceptions').prop('checked',row.exceptions_only===true);
                        self.setStockTarget(row.stock_target);
                        $('#ask_schedule_stock_alert').prop('checked',row.stock_alert===true);
                        $('#ask_schedule_expiry_alert').prop('checked',row.expiry_alert===true);
                        form.data('editing',row).data('schedule-scope',scope);
                        form.find('[name="assist-retries"]').val([String(row.retry_limit??2)]);
                        $('#ask_schedule_editor-title').text(row.enabled?'Edit schedule':'Edit paused schedule');
                        $('#ask_schedule_report').val(row.report).trigger('change');
                        ['frequency','weekday','timezone','channel','destination','proposal_limit','expiry_days','decline_percent','stale_hours'].forEach(function(key){
                            if(row[key]!=null)$('#ask_schedule_'+key).val(row[key]);
                        });
                        $('#ask_schedule_time').val(self.scheduleTime(row));
                        $('#ask_schedule_frequency').trigger('change');
                        $('#ask_schedule_editor')[0].showModal();
                        if(row.stock_target)$('#ask_schedule_frequency').trigger('focus');
                    });
                }
                if(editable && !busy && row.enabled){
                    if(!row.manual_retry)confirmAction('Run now','run','Request a check now using the saved settings. Any resulting message will go to '+row.destination+'. Regular delivery continues at the scheduled time.');
                    confirmAction('Pause','pause','Stop future checks until you resume this schedule.');
                }
                if(editable && !busy && canResume)
                    confirmAction('Resume','resume','Resume future checks for '+row.destination+'. Missed runs will not be sent.');
                if(editable && !busy)confirmAction('Delete','','Remove this schedule and its history? This cannot be undone.');
            });
            if(restore){
                var card=list.find('.assist-schedule-row').filter(function(){return $(this).data('scheduleId')===targetId;});
                var actions=card.find('button');
                var preferred=actions.filter(function(){return $(this).data('scheduleAction')===targetAction;});
                if(!preferred.length && (targetAction==='Pause' || targetAction==='Resume')){
                    preferred=actions.filter(function(){return ['Pause','Resume'].includes($(this).data('scheduleAction'));});
                }
                (preferred.length?preferred:actions.length?actions.first():list.find('.assist-refresh-schedules')).trigger('focus');
            }
        });
    },
    loadAudit: function () {
        var self = this;
        PosnicPro.get('ask-posnic/audit', function (response) {
            var rows = response && response.data || [];
            $('#ask_posnic_audit').html(rows.slice(0, 20).map(function (row) { return '<div class="ask-posnic-document"><div><strong>' + self.esc(String(row.event || '').replace(/_/g, ' ')) + '</strong><small>' + self.esc(new Date(row.at).toLocaleString()) + '</small></div></div>'; }).join('') || '<p class="text-muted"><lang class="lang_no_activity_yet">No activity yet.</lang></p>');
        });
    },
    loadRecovery: function () {
        var self = this;
        PosnicPro.get('ask-posnic/recovery', function (response) {
            var rows = response && response.data && response.data.rows || [];
            $('#ask_posnic_recovery').html(rows.map(function (row) {
                return '<div class="ask-posnic-document"><div><strong>' + self.esc(row.type + ': ' + row.label) + '</strong><small>' + self.esc(row.state.replace(/_/g, ' ')) + '</small></div>' + (row.can_review ? '<button class="btn btn-sm btn-outline-primary ask-recovery-action" data-id="' + self.esc(row.id) + '" data-type="' + self.esc(row.action_type) + '">Review status</button>' : '') + '</div>';
            }).join('') || '<p class="text-muted"><lang class="lang_no_pending_work_or_recovery_reviews">No pending work or recovery reviews.</lang></p>');
        });
    },
    preparePurchaseOrder: function () {
        this.prepareAction('purchase_order');
    },
    actionLink: function (type) { return type === 'supplier_message' ? '#/settings/ai' : type === 'sale_draft' ? '#/quotes' : type === 'stock_count' ? '#/inventorycounts' : type === 'campaign' ? '#/settings/messagingmodule' : '#/purchaseorders'; },
    loadSupplierMessages: function () {
        var self = this;
        $('#ask_history_panel').prop('hidden', false);
        $('#ask_load_history').attr('aria-expanded', 'true');
        $('#ask_supplier_messages').empty();
        PosnicPro.request({ url: 'ask-posnic/supplier-messages', method: 'GET' }, function (response) {
            if (!response || !response.data) return PosnicPro.alert('error', response && response.message || 'Could not load supplier-message drafts.');
            var target = $('#ask_supplier_messages').empty();
            response.data.forEach(function (row) {
                var details = $('<details class="border rounded p-2 mb-2">').appendTo(target);
                $('<summary>').text(row.subject).appendTo(details);
                $('<p class="text-muted mt-2 mb-2">').text('Saved draft for ' + row.supplier_name + '. Check the current purchase order before sending.').appendTo(details);
                var body = $('<textarea class="form-control mb-2" rows="6" readonly aria-label="Saved supplier message" data-t-aria-label="lang_saved_supplier_message">').val(row.body).appendTo(details);
                $('<button type="button" class="btn btn-sm btn-outline-primary"><lang class="lang_copy_message">Copy message</lang></button>').on('click', function () {
                    var fallback = function () { body.trigger('focus').trigger('select'); PosnicPro.alert('info', PosnicPro.i18n.t('lang_message_selected_use_copy_to_copy_the_text', 'Message selected. Use Copy to copy the text.')); };
                    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(row.subject + '\n\n' + row.body).then(function () { PosnicPro.alert('success', PosnicPro.i18n.t('lang_message_copied', 'Message copied.')); }).catch(fallback);
                    else fallback();
                }).appendTo(details);
            });
            if (!response.data.length) target.text(PosnicPro.i18n.t('lang_no_saved_supplier_message_drafts_in_this_o', 'No saved supplier-message drafts in this outlet.'));
        }, function (xhr) { PosnicPro.alert('error', xhr && xhr.responseJSON && xhr.responseJSON.message || 'Could not load supplier-message drafts.'); });
    },
    prepareAction: function (type, campaignPayload) {
        if (type === 'sale_checkout') {
            if (campaignPayload && campaignPayload.lines_text) return this.previewSale(campaignPayload.lines_text);
            this.saleRequestType = 'sale_checkout';
            $('#ask_sale_title').text(PosnicPro.i18n.t('lang_ask_prepare_sale', 'Prepare sale for checkout'));
            $('#ask_sale_customer').closest('.form-group').hide();
            $('#ask_sale_modal').modal('show');
            return;
        }
        var self = this;
        var payload = { source: type === 'purchase_order' ? 'low_stock' : 'inventory', period: 'today' };
        if (type === 'purchase_order' && campaignPayload && campaignPayload.source === 'demand') payload = { source: 'demand', lookback_days: campaignPayload.lookback_days, coverage_days: campaignPayload.coverage_days };
        if (type === 'campaign') {
            if (!campaignPayload) { this.bindCampaign(); $('#ask_campaign_modal').modal('show'); return; }
            payload = campaignPayload;
        }
        if (type === 'sale_draft') {
            this.saleRequestType = 'sale_draft';
            $('#ask_sale_title').text(PosnicPro.i18n.t('lang_prepare_sales_draft', 'Prepare sales draft'));
            $('#ask_sale_customer').closest('.form-group').show();
            if (!campaignPayload) { $('#ask_sale_modal').modal('show'); return; }
            payload = campaignPayload;
        }
        if (type === 'supplier_message') {
            if (!campaignPayload) { $('#ask_supplier_modal').modal('show'); return; }
            payload = campaignPayload;
        }
        PosnicPro.request({ url: 'ask-posnic/actions/draft', method: 'POST', data: JSON.stringify({ type: type, payload: payload }) }, function (response) {
            var draft = response && response.data;
            if (!draft) return PosnicPro.alert('error', response.message || 'Could not prepare the draft.');
            self.reviewDraft(draft);
        });
    },
    reviewDraft: function (draft) {
        var self = this;
        var payload = draft.payload || {};
        var html = '';
        var table = function (items, count) { return '<div class="table-responsive"><table class="table table-sm"><thead><tr><th><lang class="lang_newitem_title">Item</lang></th><th>' + self.esc(count ? PosnicPro.i18n.t('lang_expected_quantity', 'Expected quantity') : PosnicPro.i18n.t('lang_order_quantity', 'Order quantity')) + '</th><th>' + self.esc(count ? PosnicPro.i18n.t('lang_unit_title', 'Unit') : PosnicPro.i18n.t('lang_unit_cost', 'Unit cost')) + '</th></tr></thead><tbody>' + items.map(function (item) { return '<tr><td>' + self.esc(item.item_name) + '</td><td>' + self.esc(count ? item.expected_quantity : item.qty_ordered) + '</td><td>' + self.esc(count ? item.unit : item.unit_cost) + '</td></tr>'; }).join('') + '</tbody></table></div>'; };
        if (draft.type === 'purchase_order') {
            html = (payload.orders || []).map(function (order) { return '<h6>' + self.esc(order.supplier_name) + '</h6>' + table(order.items || [], false); }).join('');
            if (payload.plan) html = '<p>Based on ' + self.esc(payload.plan.lookback_days) + ' complete days of sales, covering ' + self.esc(payload.plan.coverage_days) + ' days. Suggested quantities subtract current stock and open-order quantities. Review supplier lead times and pack sizes. The plan considers up to ' + self.esc(payload.planned_count) + ' of ' + self.esc(payload.eligible_count) + ' items needing stock.</p>' + html;
            else if (payload.notes) html = '<p>' + self.esc(payload.notes) + '</p>' + html;
            if (draft.recovery) html = '<p>Saved orders: ' + self.esc(draft.recovery.saved.length) + '. Remaining orders to review: ' + self.esc(draft.recovery.remaining) + '. Confirm only after reviewing the remaining orders below.</p>' + html;
            if ((payload.skipped_without_supplier || []).length) html += '<p>Missing supplier: ' + self.esc(payload.skipped_without_supplier.join(', ')) + '</p>';
        } else if (draft.type === 'stock_count') html = table(payload.items || [], true);
        else if (draft.type === 'sale_draft') html = '<h6>Sales draft for ' + self.esc(payload.customer_name) + '</h6><p><lang class="lang_saved_as_a_draft_quotation_review_and_conv">Saved as a draft quotation. Review and convert to a sale from Quotations.</lang></p><div class="table-responsive"><table class="table table-sm"><thead><tr><th><lang class="lang_newitem_title">Item</lang></th><th><lang class="lang_quantity">Quantity</lang></th><th><lang class="lang_unit_price">Unit price</lang></th><th><lang class="lang_module_tax">Tax</lang></th></tr></thead><tbody>' + (payload.lines || []).map(function (line) { return '<tr><td>' + self.esc(line.item_name) + '</td><td>' + self.esc(line.qty) + '</td><td>' + self.esc(Number(line.unit_price).toFixed(2)) + '</td><td>' + self.esc(line.tax_value + '% ' + line.tax_type) + '</td></tr>'; }).join('') + '</tbody></table></div><p><strong>Total: ' + self.esc(Number(payload.total).toFixed(2)) + '</strong> · Tax: ' + self.esc(Number(payload.tax_total).toFixed(2)) + '</p><p class="text-muted"><lang class="lang_no_payment_or_stock_change_catalog_changes">No payment or stock change. Catalog changes require another review.</lang></p>';
        else if (draft.type === 'supplier_message') html = '<h6>' + self.esc(payload.subject) + '</h6><p>Supplier: ' + self.esc(payload.supplier_name) + '</p><p style="white-space:pre-wrap">' + self.esc(payload.body) + '</p><p class="text-muted"><lang class="lang_confirmation_saves_this_draft_for_copying">Confirmation saves this draft for copying from AI Assist.</lang></p>';
        else if (draft.type === 'campaign') {
            var audience = self.campaignAudience(payload);
            if (!audience) return PosnicPro.alert('error', PosnicPro.i18n.t('lang_review_the_campaign_audience_again', 'Review the campaign audience again.'));
            html = '<div style="overflow-wrap:anywhere"><h6>' + self.esc(payload.name) + '</h6><p><strong>' +
                self.esc(payload.channel === 'sms' ? PosnicPro.i18n.t('lang_sms', 'SMS') : PosnicPro.i18n.t('lang_whatsapp', 'WhatsApp')) + '</strong></p><p>' + self.esc(PosnicPro.i18n.t('lang_audience', 'Audience')) + ' · ' + self.esc(audience) +
                '</p><p style="white-space:pre-wrap">' + self.esc(payload.message) +
                '</p><p class="text-muted"><lang class="lang_draft_only_no_message_will_be_scheduled_or">Draft only. No message will be scheduled or sent.</lang></p></div>';
        }
        $('#ask_draft_content').html(html);
        $('#ask_draft_modal .modal-body > p, #ask_draft_modal .modal-footer, #ask_draft_title lang').show();
        $('#ask_campaign_result_title').remove();
        $('#ask_draft_confirm').prop('disabled', false).off('click').on('click', function () {
            $(this).prop('disabled', true);
            if (draft.type === 'campaign') return self.confirmCampaign(draft);
            PosnicPro.request({ url: 'ask-posnic/actions/confirm', method: 'POST', data: JSON.stringify({ token: draft.token }) }, function (response) {
                $('#ask_draft_modal').modal('hide');
                var result = response && response.data;
                if (response && response.type === 'success' && result && result.id === draft.id &&
                    result.type === draft.type && result.status === 'completed') {
                    self.add('answer', draft.type === 'supplier_message' ? PosnicPro.i18n.t('lang_supplier_message_saved_open_my_supplier_me', 'Supplier message saved. Open My supplier-message drafts to copy it.') : PosnicPro.i18n.t('lang_draft_created_open_the_source_page_to_cont', 'Draft created. Open the source page to continue.'), { link: self.actionLink(draft.type), source: 'Confirmed action', metrics: response.data && response.data.output && response.data.output.quotation ? [{ label: PosnicPro.i18n.t('lang_draft_quotation', 'Draft quotation'), value: response.data.output.quotation.quote_id }] : [] });
                    if (draft.type === 'supplier_message') self.loadSupplierMessages();
                }
                else self.checkActionOutcome(draft, response && response.message);
            }, function (xhr) { $('#ask_draft_modal').modal('hide'); self.checkActionOutcome(draft, xhr && xhr.responseJSON && xhr.responseJSON.message); });
        });
        var modal = $('#ask_draft_modal');
        if (!modal.data('ask-events')) modal.data('ask-events', true)
            .on('hide.bs.modal', function () { modal.data('ask-closing', true); })
            .on('hidden.bs.modal', function () { modal.data('ask-closing', false); });
        // Recovery can return while the previous review is still fading out.
        // Wait for both the modal and its backdrop to finish closing.
        if (modal.data('ask-closing')) modal.one('hidden.bs.modal', function () { modal.modal('show'); });
        else modal.modal('show');
    },
    confirmCampaign: function (draft) {
        var self = this, modal = $('#ask_draft_modal');
        modal.find('.modal-body > p, .modal-footer, #ask_draft_title lang').hide();
        $('<span id="ask_campaign_result_title">').text(PosnicPro.i18n.t('lang_campaign_draft', 'Campaign draft')).appendTo('#ask_draft_title');
        var status = $('<div role="status" tabindex="-1">').text(PosnicPro.i18n.t('lang_saving_campaign_draft', 'Saving campaign draft…'))
            .appendTo($('#ask_draft_content').empty()).trigger('focus');
        function completed(response) {
            var result = response && response.type === 'success' && response.data;
            return !!(draft.id && result && result.id === draft.id && result.type === 'campaign' && result.status === 'completed');
        }
        function finish(saved) {
            // An earlier response must never replace a later review.
            if (!status[0].isConnected || !modal.hasClass('show')) return;
            status.empty();
            $('<h6>').text(saved ? PosnicPro.i18n.t('lang_campaign_draft_saved', 'Campaign draft saved') : PosnicPro.i18n.t('lang_campaign_status_unknown', 'Campaign status unknown')).appendTo(status);
            var entry = $('#manage_li_messagingmodule'), pill = $('#v-pills-messagingmodule-tab');
            var canList = entry.length && pill.length && entry.css('display') !== 'none' && pill.css('display') !== 'none' &&
                PosnicPro.messaging && PosnicPro.messaging.can('read') && PosnicPro.messaging.can('view_history') &&
                PosnicPro.messageCentre && PosnicPro.messageCentre.canOpen('campaigns');
            var next = canList ? PosnicPro.i18n.t('lang_campaign_open_history', 'Open Messaging and choose Customer messages to check the draft.') :
                PosnicPro.i18n.t('lang_campaign_ask_manager', 'Ask a manager with messaging history access to check the draft.');
            $('<p>').text(saved ? PosnicPro.i18n.t('lang_campaign_nothing_sent', 'Nothing was sent or scheduled.') + ' ' + next :
                PosnicPro.i18n.t('lang_campaign_check_original', 'Check the original draft before creating another one.') + ' ' + next).appendTo(status);
            if (canList) $('<a class="btn btn-link px-0">').attr('href', self.actionLink('campaign')).text(PosnicPro.i18n.t('lang_open_messaging', 'Open Messaging'))
                .on('click', function () { modal.modal('hide'); }).appendTo(status);
            $('<button type="button" class="btn btn-primary float-right" data-dismiss="modal">').text(PosnicPro.i18n.t('lang_close_title', 'Close')).appendTo(status);
            status.attr('id','ask_campaign_outcome').trigger('focus');
        }
        function recover() {
            status.text(PosnicPro.i18n.t('lang_checking_campaign_status', 'Checking campaign status…'));
            PosnicPro.request({url:'ask-posnic/actions/' + encodeURIComponent(draft.id),method:'GET'},
                function (response) { finish(completed(response)); }, function () { finish(false); });
        }
        PosnicPro.request({url:'ask-posnic/actions/confirm',method:'POST',data:JSON.stringify({token:draft.token})},
            function (response) { if (completed(response)) finish(true); else recover(); }, recover);
    },
    checkActionOutcome: function (draft, failureMessage) {
        var self = this;
        var link = self.actionLink(draft.type);
        PosnicPro.request({ url: 'ask-posnic/actions/' + encodeURIComponent(draft.id), method: 'GET' }, function (response) {
            var result = response && response.data;
            if (!result || result.id !== draft.id || result.type !== draft.type) return PosnicPro.alert('error', PosnicPro.i18n.t('lang_the_outcome_could_not_be_checked_open_the', 'The outcome could not be checked. Open the source page before preparing another draft.'));
            var message = result.status === 'completed' ? 'The draft was saved. Open the source page to continue.' : result.status === 'partial' ? result.saved.length + ' of ' + result.expected + ' drafts were saved before the interruption. Review those records before preparing the remaining work.' : 'The action has not been confirmed as saved. ' + (failureMessage || 'Check the source page before preparing another draft.');
            self.add('answer', message, { link: link, source: 'Saved action status', metrics: (result.saved || []).map(function (row) { return { label: PosnicPro.i18n.t('lang_saved_draft', 'Saved draft'), value: row.po_id || row.id }; }) });
            if (result.resumable) $('<button type="button" class="btn btn-sm btn-outline-primary mb-3"><lang class="lang_review_remaining_work">Review remaining work</lang></button>').on('click', function () {
                var button = $(this).prop('disabled', true);
                PosnicPro.request({ url: 'ask-posnic/actions/' + encodeURIComponent(draft.id) + '/resume', method: 'POST', data: '{}' }, function (review) {
                    button.prop('disabled', false);
                    if (review && review.data) self.reviewDraft(review.data);
                    else PosnicPro.alert('error', review && review.message || 'Could not prepare recovery review.');
                }, function (xhr) { button.prop('disabled', false); PosnicPro.alert('error', xhr && xhr.responseJSON && xhr.responseJSON.message || 'Could not prepare recovery review.'); });
            }).appendTo('#ask_posnic_thread');
        }, function () { self.add('answer', 'The outcome could not be checked. Open the source page before preparing another draft.', { link: link, source: 'Action needs review' }); });
    },
    campaignAudience: function (payload) {
        var segment = payload.segment || {};
        switch (segment.type) {
        case 'all': return PosnicPro.i18n.t('lang_all_customers_in_this_outlet', 'All customers in this outlet');
        case 'tier': return PosnicPro.i18n.t('lang_loyalty_tier', 'Loyalty tier') + ' · ' + segment.tier;
        case 'min_points': return PosnicPro.i18n.t('lang_campaign_min_points', 'At least {points} loyalty points').replace('{points}', function () { return segment.min_points; });
        case 'lapsed': return PosnicPro.i18n.t('lang_campaign_lapsed', 'No purchase in the last {days} days, including customers who have never purchased').replace('{days}', function () { return segment.lapsed_days; });
        case 'customers':
        case 'category':
            return (segment.type === 'category' ? PosnicPro.i18n.t('lang_itemcategory_title', 'Categories') : PosnicPro.i18n.t('lang_customer_title', 'Customers')) + ' (' +
                payload.audience_names.length + ') · ' + payload.audience_names.map(function (name, index) {
                    var ids = segment.customer_ids || segment.category_ids;
                    return name + ' · #' + ids[index].slice(-6);
                }).join(', ');
        default: return '';
        }
    },
    bindCampaign: function () {
        var self = this, form = $('#ask_campaign_form'), modal = $('#ask_campaign_modal');
        if (!form.length || form.data('bound')) return;
        form.data('bound', true);
        var channel = $('#ask_campaign_channel'), fields = $('#ask_campaign_fields'), access = $('#ask_campaign_access');
        var campaignScope, permittedChannels;
        var audience = $('#ask_campaign_audience'), value = $('#ask_campaign_value');
        var matches = $('#ask_campaign_matches'), search = $('#ask_campaign_search');
        var error = $('#ask_campaign_error'), selected = new Map(), version = 0, requestId = 0, timer;
        function showSelected() {
            var list = $('#ask_campaign_selected').empty();
            selected.forEach(function (name, id) {
                $('<button type="button" class="btn btn-sm btn-outline-secondary mr-1 mb-1">')
                    .text(name + ' ×').attr('aria-label', PosnicPro.i18n.t('lang_campaign_remove_name', 'Remove {name}').replace('{name}', function () { return name; })).appendTo(list).on('click', function () {
                        selected.delete(id);
                        showSelected();
                        search.trigger('focus');
                    });
            });
            matches.find('input').each(function () { this.checked = selected.has(this.value); });
        }
        function lookup() {
            var current = ++version, kind = audience.val();
            clearTimeout(timer);
            matches.empty();
            if (kind !== 'customers' && kind !== 'category') return;
            matches.text('Loading…');
            timer = setTimeout(function () {
                PosnicPro.get('campaigns/audience-options?kind=' + kind + '&search=' + encodeURIComponent(search.val()), function (response) {
                    if (current !== version) return;
                    matches.empty();
                    if (!response || response.type !== 'success' || !Array.isArray(response.data)) {
                        matches.text(PosnicPro.i18n.t('lang_could_not_load_this_audience_check_access', 'Could not load this audience. Check access and try again.'));
                        return;
                    }
                    response.data.forEach(function (row) {
                        if (!row.name || !row._id) return;
                        var displayName = row.name + ' · #' + String(row._id).slice(-6);
                        var label = $('<label class="list-group-item mb-0">').appendTo(matches);
                        $('<input type="checkbox" class="mr-2">').val(row._id).prop('checked', selected.has(row._id))
                            .appendTo(label).on('change', function () {
                                if (this.checked) selected.set(row._id, displayName);
                                else selected.delete(row._id);
                                error.empty();
                                showSelected();
                            });
                        $('<span>').text(displayName).appendTo(label);
                    });
                    if (!matches.children().length) matches.text(PosnicPro.i18n.t('lang_no_matches_in_this_outlet', 'No matches in this outlet.'));
                });
            }, 220);
        }
        audience.on('change', function () {
            var labels = {
                tier: ['lang_loyalty_tier_name', PosnicPro.i18n.t('lang_loyalty_tier_name', 'Loyalty tier name')],
                min_points: ['lang_minimum_points', PosnicPro.i18n.t('lang_minimum_points', 'Minimum points')],
                lapsed: ['lang_days_without_a_purchase', PosnicPro.i18n.t('lang_days_without_a_purchase', 'Days without a purchase')]
            };
            var kind = audience.val(), label = labels[kind], criterion = !!label, picker = kind === 'customers' || kind === 'category';
            error.empty();
            selected.clear();
            showSelected();
            $('#ask_campaign_label').attr('data-t', label ? label[0] : null)
                .text(label ? label[1] : '');
            $('#ask_campaign_criteria').prop('hidden', !criterion);
            value.val('').attr('type', kind === 'tier' ? 'text' : 'number').attr({min:1,step:1})
                .prop('disabled', !criterion).prop('required', criterion);
            $('#ask_campaign_picker').prop('hidden', !picker);
            search.val('').prop('disabled', !picker);
            lookup();
        });
        search.on('input', lookup).on('keydown', function (e) { if (e.key === 'Enter') e.preventDefault(); });
        function resetAccess() {
            campaignScope = null;
            permittedChannels = [];
            fields.prop('disabled', true);
            channel.empty().prop('disabled', true);
            form.find(':submit').prop('disabled', true);
        }
        modal.on('show.bs.modal', function () {
            var loading = ++requestId;
            resetAccess();
            form.find(':submit').show();
            access.removeClass('text-danger').text(PosnicPro.i18n.t('lang_checking_campaign_access', 'Checking campaign access…'));
            fields.prop('hidden', true);
            function unavailable(message) {
                if (requestId !== loading) return;
                form.find(':submit').hide();
                access.addClass('text-danger').text(message || PosnicPro.i18n.t('lang_check_campaign_access_again', 'Campaign access could not be verified. Close and reopen this form.'));
            }
            PosnicPro.request({url:'ask-posnic/access?check=campaign',method:'GET',quietStatuses:[403]}, function (response) {
                if (requestId !== loading) return;
                var data = response && response.type === 'success' && response.data;
                if (!data || typeof data.scope !== 'string' || !data.scope || !Array.isArray(data.channels))
                    return unavailable(response && response.message);
                permittedChannels = ['sms','whatsapp'].filter(function (name) { return data.channels.indexOf(name) >= 0; });
                if (!permittedChannels.length) return unavailable();
                campaignScope = data.scope;
                if (permittedChannels.length > 1) $('<option data-t="lang_choose_a_channel">').val('').text(PosnicPro.i18n.t('lang_choose_a_channel', 'Choose a channel')).appendTo(channel);
                permittedChannels.forEach(function (name) {
                    $('<option>').val(name).attr('data-t', name === 'sms' ? 'lang_sms' : 'lang_whatsapp').text(name === 'sms' ? PosnicPro.i18n.t('lang_sms', 'SMS') : PosnicPro.i18n.t('lang_whatsapp', 'WhatsApp')).appendTo(channel);
                });
                access.empty();
                channel.prop('disabled', false);
                fields.prop('disabled', false).prop('hidden', false);
                form.find(':submit').prop('disabled', false);
            }, function (xhr) { unavailable(xhr && xhr.responseJSON && xhr.responseJSON.message); });
        });
        modal.on('hide.bs.modal', function () { ++requestId; resetAccess(); });
        modal.on('hidden.bs.modal', function () {
            ++version;
            clearTimeout(timer);
            selected.clear();
            matches.empty();
            form.find('.modal-body').prop('inert', false);
            form[0].reset();
            audience.trigger('change');
        });
        form.on('submit', function (event) {
            event.preventDefault();
            var kind = audience.val(), segment = {type:kind}, submit = form.find(':submit');
            if (submit.prop('disabled') || !campaignScope || permittedChannels.indexOf(channel.val()) < 0) return;
            if (kind === 'tier') segment.tier = value.val().trim();
            if (kind === 'min_points') segment.min_points = Number(value.val());
            if (kind === 'lapsed') segment.lapsed_days = Number(value.val());
            if (kind === 'customers' || kind === 'category') {
                if (!selected.size) {
                    error.text(PosnicPro.i18n.t('lang_select_at_least_one_match', 'Select at least one match.'));
                    search.trigger('focus');
                    return;
                }
                segment[kind === 'customers' ? 'customer_ids' : 'category_ids'] = Array.from(selected.keys());
            }
            var payload = {name:$('#ask_campaign_name').val(), message:$('#ask_campaign_message').val(),
                channel:$('#ask_campaign_channel').val(), segment:segment};
            var requestVersion = ++requestId;
            form.find('.modal-body').prop('inert', true);
            error.empty();
            submit.prop('disabled', true);
            function failed(message) {
                if (requestId !== requestVersion) return;
                form.find('.modal-body').prop('inert', false);
                submit.prop('disabled', false);
                error.text(message || 'Could not prepare the draft. Review your selection and try again.');
            }
            PosnicPro.request({url:'ask-posnic/actions/draft',method:'POST',data:JSON.stringify({type:'campaign',payload:payload,campaignScope:campaignScope})},
                function (response) {
                    if (requestId !== requestVersion) return;
                    if (!response || response.type !== 'success' || !response.data) return failed(response && response.message);
                    modal.one('hidden.bs.modal', function () { self.reviewDraft(response.data); }).modal('hide');
                }, function (xhr) { failed(xhr && xhr.responseJSON && xhr.responseJSON.message); });
        });
    },

    bind: function () {
        this.bindCampaign();
        var self = this;
        if ($('#v-pills-ai').data('assist-settings-bound')) return;
        $('#v-pills-ai').data('assist-settings-bound',true);
        $('#ask_enable_all_actions').on('click', function () { $('.ask-allowed-action').prop('checked', true); $('#ask_pref_actions').prop('checked', true); });
        $(window).on('hashchange.askCheckout', function () {
            if (window.location.hash !== '#/sales/new') { self.checkout = null; $('#ask_checkout_payment').remove(); }
        });
        $('[data-ask-tab]').on('click', function () { self.settingsTab($(this).attr('data-ask-tab'), true); }).on('keydown', function (event) {
            var tabs = $('[data-ask-tab]:not([hidden])'), index = tabs.index(this);
            if (['ArrowRight', 'ArrowLeft', 'Home', 'End'].indexOf(event.key) === -1) return;
            event.preventDefault();
            index = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
            self.settingsTab(tabs.eq(index).attr('data-ask-tab'), true);
        });
        $('#ask_close_history').on('click', function () { $('#ask_history_panel').prop('hidden', true); $('#ask_load_history').attr('aria-expanded', 'false').trigger('focus'); });
        $('#ask_load_supplier_messages').on('click', function () { self.loadSupplierMessages(); });
        $('#ask_supplier_form').on('submit', function (event) {
            event.preventDefault();
            var payload = { purchase_order: $('#ask_supplier_po').val(), note: $('#ask_supplier_note').val() };
            $('#ask_supplier_modal').one('hidden.bs.modal', function () { self.prepareAction('supplier_message', payload); }).modal('hide');
        });
        $('#ask_sale_form').on('submit', function (event) {
            event.preventDefault();
            var type = self.saleRequestType || 'sale_draft';
            var payload = { customer_name: $('#ask_sale_customer').val(), lines_text: $('#ask_sale_lines').val() };
            $('#ask_sale_modal').one('hidden.bs.modal', function () { self.prepareAction(type, payload); }).modal('hide');
        });
        $('#ask_posnic_thread').on('click', '.ask-citation', function () {
            var button = $(this);
            var request = self.sourceRequest = (self.sourceRequest || 0) + 1;
            var query = '?revision=' + encodeURIComponent(button.attr('data-revision')) + '&chunk=' + encodeURIComponent(button.attr('data-chunk'));
            PosnicPro.get('ask-posnic/documents/' + encodeURIComponent(button.data('id')) + query, function (response) {
                if (request !== self.sourceRequest) return;
                if (!response || !response.data) return PosnicPro.alert('error', response && response.message || 'Source is no longer available.');
                $('#ask_source_title').text(response.data.title + ' · ' + response.data.revision);
                $('#ask_source_content').text(response.data.sections && response.data.sections.length ? response.data.sections.map(function (section) { return 'PDF · ' + section.page + '\n\n' + section.text; }).join('\n\n────────\n\n') : response.data.content);
                $('#ask_source_modal').modal('show');
            });
        });
        $('#ask_posnic_thread').on('click', '.ask-feedback', function () {
            var button = $(this);
            PosnicPro.request({ url: 'ask-posnic/feedback', method: 'POST', data: JSON.stringify({ conversation_id: self.conversationId, intent: button.data('intent'), rating: button.data('rating') }) }, function (response) {
                if (response && response.type === 'success') button.closest('.ask-posnic-feedback').text(PosnicPro.i18n.t('lang_feedback_saved', 'Feedback saved'));
            });
        });
        $('#ask_posnic_document_form').on('submit', function (event) {
            event.preventDefault();
            PosnicPro.request({ url: 'ask-posnic/documents', method: 'POST', data: JSON.stringify({ title: $('#ask_doc_title').val(), kind: $('#ask_doc_kind').val(), content: $('#ask_doc_content').val() }) }, function (response) {
                if (response && response.type === 'success') { $('#ask_posnic_document_form')[0].reset(); $('#ask_source_editor')[0].close(); self.loadDocuments(); PosnicPro.alert('success', PosnicPro.i18n.t('lang_knowledge_draft_saved', 'Knowledge draft saved.')); }
                else PosnicPro.alert('error', response.message || 'Could not save the document.');
            });
        });
        $('#ask_library_find').on('click', function () { self.loadDocuments(); });
        $('#ask_library_term').on('keydown', function (event) {
            if (event.key === 'Enter' && !event.originalEvent?.isComposing) {
                event.preventDefault();
                self.loadDocuments();
            }
        }).on('input', function () { if (!this.value) self.loadDocuments(); });
        $('#ask_source_modal').on('hidden.bs.modal', function () {
            self.sourceRequest = (self.sourceRequest || 0) + 1;
        });
        var reviewDialog = $('#ask_library_review'), reviewAction = $('#ask_library_status');
        var reviewClose = $('#ask_library_close'), reviewError = reviewDialog.find('[role=alert]');
        var currentReview;
        function clearReview() {
            currentReview = null;
            reviewDialog.find('#ask_library_title,#ask_library_meta,#ask_library_text').empty();
            reviewError.prop('hidden', true).empty();
            reviewAction.add(reviewClose).prop('disabled', false);
        }
        reviewClose.on('click', function () { reviewDialog[0].close(); });
        reviewDialog.on('cancel', function (event) {
            if (reviewClose.prop('disabled')) event.preventDefault();
        }).on('close', clearReview);
        $('#ask_posnic_documents,#ask_posnic_shared_documents').on('click', '.ask-doc-review', function () {
            var list = $(this).closest('#ask_posnic_documents,#ask_posnic_shared_documents'), id = this.dataset.id;
            var review = currentReview = { scope: self.scope, id: id, list: list, page: list.data('request') };
            function active() {
                return currentReview === review && self.scope === review.scope && list.data('request') === review.page;
            }
            function failed() {
                if (active()) PosnicPro.alert('error', PosnicPro.i18n.t('lang_could_not_update_the_document', 'Could not update the document.'));
            }
            PosnicPro.get('ask-posnic/documents/' + encodeURIComponent(id) + '?review=1', function (response) {
                if (!active()) return;
                var doc = response && response.data;
                if (!doc || doc._id !== id || !doc.review_version) return failed();
                review.version = doc.review_version;
                review.status = doc.status === 'published' ? 'retired' : 'published';
                $('#ask_library_title').text(doc.title);
                $('#ask_library_meta').text([doc.kind, doc.status, doc.revision].join(' · '));
                $('#ask_library_text').text(doc.content);
                reviewAction.text(review.status === 'published' ? PosnicPro.i18n.t('lang_publish_source', 'Publish source') :
                    PosnicPro.i18n.t('lang_retire_source', 'Retire source'));
                reviewDialog[0].showModal();
                reviewDialog.find('.assist-dialog-body').scrollTop(0).trigger('focus');
            }, failed);
        });
        reviewAction.on('click', function () {
            var review = currentReview;
            if (!review || this.disabled || !review.version || !reviewDialog[0].open) return;
            if (review.scope !== self.scope || review.page !== review.list.data('request')) return reviewDialog[0].close();
            reviewAction.add(reviewClose).prop('disabled', true);
            reviewError.prop('hidden', true);
            function failed(xhr) {
                if (currentReview !== review) return;
                reviewClose.prop('disabled', false);
                var conflict = xhr && xhr.status === 409;
                reviewAction.prop('disabled', !!conflict);
                reviewError.text(xhr && xhr.responseJSON && xhr.responseJSON.message ||
                    PosnicPro.i18n.t('lang_could_not_update_the_document', 'Could not update the document.')).prop('hidden', false);
            }
            PosnicPro.request({
                url: 'ask-posnic/documents/' + encodeURIComponent(review.id) + '/status', method: 'PATCH',
                data: JSON.stringify({ status: review.status, review_version: review.version })
            }, function (result) {
                if (currentReview !== review) return;
                if (!result || result.type !== 'success' || result.data?._id !== review.id ||
                    result.data.status !== review.status) return failed();
                reviewDialog[0].close();
                var page = review.page;
                if (page && self.scope === review.scope && review.list.data('request') === page)
                    self.loadDocumentPage(page.library, page.term, page.previous, review.id);
            }, failed);
        });
        $('#ask_doc_upload').on('click', function () {
            var file = $('#ask_doc_file')[0] && $('#ask_doc_file')[0].files[0];
            if (!file) return PosnicPro.alert('error', PosnicPro.i18n.t('lang_choose_a_pdf_markdown_or_text_file', 'Choose a PDF, Markdown, or text file.'));
            var form = new FormData();
            form.append('file', file);
            form.append('title', file.name.replace(/\.[^.]+$/, ''));
            PosnicPro.request({ url: 'ask-posnic/documents/upload', method: 'POST', data: form, contentType: false, processData: false }, function (response) {
                if (response && response.type === 'success') { $('#ask_doc_file').val(''); $('#ask_source_editor')[0].close(); self.loadDocuments(); PosnicPro.alert('success', response.message); }
                else PosnicPro.alert('error', response.message || 'Could not extract the document.');
            });
        });
        $('#ask_bundle_import').on('click', function () {
            var button = $(this), picker = $('#ask_bundle_file'), file = picker[0] && picker[0].files[0];
            var scope = self.scope, dialog = $('#ask_source_editor')[0];
            if (!file) return PosnicPro.alert('error', PosnicPro.i18n.t('lang_choose_the_exported_json_bundle', 'Choose the exported JSON bundle.'));
            if (button.prop('disabled')) return;
            button.prop('disabled', true).attr('aria-busy', 'true');
            picker.prop('disabled', true);
            function unlock() {
                button.prop('disabled', false).removeAttr('aria-busy');
                picker.prop('disabled', false);
                return scope === self.scope;
            }
            function failed(error) {
                if (!unlock()) return;
                var result = error && (error.responseJSON || error);
                if (result && result.data && result.data.imported) self.loadDocuments();
                PosnicPro.alert('error', result && result.message || 'Could not import the knowledge bundle.');
            }
            var reader = new FileReader();
            reader.onerror = reader.onabort = function () { failed(); };
            reader.onload = function () {
                if (scope !== self.scope || !dialog.open) return unlock();
                var bundle;
                try { bundle = JSON.parse(reader.result); }
                catch (_error) { return failed({ message: PosnicPro.i18n.t('lang_that_file_is_not_valid_json', 'That file is not valid JSON.') }); }
                PosnicPro.request({ url: 'ask-posnic/documents/import-bundle', method: 'POST', data: JSON.stringify(bundle) }, function (response) {
                    if (!response || response.type !== 'success') return failed(response);
                    if (!unlock()) return;
                    picker.val('');
                    dialog.close();
                    $('#ask_library_term').val('');
                    self.loadDocuments();
                    PosnicPro.alert('success', response.data.imported + ' published sources imported into the shop library.');
                }, failed);
            };
            reader.readAsText(file);
        });
        $('#ask_posnic_clear_history,#ask_delete_history').on('click', function () {
            if (!window.confirm(PosnicPro.i18n.t('lang_ask_delete_personal_confirm', 'Delete your AI Assist conversations and feedback for this outlet?'))) return;
            PosnicPro.request({ url: 'ask-posnic/history', method: 'DELETE' }, function (response) {
                if (response && response.type === 'success') { self.resetConversation(); PosnicPro.alert('success', PosnicPro.i18n.t('lang_ask_personal_deleted', 'Conversations and feedback deleted.')); }
            });
        });
        var scheduleTitle=$('#ask_schedule_editor-title').html();
        var scheduleError=$('#ask_schedule_error');
        $('[data-assist-dialog="ask_schedule_editor"]').on('click',function(){
            $('#ask_posnic_schedule_form').data('schedule-scope',self.scope);
        });
        $('#ask_schedule_editor').on('cancel',function(e){
            if ($(this).attr('aria-busy')==='true') e.preventDefault();
        }).on('close',function(){
            if (this.open) return;
            // A closed manual draft must not pass a recipient or retry key to another operator.
            var editorForm=$('#ask_posnic_schedule_form');
            editorForm.removeData('schedule-scope schedule-seed schedule-input schedule-request editing');
            editorForm[0].reset();
            reportPicker.trigger('change.select2');
            $('#ask_schedule_editor-title').html(scheduleTitle);
            scheduleError.prop('hidden',true).empty();
            $('#ask_schedule_editor .assist-dialog-body').scrollTop(0);
        });
        $('#ask_schedule_cancel').on('click', function () { document.getElementById('ask_schedule_editor').close(); });
        $('#ask_schedule_frequency').on('change', function () {
            $('#ask_schedule_time').prop('disabled',this.value === 'watch').closest('.form-group').prop('hidden',this.value === 'watch');
            $('#ask_schedule_weekday_field').prop('hidden', this.value !== 'weekly');
        }).trigger('change');
        const reportPicker = $('#ask_schedule_report');
        if ($.fn.select2 && !reportPicker.data('select2')) {
            reportPicker.select2({width:'100%', dropdownParent:$('#ask_schedule_editor'), minimumResultsForSearch:0});
            reportPicker.on('select2:open',function(){
                $('#ask_schedule_editor .select2-search__field').trigger('focus');
            });
        }
        $('#ask_schedule_report').on('change', function () {
            var expiry = this.value === 'stock_expiry';
            var reversal = ['refund_patterns', 'cancellation_patterns', 'reversal_review'].includes(this.value);
            var privateReview = reversal || ['business_alerts','business_health','staff_signals','business_review','replenishment','branch_performance','customer_balances','payment_reminders'].includes(this.value);
            var channel = $('#ask_schedule_channel'), destination = $('#ask_schedule_destination');
            if (privateReview) channel.val('email');
            channel.prop('disabled',privateReview);
            channel.add(destination).closest('.form-group').prop('hidden',privateReview);
            if (privateReview || destination.prop('disabled')) destination.val('');
            destination.prop('disabled',privateReview).attr('placeholder',privateReview ? 'Your account email' : '');
            var note = this.value === 'product_loss' ? 'Shows products with negative gross profit by currency, up to 500 per currency.' :
                this.value === 'register_outliers' ? 'Compares shortages and overages against 8 to 30 verified closes per till from the preceding 90 days.' :
                this.value === 'register_variance' ? 'Compares expected cash with up to 500 closing counts and checks for tills still open after 24 hours or with conflicting timestamps.' : '';
            var canFilter=['product_loss','register_variance','stale_registers'].includes(this.value);
            $('#ask_schedule_findings').prop('hidden',!canFilter);
            $('#ask_schedule_exceptions').prop('disabled',!canFilter);
            $('#ask_schedule_monitor_note').prop('hidden', !note).text(note ? note + ' Covers the previous complete day, seven days or month.'+
                (canFilter?'':' Delivered even when no issues are found.') : '');
            if (this.value === 'stale_registers') $('#ask_schedule_monitor_note').prop('hidden',false).text(
                'Checks current tills at delivery time. Flags sessions reaching the selected duration and missing or conflicting timestamps. No drawer is closed.');
            if (this.value === 'slow_items') $('#ask_schedule_monitor_note').prop('hidden',false).text(
                PosnicPro.i18n.t('lang_slow_stock_period_note','Shows up to ten stocked products with the fewest units sold in the last complete period. Includes products with no sales.'));
            if (this.value === 'dormant_stock') $('#ask_schedule_monitor_note').prop('hidden',false).text(
                'Checks stock without sales in the previous month or seven days. Daily reports review the last 30 complete days.');
            if (this.value === 'clearance_review') $('#ask_schedule_monitor_note').prop('hidden',false).text(
                'Reviews 30 complete days of demand. Recommendations never change prices or activate promotions.');
            var stockout = this.value === 'stockout_alert';
            var canWatch = stockout || this.value === 'replenishment';
            var frequency = $('#ask_schedule_frequency');
            frequency.find('[value="watch"]').prop('hidden',!canWatch).prop('disabled',!canWatch);
            if (!canWatch && !frequency.val()) frequency.val('daily');
            frequency.trigger('change');
            if (stockout) $('#ask_schedule_monitor_note').prop('hidden',false).text(
                'Alerts when a tracked item drops from positive stock to zero or below. Enable stock management first. Late or missing stock logs can leave gaps.');
            if (this.value === 'branch_performance') $('#ask_schedule_monitor_note').prop('hidden',false).text(
                'Compares sales across all assigned branches with the previous period. Bills and average bill are grouped by currency. Sent only to your account email.');
            $('#ask_schedule_stale_window').prop('hidden',this.value!=='stale_registers');
            $('#ask_schedule_stale_hours').prop('disabled',this.value!=='stale_registers');
            var decline = this.value === 'sales_drop';
            $('#ask_schedule_decline_window').prop('hidden', !decline);
            $('#ask_schedule_decline_percent').prop('disabled', !decline);
            if (decline) $('#ask_schedule_monitor_note').prop('hidden',false).text(
                'Compares the last two completed periods by currency. Sends only for declines at or above this threshold or if totals need review.');
            if (this.value === 'purchase_increases') $('#ask_schedule_monitor_note').prop('hidden',false).text(
                'Checks received prices for the previous complete period. Sends only increases or incomplete price records.');
            $('#ask_schedule_limit_window').prop('hidden',this.value!=='replenishment');
            $('#ask_schedule_proposal_limit').prop('disabled',this.value!=='replenishment');
            if (this.value === 'replenishment') $('#ask_schedule_monitor_note').prop('hidden',false).text(
                'Every check alerts you to new shortages and changes in order eligibility. Timed summaries include ongoing shortages. Suppliers are never contacted.');
            if (this.value === 'business_alerts') $('#ask_schedule_monitor_note').prop('hidden',false).text('Checks sales declines of at least 20%, supplier price increases and unusual till differences for the last complete period. Only findings and incomplete records go to your account email.');
            if (this.value === 'business_health') $('#ask_schedule_monitor_note').prop('hidden',false).text(PosnicPro.i18n.t('lang_completed_period_results_and_current_inven', 'Completed period results and current inventory and balances go only to your account email.'));
            if (this.value === 'business_review') $('#ask_schedule_monitor_note').prop('hidden',false).text(
                'Compare completed periods and review suggested improvements. Only your account email receives the report.');
            if (this.value === 'staff_signals') $('#ask_schedule_monitor_note').prop('hidden',false).text(
                'Review repeated price overrides, voids, refunds and denied actions, plus role and permission changes. Sent only to your account email.');
            if (reversal) $('#ask_schedule_monitor_note').prop('hidden',false).text(
                'Only your account receives an email when two events of the same type occur on one outlet day or a receipt has multiple returns in the period. Review flagged records before taking action.');
            if (privateReview && !reversal && !['business_alerts','business_health','staff_signals','business_review','replenishment','branch_performance'].includes(this.value)) $('#ask_schedule_monitor_note').prop('hidden',false).text(
                (this.value === 'payment_reminders' ? PosnicPro.i18n.t('lang_review_drafts_for_overdue_balances', 'Review drafts for overdue balances.') : PosnicPro.i18n.t('lang_review_open_invoices_and_past_due_amounts', 'Review open invoices and past-due amounts by customer.')) +
                ' Uses current balances at run time. Sent only to your account email. No customers are contacted.');
            $('#ask_schedule_stock_mode').prop('hidden',this.value!=='low_stock' && !(stockout && $('#ask_posnic_schedule_form').data('stock-target')));
            $('#ask_schedule_stock_alert').prop('disabled',this.value!=='low_stock');
            $('#ask_schedule_expiry_window').prop('hidden', !expiry);
            $('#ask_schedule_expiry_days, #ask_schedule_expiry_alert').prop('disabled', !expiry);
        }).trigger('change');
        $('#ask_posnic_schedule_form').on('reset', function () {
            self.setStockTarget(null);
            setTimeout(function () { $('#ask_schedule_report, #ask_schedule_frequency').trigger('change'); }, 0);
        }).on('submit', function (event) {
            event.preventDefault();
            var form = $(this), save = form.find('[type="submit"]');
            if (save.prop('disabled')) return;
            scheduleError.prop('hidden',true).empty();
            var time = $('#ask_schedule_time').val().split(':');
            var data = {
                report: $('#ask_schedule_report').val(), frequency: $('#ask_schedule_frequency').val(),
                hour: Number(time[0]), minute: Number(time[1]), weekday: Number($('#ask_schedule_weekday').val()),
                timezone: $('#ask_schedule_timezone').val(), channel: $('#ask_schedule_channel').val(),
                destination: $('#ask_schedule_destination').val()
            };
            if (data.report === 'replenishment' && $('#ask_schedule_proposal_limit').val().trim())
                data.proposal_limit=$('#ask_schedule_proposal_limit').val().trim();
            if (data.report === 'stale_registers') data.stale_hours = $('#ask_schedule_stale_hours')[0].valueAsNumber;
            if (data.report === 'sales_drop') data.decline_percent = $('#ask_schedule_decline_percent')[0].valueAsNumber;
            if (data.report === 'stock_expiry') data.expiry_days = $('#ask_schedule_expiry_days')[0].valueAsNumber;
            if ($('#ask_schedule_exceptions').is(':enabled:checked')) data.exceptions_only=true;
            if (data.report==='low_stock' && $('#ask_schedule_stock_alert').is(':checked')) data.stock_alert=true;
            if(form.data('stock-target'))data.stock_target=form.data('stock-target');
            if (data.report==='stock_expiry' && $('#ask_schedule_expiry_alert').is(':checked')) data.expiry_alert=true;
            var retries=form.find('[name="assist-retries"]:checked').val();
            if(retries!==undefined)data.retry_limit=Number(retries);
            var editing=form.data('editing');
            if(editing){
                data.id=editing._id;
                data.enabled=editing.enabled;
                data.revision=editing.updated_at;
            }
            var scope=form.data('schedule-scope'), parts=(scope||'').split(':');
            var dialog=$('#ask_schedule_editor'), controls=dialog.find(':input:enabled');
            var changed='The outlet or operator changed. Close this form and review the schedule again.';
            if (!dialog[0].open || scope!==self.scope || parts.length!==3 || !parts.every(Boolean)) return failed(changed);
            data.review_scope={outlet:parts[1],operator:parts[2]};
            var signature=JSON.stringify(data);
            if (form.data('schedule-input')!==signature) {
                var key=form.data('schedule-seed') || Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2,'0')).join('');
                form.data('schedule-input',signature).data('schedule-request',key);
            }
            data.request_id=form.data('schedule-request');
            dialog.attr('aria-busy','true');
            controls.prop('disabled',true);
            function unlock(){
                controls.prop('disabled',false);
                dialog.removeAttr('aria-busy');
            }
            function failed(message) {
                unlock();
                var explanation=message || (editing ? PosnicPro.i18n.t('lang_edit_unconfirmed_refresh_your_schedules_to', 'Edit unconfirmed. Refresh your schedules to check the saved time and delivery settings.') : PosnicPro.i18n.t('lang_save_unconfirmed_retry_without_changing_th', 'Save unconfirmed. Retry without changing the details to check this request safely.'));
                if (!dialog[0].open) return PosnicPro.alert('error',explanation);
                scheduleError.text(explanation).prop('hidden',false).trigger('focus');
                scheduleError[0].scrollIntoView({block:'center'});
            }
            function matches(row){
                if (!row || !row._id || [row.license,row.branch_id,row.user_id].join(':')!==scope ||
                    row.enabled!==(data.enabled!==false) || !Number.isFinite(Date.parse(row.updated_at)) ||
                    !Number.isFinite(Date.parse(row.next_run_at))) return false;
                if (!!data.exceptions_only!==!!row.exceptions_only) return false;
                if (!!data.stock_alert!==!!row.stock_alert) return false;
                if (['id','name','sku','unit','below','inclusive'].some(function(key){return data.stock_target?.[key]!==row.stock_target?.[key];})) return false;
                if (!!data.expiry_alert!==!!row.expiry_alert) return false;
                if (editing && (row._id!==data.id || Date.parse(row.updated_at)<=Date.parse(data.revision))) return false;
                var recipient=data.destination.trim().toLowerCase();
                if(data.channel!=='email') recipient=recipient.replace(/[\s()-]/g,'');
                if(!row.destination || (recipient && row.destination!==recipient)) return false;
                if(!self.scheduleLimitMatches(data.proposal_limit,row.proposal_limit))return false;
                return ['report','frequency','channel','timezone','hour','minute','weekday','retry_limit','expiry_days','decline_percent','stale_hours']
                    .every(function(k){return data[k]===undefined || data[k]===row[k];});
            }
            function verify(receipt){
                if(self.scope!==scope)return failed(changed);
                PosnicPro.request({url:'ask-posnic/schedules?mine=1'},function(result){
                    if(self.scope!==scope)return failed(changed);
                    var rows=result && result.type==='success' && result.data;
                    var saved=Array.isArray(rows) && rows.find(function(row){return row._id===(receipt?receipt._id:data.id);});
                    if(!matches(saved) || (receipt && (saved.updated_at!==receipt.updated_at || saved.destination!==receipt.destination ||
                        saved.proposal_limit!==receipt.proposal_limit)))
                        return failed();
                    form.removeData('schedule-request schedule-input');
                    unlock();
                    dialog[0].close();
                    self.loadSchedules(editing?undefined:saved._id);
                    PosnicPro.alert('success', PosnicPro.i18n.t('lang_schedule_verified_in_your_saved_reports', 'Schedule verified in your saved reports.'));
                },function(){failed();});
            }
            PosnicPro.request({url:'ask-posnic/schedules',method:'POST',data:JSON.stringify(data)},function(response){
                if(!response || response.type!=='success')return failed(response && response.message);
                if(!matches(response.data))return failed();
                verify(response.data);
            },function(xhr){
                if(!xhr?.responseJSON && editing)return verify();
                failed(xhr?.responseJSON?.message);
            });
        });
        $('#ask_posnic_preferences_form').on('submit', function (event) {
            event.preventDefault();
            var version = self.preferenceVersion, scope = self.scope, tab = self.activeSettingsTab;
            if (self.preferenceSaving || !self.admin || !version) return;
            var section = $('#ask-settings-' + tab);
            var payload = { preference_version: version }, current = self.preferenceFields();
            // Keep edits made across tabs, but never rewrite untouched controls.
            Object.keys(current).forEach(function (key) {
                if (JSON.stringify(current[key]) !== JSON.stringify(self.originalPreferences[key])) payload[key] = current[key];
            });
            var buttons = $('button[form="ask_posnic_preferences_form"]');
            function done() {
                self.preferenceSaving = false;
                buttons.prop('disabled', false).removeAttr('aria-busy');
                return scope === self.scope && version === self.preferenceVersion;
            }
            function failed(error) {
                if (!done()) return;
                var body = error && (error.responseJSON || error);
                var message = body && body.message || 'Could not save AI Assist settings.';
                if (error && error.status === 409) {
                    self.preferenceVersion = null;
                    buttons.prop('disabled', true);
                    var alert = $('<div class="alert alert-warning ask-policy-conflict" role="alert">');
                    $('<span>').text(message).appendTo(alert);
                    var reload = $('<button type="button" class="btn btn-outline-primary">')
                        .text(PosnicPro.i18n.t('lang_reload', 'Reload')).on('click', function () {
                            self.loadStatus();
                        }).appendTo(alert);
                    alert.insertBefore(section.find('.ask-settings-save').first());
                    reload.trigger('focus');
                    alert[0].scrollIntoView({ block: 'center' });
                } else PosnicPro.alert('error', message);
            }
            function savePreferences() {
                if (self.preferenceSaving || scope !== self.scope || version !== self.preferenceVersion) return;
                if (Object.keys(payload).length === 1) {
                    PosnicPro.alert('success', tab === 'usage' ? PosnicPro.i18n.t('lang_ai_settings_saved', 'AI settings saved.') : PosnicPro.i18n.t('lang_no_changes_to_save', 'No changes to save.'));
                    return;
                }
                self.preferenceSaving = true;
                buttons.prop('disabled', true).attr('aria-busy', 'true');
                PosnicPro.request({ url: 'ask-posnic/preferences', method: 'PUT', data: JSON.stringify(payload) }, function (response) {
                    if (!response || response.type !== 'success') return failed(response);
                    if (!done()) return;
                    self.loadStatus();
                    PosnicPro.alert('success', response.message);
                }, failed);
            }
            if (tab === 'usage') PosnicPro.settings.ai.save(savePreferences);
            else savePreferences();
        });
        $('#ask_posnic_recovery').on('click', '.ask-recovery-action', function () { self.checkActionOutcome({ id: $(this).data('id'), type: $(this).data('type') }); });
    }
};
