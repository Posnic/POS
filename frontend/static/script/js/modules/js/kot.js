PosnicPro.kot = {
    currentTableNumber: null,
    currentTableId: null,

    // Match api/src/utils/spice-level.js. Never turn a boolean into an order.
    spiceLevel: function (value) {
        if (typeof value !== 'number' && typeof value !== 'string') return 0;
        const level = Number(value);
        return [1,2,3].includes(level) ? level : 0;
    },
    spiceLabel: function (value) {
        const level = PosnicPro.kot.spiceLevel(value);
        if (!level) return '';
        const [key,word] = [['lang_spice_mild','Mild'],['lang_spice_medium','Medium'],['lang_spice_spicy','Spicy']][level-1];
        return PosnicPro.i18n.t('lang_kot_print_spice','Spice') + ' · ' +
            PosnicPro.i18n.t(key,word) + ' (' + level + '/3)';
    },

    editLine: function (item, quantity) {
        var inlinePrice = item.sale_inline_item_price;
        var line = {
            product_id: item.item_id || item.product_id,
            quantity: quantity == null ? item.item_quantity : quantity,
            price: item.pricing && item.pricing.version === 1 ? item.pricing.selling_price :
                (inlinePrice != null && String(inlinePrice).trim() !== '' && Number.isFinite(Number(inlinePrice)) ?
                    Number(inlinePrice) : (item.selling_price != null ? item.selling_price : item.item_price))
        };
        ['line_id', 'modifiers', 'seat', 'course', 'held', 'allergies', 'allergy_note', 'item_description'].forEach(function (key) {
            if (item[key] !== undefined) line[key] = item[key];
        });
        return line;
    },

    showDataTablePage: function (module, table_number) {
        if (!table_number && PosnicPro.kot_v2) return PosnicPro.kot_v2.showDataTablePage();
        PosnicPro.sales.recentSaleAction = false;
        var loader = $(".loader-table-kot");
        loader.find(".loadingSpinner:first").remove();

        if (PosnicPro.dashboard && typeof PosnicPro.dashboard.datePicker === 'function') {
            PosnicPro.dashboard.datePicker();
        }

        PosnicPro.HideSideBarModal();
        $('.nav-link-active,.tab-pane-active,.dropdown-item').removeClass('active');
        $(".vertical-layout").removeClass("toggle-menu");
        $(".vertical-menu li a").removeClass("active");
        $('#v-pills-dashboard-tab,#view_kot_page').addClass('active');
        $('#v-pills-dashboard').addClass('show active');
        $('.page_loader,#osk-container,#closeSaleButton,#closeEditButton').hide();
        $('.page-title-box,#kot').show();
        if (PosnicPro.kotPrint) PosnicPro.kotPrint.restore();

        // Load tables first, then select the specified table if provided
        if (table_number) {
            console.log('Loading KOT page with table:', table_number);
            PosnicPro.kot.loadTables(function () {
                // After tables are loaded, check if the table exists and has KOTs
                PosnicPro.kot.selectTableFromURL(table_number);
            });
        } else {
            PosnicPro.kot.loadTables();
            // Clear KOT details panel when no table is selected
            var detailsPanel = $('#kot_table_details');
            var emptyStateHtml = '<div class="text-center" style="padding: 100px 20px; color: #6c757d;"><i class="feather icon-arrow-left" style="font-size: 48px; margin-bottom: 20px; opacity: 0.3;"></i><p style="font-size: 16px; margin: 0;"><lang class="lang_select_a_table_from_the_left_to_view_kot_d">Select a table from the left to view KOT details</lang></p></div>';
            detailsPanel.html(emptyStateHtml);
        }

        $('#image_sidebar_dashboard,#image_sidebar_newsale').hide();
        $('.dashboard_img_menu').hide();
        $('#image_sidebar_salehistry').show();

        var balanceLoader = $(".loader-sales-balance");
        balanceLoader.find(".loadingSpinner:first").remove();
    },

    selectedTable: null,

    goToSalesWithTable: function (table_number, pax_count) {
        console.log('Going to sales with table:', table_number, 'PAX:', pax_count);

        // Set up sales context
        PosnicPro.sales = PosnicPro.sales || {};
        
        // ✅ Reset submission flag before navigating to sales
        PosnicPro.sales.submissionInProgress = false;
                $("#save_btn").prop('disabled', false);
                $("#save_submit").removeClass('disabled');
        
        PosnicPro.sales.saleProcess = 'KOT';
        PosnicPro.sales.selectedTable = {
            id: table_number === 'TA' ? 'TA' : 'table_' + table_number,
            tableNumber: table_number
        };

        // Set up KOT order context
        PosnicPro.kotorder = PosnicPro.kotorder || {};
        PosnicPro.kotorder.kotTableNumber = table_number;
        PosnicPro.kotorder.kotOrderType = table_number === 'TA' ? 'Take away' : 'Dine-in';
        PosnicPro.kotorder.kotPersonCount = parseInt(pax_count) || 0;
        PosnicPro.kotorder.selectedPerson = parseInt(pax_count) || 0;

        // Set dine type
        $('#sale_dine_type').val(table_number === 'TA' ? 'Take away' : 'Dine-in');
        
        // ✅ Reset button states
        $("#save_btn").prop('disabled', false);
        $("#save_submit").removeClass('disabled');

        console.log('Navigating to sales/new with pre-filled data');

        // Navigate to sales page
        if (typeof hasher !== 'undefined') {
            hasher.setHash('sales/new');
        } else {
            window.location.hash = '#/sales/new';
        }
    },

    selectTableFromURL: function (table_number) {
        console.log('Selecting table from URL:', table_number);

        // Check if table exists in the loaded table list (DOM)
        // loadTables API already filters tables with active orders
        var tableBox = $('[data-table-number="' + table_number + '"]');

        if (tableBox.length > 0) {
            // Table exists in DOM, meaning it has active KOTs
            var tableId = tableBox.data('table-id');
            console.log('Table found in loaded list, selecting:', table_number);

            // Set current table
            PosnicPro.kot.currentTableNumber = table_number;
            PosnicPro.kot.currentTableId = tableId;

            // Highlight the table
            $('.kot-table-box').css({
                'background': 'white',
                'transform': 'scale(1)',
                'box-shadow': 'none'
            });
            tableBox.css({
                'background': '#e3f2fd',
                'transform': 'scale(1.05)',
                'box-shadow': '0 4px 8px rgba(33, 150, 243, 0.3)'
            });

            // Load table details
            PosnicPro.kot.loadTableDetails(table_number);
        } else {
            // Table not in DOM = no active KOTs, redirect to #/kot
            console.log('Table not in loaded list (no active KOTs), redirecting to #/kot');
            if (typeof hasher !== 'undefined') {
                hasher.changed.active = false;
                hasher.setHash('kot');
                hasher.changed.active = true;
            } else {
                window.location.hash = '#/kot';
            }
            // Clear current table and show empty state
            PosnicPro.kot.currentTableNumber = null;
            PosnicPro.kot.currentTableId = null;
            var detailsPanel = $('#kot_table_details');
            var emptyStateHtml = '<div class="text-center" style="padding: 100px 20px; color: #6c757d;"><i class="feather icon-arrow-left" style="font-size: 48px; margin-bottom: 20px; opacity: 0.3;"></i><p style="font-size: 16px; margin: 0;"><lang class="lang_select_a_table_from_the_left_to_view_kot_d">Select a table from the left to view KOT details</lang></p></div>';
            detailsPanel.html(emptyStateHtml);
        }
    },

    loadTables: function (callback, quiet) {
        if (PosnicPro.kot._tablesLoading) return;
        PosnicPro.kot._tablesLoading = true;
        var loader = $(".loader-table-kot");
        if (!quiet) $("<div class='loadingSpinner'></div>").appendTo(loader);

        // Use optimized API to get only tables with active orders
        PosnicPro.get('sales/getTablesWithActiveOrders', function (response) {
            PosnicPro.kot._tablesLoading = false;
            loader.find(".loadingSpinner:first").remove();

            if (response.type === 'success' && response.data) {
                var tables = response.data.tables || [];
                var hasTakeaway = response.data.has_takeaway || false;

                $('#kot_tables_grid').empty();

                // Render only tables with active orders
                if (tables.length > 0 || hasTakeaway) {
                    $('#kot_no_tables').hide();

                    // Render table boxes for tables with orders (already sorted by backend)
                    tables.forEach(function (tableNumber) {
                        var table = {
                            tableorder_id: 'table_' + tableNumber,
                            tableorder_value: tableNumber,
                            isCustom: false
                        };
                        PosnicPro.kot.renderTableBox(table);
                    });

                    // Add Takeaway as TA table box if it has active orders
                    if (hasTakeaway) {
                        var taTable = {
                            tableorder_id: 'takeaway_ta',
                            tableorder_value: 'TA',
                            isCustom: false
                        };
                        PosnicPro.kot.renderTableBox(taTable);
                    }
                } else {
                    $('#kot_no_tables').show();
                }

                // Call callback if provided
                if (callback && typeof callback === 'function') {
                    callback(tables, hasTakeaway);
                }
            } else if (!quiet) {
                $('#kot_tables_grid').empty();
                $('#kot_no_tables').show();
            }
        }, function (xhr) {
            PosnicPro.kot._tablesLoading = false;
            loader.find(".loadingSpinner:first").remove();
            if (quiet) return;
            var response = jQuery.parseJSON(xhr.responseText);
            PosnicPro.alert(response.type, response.message);
        });
    },


    renderCustomTables: function () {
        // Load custom table numbers from localStorage
        var customTables = PosnicPro.kot.getCustomTables();
        if (customTables && customTables.length > 0) {
            customTables.forEach(function (tableNumber) {
                var customTable = {
                    tableorder_id: 'custom_' + tableNumber,
                    tableorder_value: tableNumber,
                    isCustom: true
                };
                PosnicPro.kot.renderTableBox(customTable);
            });
        }
    },

    getCustomTables: function () {
        try {
            var tables = localStorage.getItem('kot_custom_tables');
            return tables ? JSON.parse(tables) : [];
        } catch (e) {
            return [];
        }
    },

    addCustomTable: function (tableNumber) {
        var customTables = PosnicPro.kot.getCustomTables();
        if (customTables.indexOf(tableNumber) === -1) {
            customTables.push(tableNumber);
            localStorage.setItem('kot_custom_tables', JSON.stringify(customTables));
        }
    },

    removeCustomTable: function (tableNumber) {
        var customTables = PosnicPro.kot.getCustomTables();
        var index = customTables.indexOf(tableNumber);
        if (index > -1) {
            customTables.splice(index, 1);
            localStorage.setItem('kot_custom_tables', JSON.stringify(customTables));
        }
    },

    renderTableBox: function (table) {
        var isCustom = table.isCustom || false;
        var isTakeaway = table.tableorder_value === 'TA';
        var tableId = String(table.tableorder_id || table.tableorder_value || '');
        var tableNumber = String(table.tableorder_value || '');

        // Different colors for Take Away
        var boxColor = isTakeaway ? '#ffe0b2' : '#d4edda';
        var numberColor = isTakeaway ? '#ff9800' : '#a3d9a5';
        var $tableBox = $('<a class="kot-table-box page_url"><h2 class="mb-0"></h2></a>')
            .attr({
                href: '#/kot/' + encodeURIComponent(tableNumber),
                'data-table-id': tableId,
                'data-table-number': tableNumber
            })
            .css({
                position: 'relative', aspectRatio: '1', border: '2px solid ' + boxColor,
                borderRadius: '12px', display: 'flex', flexDirection: 'column',
                alignItems: 'center', justifyContent: 'center', cursor: 'pointer',
                transition: 'all 0.3s', background: 'white', minHeight: '100px',
                marginBottom: '10px', textDecoration: 'none'
            });
        $tableBox.find('h2').text(tableNumber).css({ fontWeight: 700, color: numberColor, fontSize: '36px' });
        if (isTakeaway) {
            $('<div><lang class="lang_take_away_2">Take Away</lang></div>')
                .css({ fontSize: '12px', color: '#ff9800', fontWeight: 600, marginTop: '4px' })
                .appendTo($tableBox);
        }
        $('#kot_tables_grid').append($tableBox);
    },

    addCustomTableBox: function () {
        var customTableHtml = `
            <div style="position: relative; aspect-ratio: 1; border: 2px dashed #17a2b8; border-radius: 12px; 
                        display: flex; flex-direction: column; align-items: center; justify-content: center; 
                        background: #f8f9fa; min-height: 100px; padding: 10px; margin-bottom: 10px;">
                <input type="text" class="form-control form-control-sm" id="custom_table_number_input" 
                       placeholder="Custom #" data-t-placeholder="lang_custom" style="text-align: center; font-size: 14px; margin-bottom: 8px; border: 1px solid #17a2b8;">
                <button type="button" class="btn btn-sm btn-info" onclick="PosnicPro.kot.addCustomTableKOT()" style="padding: 4px 12px;" aria-label="Add" data-t-aria-label="lang_nav_add">
                    <i class="feather icon-plus" style="font-size: 14px;"></i>
                </button>
            </div>
        `;
        $('#kot_tables_grid').append(customTableHtml);
    },

    selectTableWithAnimation: function (tableId, tableNumber, element) {
        // Remove previous selection
        $('.kot-table-box').css({
            'background': 'white',
            'transform': 'scale(1)',
            'box-shadow': 'none'
        });

        // Highlight selected table box IMMEDIATELY before API call
        $(element).css({
            'background': '#e3f2fd',
            'transform': 'scale(1.05)',
            'box-shadow': '0 4px 8px rgba(33, 150, 243, 0.3)'
        });

        // Force repaint to ensure highlight shows immediately
        element.offsetHeight;

        PosnicPro.kot.selectedTable = { id: tableId, number: tableNumber };

        // Set currentTableNumber so it persists for refresh operations
        PosnicPro.kot.currentTableNumber = tableNumber;
        PosnicPro.kot.currentTableId = tableId;
        console.log('Table selected - currentTableNumber set to:', tableNumber);

        // Show loading spinner and load table details
        PosnicPro.kot.loadTableDetails(tableNumber);
    },

    /*
     * BACK TO A CLEAN FLOOR, WITHOUT LEAVING IT.
     *
     * Owner, after settling a bill: "if i click take payment and payment
     * is over then remove that table from screen and also clear from that
     * able" - and, about the screen jumping: "it mean page refreshed and
     * selected table not selected more".
     *
     * What was here bounced the whole app through #/dashboard and back to
     * #/kot "to force change detection": the dashboard was built, thrown
     * away and the KOT screen rebuilt from nothing, twice a settlement.
     * On a slow till that is a visible flash of the wrong page.
     *
     * There is nothing to force. Both halves of this screen are filled by
     * a request, so asking again IS the refresh. The selection is dropped,
     * the panel goes back to its prompt straight away, and the grid is
     * re-read - a settled ticket is no longer in getTablesWithActiveOrders,
     * so the table leaves the screen on its own, which is the whole of
     * "remove that table". The address is put back to #/kot without waking
     * the router, so a stale #/kot/6 cannot re-select a table that has
     * just been paid for and gone.
     */
    refreshKOTData: function () {
        PosnicPro.kot.currentTableNumber = null;
        PosnicPro.kot.currentTableId = null;
        PosnicPro.kot.selectedTable = null;

        /* One line, because the i18n scanner reads the <lang> element out of
           the source: splitting the tag from its words hides the phrase. */
        var emptyStateHtml = '<div class="text-center" style="padding: 100px 20px; color: #6c757d;"><i class="feather icon-arrow-left" style="font-size: 48px; margin-bottom: 20px; opacity: 0.3;"></i><p style="font-size: 16px; margin: 0;"><lang class="lang_select_a_table_from_the_left_to_view_kot_d">Select a table from the left to view KOT details</lang></p></div>';

        /* Not on the KOT screen (settled from KOT History, say): go to it
           and let the page build itself with no table selected. */
        if (!$('#kot').is(':visible')) {
            if (typeof hasher !== 'undefined') {
                hasher.setHash('kot');
            } else {
                window.location.hash = '#/kot';
            }
            return;
        }

        if (typeof hasher !== 'undefined' && hasher.getHash() !== 'kot') {
            hasher.changed.active = false;
            hasher.setHash('kot');
            hasher.changed.active = true;
        }

        $('#kot_table_details').html(emptyStateHtml);
        $('.kot-table-box').css({
            'background': 'white',
            'transform': 'scale(1)',
            'box-shadow': 'none'
        });

        /* A short breath before re-reading, because some of the callers
           here (cancel, update) trigger work that finishes just after the
           response they were waiting on. */
        setTimeout(function () {
            PosnicPro.kot.loadTables();
        }, 400);
    },

    loadTableDetails: function (tableNumber, quiet, returnTo) {
        console.log('=== loadTableDetails called for table:', tableNumber);
        var detailsPanel = $('#kot_table_details');
        console.log('Right panel element found:', detailsPanel.length > 0);

        var loadingHtml = '<div class="text-center" style="padding: 60px 20px;"><div class="loadingSpinner"></div><p class="text-muted mt-3"><lang class="lang_loading_table_details">Loading table details...</lang></p></div>';
        if (!quiet) detailsPanel.html(loadingHtml);

        /*
         * ONLY WHAT IS STILL OPEN.
         *
         * Owner: "when table clicked its howing old order".
         *
         * The grid on the left is drawn by getTablesWithActiveOrders,
         * which matches branch + sale_process KOT + payment_status
         * 'Unpaid'. This panel asked for the same table WITHOUT the
         * payment clause, so the two disagreed: a table stayed on screen
         * because one ticket on it was open, and tapping it listed every
         * KOT that table has ever had, settled ones included, each with a
         * live Take Payment button beside it.
         *
         * The literal 'Unpaid' is the word the sale carries - the same
         * one the floor query uses. Matching it exactly is deliberate:
         * what the grid will not show, this must not show either.
         *
         * The two copies of this query further down the file take the
         * same clause. Nothing calls them today, and that is exactly how
         * one of them would come back wrong.
         */
        var filters = {
            sale_process: 'KOT',
            payment_status: 'Unpaid'
        };
        
        if (tableNumber === 'TA') {
            filters.dine_type = 'Take away';
        } else {
            filters.table_number = tableNumber;
        }

        var params = {
            url: 'sales',
            data: {
                page: 1,
                limit: 100,
                filters: JSON.stringify(filters)
            }
        };

        PosnicPro.get(params, function (response) {
            if (PosnicPro.kot.currentTableNumber !== tableNumber) return;
            if (returnTo && !returnTo.valid()) return;
            if (quiet && !returnTo && detailsPanel.find('.kot-update-btn:visible,.kot-discard-review:visible').length) return;
            if (quiet && (document.getElementById('kot-history-detail') || $('.modal.show:visible').length ||
                (document.activeElement && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)))) return;
            if (quiet && (response.type !== 'success' || !response.data)) return;
            const restoreFocus = returnTo && document.activeElement === returnTo.trigger;
            var signature = JSON.stringify(response.data);
            if (quiet && PosnicPro.kot._detailsTable === tableNumber && PosnicPro.kot._detailsSignature === signature) return;
            PosnicPro.kot._detailsTable = tableNumber;
            PosnicPro.kot._detailsSignature = signature;
            console.log('loadTableDetails API response:', response);
            var kotList = [];
            var kotCount = 0;

            if (response.type === 'success' && response.data && response.data.list && response.data.list.length > 0) {
                kotList = response.data.list;
                kotCount = response.data.total;
            }

            console.log('KOT count for table ' + tableNumber + ':', kotCount);
            console.log('KOT list:', kotList);

            // Update KOT count badge on the table box
            var tableBox = $('[data-table-number="' + tableNumber + '"]');
            var countBadge = tableBox.find('.kot-count-badge');
            if (kotCount > 0) {
                countBadge.text(kotCount).show();
            } else {
                countBadge.hide();

                // If this is a custom table with no KOTs, remove it
                var customTables = PosnicPro.kot.getCustomTables();
                if (customTables.indexOf(tableNumber) > -1) {
                    PosnicPro.kot.removeCustomTable(tableNumber);
                    tableBox.fadeOut(300, function () {
                        $(this).remove();
                    });
                }
            }

            // If no KOTs, show empty state and clear selection
            if (kotCount === 0) {
                console.log('No KOTs found - showing empty state');
                var emptyStateHtml = '<div class="text-center" style="padding: 100px 20px; color: #6c757d;"><i class="feather icon-arrow-left" style="font-size: 48px; margin-bottom: 20px; opacity: 0.3;"></i><p style="font-size: 16px; margin: 0;"><lang class="lang_select_a_table_from_the_left_to_view_kot_d">Select a table from the left to view KOT details</lang></p></div>';
                detailsPanel.html(emptyStateHtml);

                // Clear current table selection
                PosnicPro.kot.currentTableNumber = null;
                PosnicPro.kot.currentTableId = null;

                // Remove highlight from table boxes
                $('.kot-table-box').css({
                    'background': 'white',
                    'transform': 'scale(1)',
                    'box-shadow': 'none'
                });
            } else {
                // Render details panel with KOT list
                var detailsHtml = PosnicPro.kot.buildTableDetailsPanel(tableNumber, kotList, kotCount);
                console.log('Updating right panel HTML, length:', detailsHtml.length);
                detailsPanel.html(detailsHtml);
                PosnicPro.kot.initModifyUpdateHandlers();
                kotList.forEach(kot => PosnicPro.kot.updateItemPricesOnLoad(kot._id, kot.updated_date));
                console.log('Right panel updated successfully');

                // Initialize tooltips
                PosnicPro.kot.initTooltips();
            }
            if (restoreFocus) {
                const retry = detailsPanel.find('[data-cancel-ticket-id]').toArray()
                    .find(el => el.dataset.cancelTicketId === String(returnTo.saleId));
                if (retry) retry.focus();
                else detailsPanel.attr('tabindex', '-1').trigger('focus');
            }
        }, quiet ? function () {} : undefined);
    },

    convertTo24Hour: function (dateString) {
        if (!dateString) return '';
        var dateObj = new Date(dateString);
        var hours = dateObj.getHours().toString().padStart(2, '0');
        var minutes = dateObj.getMinutes().toString().padStart(2, '0');
        return hours + ':' + minutes;
    },

    buildTableDetailsPanel: function (tableNumber, kotList, kotCount) {
        var statusBadge = kotCount > 0 ? 'badge-success' : 'badge-secondary';
        var statusText = kotCount > 0 ? kotCount + ' Active KOT' + (kotCount > 1 ? 's' : '') : 'No Active Orders';

        var headerHtml = `
            <div class="d-flex justify-content-between align-items-center mb-4" style="border-bottom: 2px solid #e9ecef; padding-bottom: 15px;">
                <div>
                    <h3 class="mb-1" style="font-weight: 700; font-size: 24px;">Table ${tableNumber}</h3>
                    <span class="badge ${statusBadge}">${statusText}</span>
                </div>
                <a href="#/kotorder/new/${tableNumber}/" class="btn btn-light page_url" title="Add KOT" data-t-title="lang_add_kot" style="border: 1px solid #dee2e6; text-decoration: none;">
                    <i class="feather icon-plus"></i>
                </a>
            </div>
        `;

        var kotItemsHtml = '';
        if (kotList.length > 0) {
            // Sort KOT list in ascending order (oldest first)
            kotList.sort(function (a, b) {
                var dateA = new Date(a.string_date);
                var dateB = new Date(b.string_date);
                return dateA - dateB;
            });

            kotList.forEach(function (kot, index) {
                // Extract date and time
                var dateStr = '';
                var timeStr = '';
                if (kot.string_date) {
                    var dateObj = new Date(kot.string_date);
                    var hours = dateObj.getHours().toString().padStart(2, '0');
                    var minutes = dateObj.getMinutes().toString().padStart(2, '0');
                    timeStr = hours + ':' + minutes;

                    var day = dateObj.getDate().toString().padStart(2, '0');
                    var month = (dateObj.getMonth() + 1).toString().padStart(2, '0');
                    var year = dateObj.getFullYear();
                    dateStr = day + '/' + month + '/' + year;
                }

                const format = PosnicPro.kot.tableFormat(kot);
                const total = kot.sales_total ?? 0;
                var hasDiscount = (typeof kot.extra_discount !== 'undefined' && kot.extra_discount !== null && parseFloat(kot.extra_discount) > 0);

                var discountHtml = '';
                if (hasDiscount) {
                    var discountType = (kot.extra_discount_type || 'amount').toString().toLowerCase();
                    if (discountType === 'percentage') discountType = 'percent';
                    if (discountType === 'fixed') discountType = 'amount';

                    var discountValue = parseFloat(kot.extra_discount);
                    var discountText = discountType === 'percent'
                        ? discountValue + '%'
                        : PosnicPro.escapeHtml(format.money(discountValue));
                    var discountDesc = PosnicPro.escapeHtml(kot.discount_description || '');
                    discountHtml = `
                        <div style="font-size: 13px; color: #ffc107; margin-top: 4px; display: flex; align-items: center; gap: 6px;">
                            <span>
                                <i class="feather icon-tag" style="font-size: 12px;"></i> 
                                <strong><lang class="lang_discount_4">Discount:</lang></strong> ${discountText}${discountDesc ? ' - ' + discountDesc : ''}
                            </span>
                            <i class="feather icon-edit" style="font-size: 14px; cursor: pointer; color: #6c757d;" 
                            onclick="PosnicPro.kot.showDiscount('${kot._id}')" 
                            title="Edit discount" data-t-title="lang_edit_discount_2"></i>

                            <i class="feather icon-trash" style="font-size: 14px; cursor: pointer; color: #dc3545;" 
                            onclick="PosnicPro.kot.clearDiscountFromIcon('${kot._id}')"
                            title="Clear discount" data-t-title="lang_clear_discount"></i>
                        </div>
                    `;
                }

                var pax = (typeof kot.person_count !== 'undefined' && kot.person_count !== null) ? kot.person_count : '-';

                // Build items list
                var itemsListHtml = '';
                if (kot.items && kot.items.length > 0) {
                    itemsListHtml = '<table style="width: 100%; font-size: 13px; margin-top: 10px;">';
                    kot.items.forEach(function (item, idx) {
                        var itemName = PosnicPro.itemName ? PosnicPro.itemName(item) : (item.item_name || '');
                        var itemQty = item.item_quantity || 0;
                        var itemDesc = item.item_description || '';

                        // Add description in brackets if exists
                        var displayName = PosnicPro.escapeHtml(itemName);
                        if (itemDesc && itemDesc.trim() !== '') {
                            displayName += ' <span style="color: #6c757d; font-style: italic;">(' + PosnicPro.escapeHtml(itemDesc) + ')</span>';
                        }

                        var itemId = item.item_id || '';
                        var itemPrice = item.item_price || 0;
                        itemsListHtml += `
                            <tr style="border-bottom: 1px solid #f0f0f0;">
                                <td style="padding: 6px 0; width: 30px;">${idx + 1}.</td>
                                <td style="padding: 6px 0;" data-dish-line="${PosnicPro.escapeHtml(item.line_id || '')}">${displayName}</td>
                                <td style="padding: 6px 0; text-align: right; width: 80px;">
                                    <span class="kot-item-price-display" data-sale-id="${kot._id}" data-item-id="${itemId}" style="font-weight: 600; color: var(--theme-text-primary, #183047);">${PosnicPro.escapeHtml(format.money(itemPrice))}</span>
                                </td>
                                <td style="padding: 6px 0; text-align: right; width: 140px;">
                                    <div class="kot-item-qty-display" data-sale-id="${kot._id}" data-item-id="${itemId}" style="display: inline-flex; align-items: center; justify-content: flex-end;">
                                        <span style="font-weight: 600; padding: 0 5px;">× ${format.quantity(itemQty)}</span>
                                    </div>
                                    <div class="kot-item-qty-controls" data-sale-id="${kot._id}" data-item-id="${itemId}" data-line-id="${PosnicPro.escapeHtml(item.line_id || '')}" data-item-price="${itemPrice}" style="display: none; align-items: center; justify-content: flex-end;">
                                        <div class="btn-group btn-group-sm" style="display: inline-flex; align-items: center; margin-right: 8px;">
                                            <button type="button" class="btn btn-light btn-sm qty-decrease" style="border: 1px solid #ced4da; padding: 2px 8px;" aria-label="Decrease quantity" data-t-aria-label="lang_decrease_quantity">
                                                <i class="feather icon-minus" style="font-size: 10px;"></i>
                                            </button>
                                            <input type="text" class="form-control form-control-sm qty-input" aria-label="${PosnicPro.escapeHtml(PosnicPro.i18n.t('lang_quantity','Quantity') + ' · ' + itemName)}" inputmode="decimal" value="${format.quantity(itemQty)}" min="1" style="width: 50px; text-align: center; padding: 2px 5px; height: 28px;">
                                            <button type="button" class="btn btn-light btn-sm qty-increase" style="border: 1px solid #ced4da; padding: 2px 8px;" aria-label="Increase quantity" data-t-aria-label="lang_increase_quantity">
                                                <i class="feather icon-plus" style="font-size: 10px;"></i>
                                            </button>
                                        </div>
                                        <button type="button" class="btn btn-outline-danger btn-sm" style="padding: 2px 6px; border-radius: 4px;" onclick="PosnicPro.kot.deleteItem('${kot._id}', '${itemId}', this)" title="Delete Item" data-t-title="lang_delete_item">
                                            <i class="feather icon-trash" style="font-size: 12px;"></i>
                                        </button>
                                    </div>
                                </td>
                            </tr>
                        `;
                    });
                    itemsListHtml += '</table>';
                }

                // Show Discount button only if no discount applied
                var discountButtonHtml = hasDiscount ? '' : `
                    <button type="button" class="btn btn-warning" onclick="PosnicPro.kot.showDiscount('${kot._id}')">
                        <i class="feather icon-tag"></i> Discount
                    </button>
                `;

                kotItemsHtml += `
                    <div class="kot-item" data-currency-code="${PosnicPro.escapeHtml(kot.currencyCode || kot.currency_code || '')}" data-currency-digits="${PosnicPro.escapeHtml(String(kot.currencyDigits ?? kot.currency_digits ?? ''))}" style="border-bottom: ${index < kotList.length - 1 ? '2px solid #dee2e6' : 'none'}; padding: 15px 0; margin-bottom: ${index < kotList.length - 1 ? '15px' : '0'};">
                        <div style="background: white; padding: 15px; border-radius: 6px;">
                            <div style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 10px;">
                                <div style="flex: 1;">
                                    <div style="display: flex; align-items: center; gap: 15px; margin-bottom: 8px;">
                                        <span style="font-size: 13px; color: #6c757d;">
                                            <i class="feather icon-calendar" style="font-size: 13px;"></i> ${dateStr} ${timeStr}
                                        </span>
                                        <span style="font-size: 13px; color: #6c757d;">
                                            <i class="feather icon-users" style="font-size: 13px;"></i> PAX: ${pax}
                                        </span>
                                    </div>
                                    <div class="kot-total-display" data-sale-id="${kot._id}" style="font-size: 18px; font-weight: 700; color: var(--theme-text-primary, #183047);">
                                        <span class="kot-total-label">${PosnicPro.escapeHtml(PosnicPro.i18n.t('lang_total','Total'))}</span>: <span class="kot-total-amount">${PosnicPro.escapeHtml(format.money(total))}</span>
                                    </div>
                                    ${hasDiscount ? '<div class="kot-saved-discount">' + discountHtml + '</div>' : ''}
                                </div>
                            </div>
                            
                            ${itemsListHtml}
                            
                            <!-- ✅ Add new item section - hidden by default, shown when Modify clicked -->
                            <div class="kot-add-item-section" data-sale-id="${kot._id}" style="display: none; margin-top: 15px; margin-bottom: 15px; padding-bottom: 15px; border-bottom: 2px solid #dee2e6;">
                                <h6 style="font-size: 14px; font-weight: 600; color: #495057; margin-bottom: 10px; display: flex; align-items: center; justify-content: space-between; gap: 10px;">
                                    <span><i class="feather icon-plus-circle" style="font-size: 14px;"></i> Add new item</span>
                                    <!--
                                        No keyboard needed, and no guessing.
                                        Menu opens the categories a waiter
                                        already has in their head; the box
                                        beside it takes a typed name or a
                                        scanner's barcode.
                                    -->
                                    <button type="button" class="btn btn-sm btn-outline-secondary kot-menu-toggle"
                                            data-sale-id="${kot._id}" title="Pick from the menu" data-t-title="lang_pick_from_the_menu"
                                            style="min-height: 38px; padding: 4px 12px; font-size: 13px; font-weight: 600; display: inline-flex; align-items: center; gap: 6px;">
                                        <i class="feather icon-grid" style="font-size: 15px;"></i> Menu
                                    </button>
                                </h6>
                                <div class="kot-search-product-wrapper" data-sale-id="${kot._id}" style="position: relative;">
                                    <input type="text" 
                                           class="form-control kot-product-search" 
                                           data-sale-id="${kot._id}"
                                           placeholder="Scan barcode or search item..." data-t-placeholder="lang_scan_barcode_or_search_item"
                                           autocomplete="off"
                                           style="border: 2px solid #dee2e6; border-radius: 6px; padding: 8px 12px; font-size: 14px;">
                                    <style>
                                      /* Tiles a finger can hit. 64px is the low end of what a
                                         thumb finds reliably; the name wraps rather than being
                                         cut, because half a dish name is a wrong dish. */
                                      .kot-menu-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 10px; padding: 4px 2px 12px; }
                                      .kot-menu-tile { min-height: 64px; padding: 10px 12px; border: 2px solid #dee2e6; border-radius: 10px; background: #fff; text-align: left; cursor: pointer; display: flex; flex-direction: column; justify-content: center; gap: 4px; }
                                      .kot-menu-tile:hover { border-color: #0d6efd; background: #f8f9ff; }
                                      .kot-menu-tile-name { font-size: 14px; font-weight: 600; color: #333; overflow-wrap: anywhere; }
                                      .kot-menu-tile-price { font-size: 12px; font-weight: 600; color: var(--theme-text-primary, #183047); }
                                    </style>
                                    <div class="kot-menu-pick" data-sale-id="${kot._id}" style="display: none;"></div>
                                    <div class="kot-search-results" data-sale-id="${kot._id}" style="display: none; position: absolute; z-index: 1000; background: white; border: 1px solid #dee2e6; border-radius: 6px; max-height: 200px; overflow-y: auto; width: 100%; margin-top: 2px; box-shadow: 0 2px 8px rgba(0,0,0,0.1);"></div>
                                </div>
                            </div>
                            
                            <div style="display: flex; justify-content: space-between; align-items: center; margin-top: 12px;">
                                <div class="btn-group btn-group-sm" role="group" style="gap: 8px; margin-right: 12px;">
                                    <button type="button" class="btn btn-outline-secondary kot-modify-btn" data-sale-id="${kot._id}">
                                        <i class="feather icon-edit" aria-hidden="true"></i> ${PosnicPro.escapeHtml(PosnicPro.i18n.t('lang_edit_kot','Edit KOT'))}
                                    </button>
                                    <button type="button" class="btn btn-success kot-update-btn" data-sale-id="${kot._id}" style="display: none;">
                                        <i class="feather icon-check" aria-hidden="true"></i> ${PosnicPro.escapeHtml(PosnicPro.i18n.t('lang_save_changes','Save changes'))}
                                    </button>
                                    <button type="button" class="btn btn-outline-secondary kot-discard-btn" style="display:none">${PosnicPro.escapeHtml(PosnicPro.i18n.t('lang_discard_edits','Discard edits'))}</button>
                                    <div class="kot-discard-review" style="display:none">
                                        ${PosnicPro.escapeHtml(PosnicPro.i18n.t('lang_discard_unsaved_changes','Discard unsaved changes?'))}
                                        <button type="button" class="btn btn-outline-primary" data-keep>${PosnicPro.escapeHtml(PosnicPro.i18n.t('lang_back','Back'))}</button>
                                        <button type="button" class="btn btn-outline-danger" data-discard>${PosnicPro.escapeHtml(PosnicPro.i18n.t('lang_discard_edits','Discard edits'))}</button>
                                    </div>
                                    <button type="button" class="btn btn-outline-danger" data-cancel-ticket-id="${kot._id}" onclick="PosnicPro.kot.cancelKOTFromList('${kot._id}', this)">
                                        <i class="feather icon-x"></i> Cancel
                                    </button>
                                </div>
                                <div class="btn-group btn-group-sm kot-order-actions" role="group" style="gap: 8px; flex-wrap: wrap; justify-content: flex-end;">
                                    ${discountButtonHtml}
                                    <!--
                                      THE BUTTON SAYS WHAT COMES OUT OF THE PRINTER.
                                      "Sale Print" told nobody what it did, and the same action is
                                      called Print Bill on the two list screens, so a shop learning
                                      the till met three names for one thing. This is the paper the
                                      waiter carries to the table before anybody pays. The paper
                                      itself is headed TAX INVOICE where GST runs and BILL where it
                                      does not; the button says Print Bill either way, because that
                                      is the word every floor already uses for it.
                                    -->
                                    <button type="button" class="btn btn-sm btn-outline-success kot-serve-all" data-sale-id="${kot._id}" onclick="PosnicPro.kot.serveAll('${kot._id}')"><i class="feather icon-check-circle" aria-hidden="true"></i> <lang class="lang_serve_all">Serve all</lang></button>
                                    <button type="button" class="btn btn-info" onclick="PosnicPro.kot.printKOTReceipt('${kot._id}')">
                                        <i class="feather icon-printer"></i> <lang class="lang_print_bill">Print Bill</lang>
                                    </button>
                                    <button type="button" class="btn kot-print-btn" style="background:#6f42c1; color:#fff;" onclick="PosnicPro.kot.printKOTSlip('${kot._id}')">
                                        <i class="feather icon-printer"></i> <lang class="lang_kot_print_button">Print KOT</lang>
                                    </button>
                                    <!--
                                      And this one takes the money. "Settle" and "Settlement" were
                                      both in use for it, neither of which says whether it prints,
                                      pays, or closes the table.
                                    -->
                                    <button type="button" class="btn btn-success" onclick="PosnicPro.kothistory.proceed('${kot._id}')">
                                        <i class="feather icon-credit-card"></i> <lang class="lang_settlement">Take Payment</lang>
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>
                `;
            });
        } else {
            kotItemsHtml = `
                <div class="text-center" style="padding: 40px 20px;">
                    <i class="feather icon-inbox" style="font-size: 48px; color: #dee2e6;"></i>
                    <p class="text-muted mt-3"><lang class="lang_no_active_orders_for_this_table">No active orders for this table</lang></p>
                </div>
            `;
        }

        return headerHtml + kotItemsHtml;
    },

    // A ticket keeps its own monetary precision. Operator language only
    // changes how numbers are written. Never infer a currency from language.
    tableFormat: function (ticket = {}) {
        const language = document.documentElement.lang || 'en';
        let locale;
        try { [locale] = Intl.getCanonicalLocales(language.replace(/_/g,'-')); }
        catch { locale = 'en'; }
        const currencyCode = ticket.currencyCode || ticket.currency_code || '';
        const currencyDigits = ticket.currencyDigits ?? ticket.currency_digits;
        const currencySymbol = ticket.currencySymbol || ticket.currency_symbol ||
            (currencyCode ? '' : PosnicPro.local?.get('currencySign') || '');
        const key = JSON.stringify([locale,currencyCode,currencyDigits,currencySymbol]);
        const kot = PosnicPro.kot;
        if (kot._tableFormat?.key === key) return kot._tableFormat;
        const policy = window.CaptainMoney?.policy({currencyCode,currencyDigits,currencySymbol});
        const digits = policy?.currencyDigits ?? 2;
        const amount = new Intl.NumberFormat(locale,{
            ...(policy?.currencyCode ? {style:'currency', currency:policy.currencyCode} : {}),
            minimumFractionDigits:digits,maximumFractionDigits:digits
        });
        const quantity = new Intl.NumberFormat(locale,{useGrouping:false,maximumFractionDigits:12});
        const decimal = quantity.formatToParts(1.5).find(part=>part.type==='decimal').value;
        const numerals = new Map();
        for (let n=0;n<=9;n++) {
            numerals.set(quantity.format(n),String(n));
            for (const zero of [0x660,0x6f0,0xff10]) numerals.set(String.fromCharCode(zero+n),String(n));
        }
        // Amounts and portions share local digits, but have different precision and limits.
        const decimalText = value => Array.from(String(value).trim(),ch=>numerals.get(ch) ?? ch).join('')
            .replace(decimal,'.').replace('٫','.');
        return kot._tableFormat = {
            key, digits, currency:policy?.currencyCode || currencySymbol,
            money: value => (policy?.currencyCode ? '' : currencySymbol) + amount.format(Number(value)),
            quantity: value => quantity.format(value),
            readDiscount(value, percent) {
                const text = decimalText(value);
                if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(text) ||
                    (text.split('.')[1] || '').length > (percent ? 2 : digits)) return NaN;
                const amount = Number(text);
                return amount <= (percent ? 100 : 100000000) ? amount : NaN;
            },
            readCharge(value) {
                // The charge service currently stores cent precision at most.
                const text = decimalText(value);
                if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(text) ||
                    (text.split('.')[1] || '').length > Math.min(digits,2)) return NaN;
                const amount = Number(text);
                return amount > 0 && Number.isSafeInteger(Math.round(amount * 100)) ? amount : NaN;
            },
            readQuickPrice(value) {
                const text = decimalText(value);
                if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(text) || (text.split('.')[1] || '').length > digits) return NaN;
                const price = Number(text);
                return price > 0 && price <= 1000000 ? price : NaN;
            },
            read(value,allowZero = false) {
                // No grouping in an editable quantity. Reject partial parses,
                // pasted formulas and multiple separators instead of guessing.
                const text = decimalText(value);
                if (!/^(?:\d+(?:\.\d{1,12})?|\.\d{1,12})$/.test(text)) return NaN;
                const number = Number(text);
                return (number>0 || (allowZero && number===0 && !/[1-9]/.test(text))) && number<=100000 ? number : NaN;
            }
        };
    },

    stepQuantity: function (input,delta) {
        const format = PosnicPro.kot.tableFormat();
        const next = format.read(input.val()) + delta;
        if (!(next>0 && next<=100000)) return false;
        input.val(format.quantity(next)).trigger('input');
        return true;
    },

    updateItemPricesOnLoad: function(saleId, listedAt) {
        const panel = $('#kot_table_details');
        const root = panel.find('.kot-modify-btn').filter(function () {
            return this.dataset.saleId === String(saleId);
        }).closest('.kot-item');
        if (!root.length || root.attr('aria-busy') === 'true') return;
        const current = () => root[0].isConnected && panel[0].contains(root[0]);
        const buttons = root.find('.kot-modify-btn,.kot-serve-all');
        const retry = root.find('[data-retry-dish-details]');
        const keyboard = retry.is(':focus');
        root.attr('aria-busy','true');
        buttons.prop('disabled',true);
        retry.attr('aria-disabled','true').text(PosnicPro.i18n.t('lang_refreshing','Refreshing…'));
        function failed() {
            if (!current()) return;
            root.removeAttr('aria-busy');
            if (retry.length) {
                retry.removeAttr('aria-disabled').text(PosnicPro.i18n.t('lang_retry','Retry'));
                return;
            }
            const status = $('<div role="alert" class="kot-details-error"></div>')
                .text(PosnicPro.i18n.t('lang_refresh_failed_try_again','Refresh failed. Try again.') + ' ');
            $('<button type="button" class="btn btn-outline-primary" data-retry-dish-details></button>')
                .text(PosnicPro.i18n.t('lang_retry','Retry'))
                .on('click', () => PosnicPro.kot.updateItemPricesOnLoad(saleId, listedAt)).appendTo(status);
            root.find('.kot-total-display').after(status);
        }
        PosnicPro.get('sales/' + saleId, function(response) {
            if (!current()) return;
            const order = response?.data;
            if (response?.type !== 'success' || String(order?._id || order?.id) !== String(saleId) ||
                !Array.isArray(order?.items)) return failed();
            if (listedAt && Date.parse(order.order_revision || order.updated_date) > Date.parse(listedAt)) {
                PosnicPro.kot.loadTableDetails(PosnicPro.kot.currentTableNumber, true);
                return failed();
            }
            // Never let two preparations of the same product overwrite each other.
            const keyed = new Map(), legacy = new Map();
            for (const item of order.items) {
                const index = item.line_id ? keyed : legacy;
                const key = String(item.line_id || item.item_id || '');
                index.set(key,index.has(key) ? null : item);
            }
            const format = PosnicPro.kot.tableFormat(root.data());
            root.find('.kot-item-qty-controls').each(function () {
                const item = this.dataset.lineId ? keyed.get(this.dataset.lineId) : legacy.get(this.dataset.itemId);
                if (!item || String(item.item_id || '') !== this.dataset.itemId) return;
                const price = PosnicPro.kot._priceOfOrderLine(item);
                if (!Number.isFinite(price)) return;
                this.dataset.itemPrice = String(price);
                $(this).closest('tr').find('.kot-item-price-display').text(format.money(price));
            });
            const restore = keyboard && retry.is(':focus');
            root.data('kotSeenAt', order.order_revision || order.updated_date || order.created_date || '');
            root.removeAttr('aria-busy').find('.kot-details-error').remove();
            buttons.prop('disabled',false);
            PosnicPro.kotWorkspace?.mount(order);
            if (restore) root.find('.kot-modify-btn').trigger('focus');
        }, failed);
    },

    initModifyUpdateHandlers: function() {
        // Handle Modify button click - toggle to edit mode
        $(document).off('click', '.kot-modify-btn').on('click', '.kot-modify-btn', function() {
            var saleId = $(this).data('sale-id');
            
            const root = $(this).closest('.kot-item');
            if (root.data('originalTable')) return;
            root.data('originalTable',root.find('table').first().clone());
            root.data('originalTotal',root.find('.kot-total-display').clone());
            root.find('[data-cancel-ticket-id],.kot-order-actions,.kot-workspace-tools,.kot-saved-discount,.kot-modify-btn,.kot-item-qty-display').hide();
            root.find('.kot-item-qty-controls').css('display','inline-flex');
            root.find('.kot-update-btn,.kot-discard-btn,.kot-add-item-section').show();
            root.find('.kot-product-search').trigger('focus');
            PosnicPro.kot.updateTotalDisplay(saleId);
        });

        $(document).off('click.kotDraft','.kot-discard-btn').on('click.kotDraft','.kot-discard-btn',function () {
            const root = $(this).closest('.kot-item');
            if (!root.data('originalTable') || root.data('savingQuantity')) return;
            root.find('.kot-discard-review').show().find('[data-keep]').trigger('focus');
            root.find('.kot-discard-btn,.kot-update-btn').hide();
        });
        $(document).off('click.kotDraft','.kot-discard-review button').on('click.kotDraft','.kot-discard-review button',function () {
            const root = $(this).closest('.kot-item');
            if (!root.data('originalTable') || root.data('savingQuantity')) return;
            root.find('.kot-discard-review').hide();
            if (this.hasAttribute('data-keep')) {
                root.find('.kot-discard-btn,.kot-update-btn').show();
                root.find('.kot-discard-btn').trigger('focus');
                return;
            }
            root.find('table').first().replaceWith(root.data('originalTable'));
            root.find('.kot-total-display').replaceWith(root.data('originalTotal'));
            root.removeData('originalTable originalTotal');
            root.find('.kot-product-search').val('').prop('disabled',false).removeAttr('aria-activedescendant').attr('aria-expanded','false');
            root.find('.kot-search-quantity').remove();
            root.find('.kot-add-item-section,.kot-search-results,.kot-menu-pick').hide();
            root.find('[data-cancel-ticket-id],.kot-order-actions,.kot-workspace-tools,.kot-saved-discount,.kot-modify-btn').show();
            root.find('.kot-modify-btn').trigger('focus');
        });

        // Handle Update button click - save changes
        $(document).off('click', '.kot-update-btn').on('click', '.kot-update-btn', function() {
            var saleId = $(this).data('sale-id');
            
            PosnicPro.kot.saveQuantityChanges(saleId);
        });

        $(document).off('input.kotPreview', '.kot-item-qty-controls .qty-input')
            .on('input.kotPreview', '.kot-item-qty-controls .qty-input', function () {
                PosnicPro.kot.updateTotalDisplay(this.closest('.kot-item-qty-controls').dataset.saleId);
            });

        $(document).off('click.kotStep','.kot-item-qty-controls .qty-increase,.kot-item-qty-controls .qty-decrease')
            .on('click.kotStep','.kot-item-qty-controls .qty-increase,.kot-item-qty-controls .qty-decrease',function () {
                PosnicPro.kot.stepQuantity($(this).siblings('.qty-input'),$(this).hasClass('qty-increase') ? 1 : -1);
            });
        $(document).off('keydown.kotStep','.kot-item-qty-controls .qty-input')
            .on('keydown.kotStep','.kot-item-qty-controls .qty-input',function (event) {
                if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
                if (!['ArrowUp','ArrowDown','+','-'].includes(event.key)) return;
                event.preventDefault();
                PosnicPro.kot.stepQuantity($(this),event.key==='ArrowUp' || event.key==='+' ? 1 : -1);
            });

        // Handle remove new item button
        $(document).off('click', '.kot-remove-new-item').on('click', '.kot-remove-new-item', function() {
            var saleId = $(this).closest('.kot-item-qty-controls').data('sale-id');
            var $table = $(this).closest('table');
            var rowCount = $table.find('tr').length;
            
            // Check if this is the last item
            if (rowCount <= 1) {
                PosnicPro.alert('error', PosnicPro.i18n.t('lang_you_cannot_remove_the_last_item_an_order_n', 'You cannot remove the last item. An order needs at least one product.'));
                return;
            }
            
            // Remove the row from table (no API call)
            $(this).closest('tr').remove();
            
            // Update total display
            PosnicPro.kot.updateTotalDisplay(saleId);
        });

        $('.kot-product-search').each(function () {
            var $input = $(this);
            PosnicPro.kot.bindProductSearch($input, function (data, quantity, done) {
                var priced = PosnicPro.kot._priceOf(data,PosnicPro.kot.tableFormat($input.closest('.kot-item').data()).digits);
                var added = PosnicPro.kot.addProductToEditMode($input.data('sale-id'), String(data.item_id || data.id || (data._id && data._id.$oid) || ''),
                    data.item_name || data.name || '', priced.priceDisplay, priced.basePrice, quantity);
                done(added !== false);
            });
        });

        /*
         * THE MENU, A CATEGORY, AND A TILE. Delegated for the same reason the
         * search is: this panel is redrawn every time a table is opened.
         */
        $(document).off('click', '.kot-menu-toggle').on('click', '.kot-menu-toggle', function () {
            PosnicPro.kot.menuPick($(this).data('sale-id'));
        });
        $(document).off('click', '.kot-menu-category').on('click', '.kot-menu-category', function () {
            var $b = $(this);
            PosnicPro.kot.menuCategory($b.data('sale-id'), $b.data('category-id'), $b.data('category-name'));
        });
        $(document).off('click', '.kot-menu-back').on('click', '.kot-menu-back', function () {
            PosnicPro.kot.menuPick($(this).data('sale-id'), true);
        });
        $(document).off('click', '.kot-menu-item').on('click', '.kot-menu-item', function () {
            var $b = $(this);
            PosnicPro.kot.addFromMenu($b.data('sale-id'), $b.data('item-id'));
        });

        // Handle clicking outside to close search results
        $(document).off('click.kotsearch').on('click.kotsearch', function(e) {
            if (!$(e.target).closest('.kot-search-product-wrapper').length) {
                $('.kot-search-results').hide();
            }
        });
    },


    /*
     * WHAT A LINE COSTS, for the two ways of adding one.
     *
     * This arithmetic lived inside the search's result loop, so the tap grid
     * below had no way to add a dish without guessing at it. Two prices for
     * one dish is the kind of difference nobody notices until a customer is
     * charged differently on two days.
     *
     * Lifted unchanged, including the order the four discount-and-tax cases
     * are tested in. NOTE: two further copies of the same sum are still in
     * this file, in the view and add-from-view paths. They are left alone
     * rather than refactored blind; folding them in is worth its own change.
     */
    /*
     * THE SUM ITSELF, in one place, over values somebody else resolved.
     *
     * There were THREE copies of this in this file and they had drifted, which
     * is the whole reason it is worth moving. The search read `selling_price`
     * and treated an untyped tax as INCLUSIVE; the two paths that re-read an
     * order read `selling_price || item_price` and treated it as EXCLUSIVE. On
     * an item carrying tax with no tax_type, those two return different money
     * for the same dish.
     *
     * So the arithmetic is shared and THE DIFFERENCES ARE KEPT, passed in by
     * each caller. Folding the defaults together would quietly reprice every
     * untyped item on one screen or the other, and that is a decision about
     * money for the owner to make on purpose - not a tidy-up to slip into a
     * refactor.
     */
    _priceFrom: function (sellingPrice, tax, taxType, discountAmount, discountPercentage) {
        var finalPrice = 0;
        var taxPrice = (sellingPrice * tax) / (100 + tax);
        var inclusive_price = sellingPrice - taxPrice;
        var discountValue = 0;
        var taxValue = 0;

        if (discountAmount > 0 && tax > 0) {
            discountValue = (taxType === 'exclusive') ? sellingPrice - discountAmount : inclusive_price - discountAmount;
            finalPrice = discountValue + (tax / 100) * discountValue;
        } else if (discountPercentage > 0 && tax > 0) {
            if (taxType === 'exclusive') {
                discountValue = (sellingPrice * (discountPercentage / 100));
                taxValue = sellingPrice - discountValue;
            } else {
                discountValue = (inclusive_price * (discountPercentage / 100));
                taxValue = inclusive_price - discountValue;
            }
            finalPrice = taxValue + (tax / 100) * taxValue;
        } else if (discountAmount > 0) {
            finalPrice = sellingPrice - discountAmount;
        } else if (discountPercentage > 0) {
            finalPrice = sellingPrice - (sellingPrice * (discountPercentage / 100));
        } else if (tax > 0) {
            if (taxType === 'exclusive') {
                finalPrice = sellingPrice + (sellingPrice * tax / 100);
            } else {
                finalPrice = inclusive_price + (inclusive_price / 100) * tax;
            }
        } else {
            finalPrice = sellingPrice;
        }
        return finalPrice;
    },

    /*
     * What a CATALOGUE row costs - the search results and the Browse grid.
     * Reads `selling_price`, and an untyped tax is inclusive, which is what
     * this path has always done.
     */
    _priceOf: function (data, digits = 2) {
        var sellingPrice = parseFloat(data.selling_price || 0);
        var finalPrice = PosnicPro.kot._priceFrom(
            sellingPrice,
            parseFloat(data.tax || 0),
            data.tax_type || 'inclusive',
            parseFloat(data.discount_amount || 0),
            parseFloat(data.discount_percentage || 0)
        );
        return { priceDisplay: finalPrice.toFixed(digits), basePrice: sellingPrice.toFixed(digits) };
    },

    /*
     * What an ORDER LINE costs - the two paths that re-read an order already
     * sitting on a table. They fall back to `item_price` for a line saved
     * before a catalogue price existed, and an untyped tax is exclusive.
     */
    _priceOfOrderLine: function (item) {
        return PosnicPro.kot._priceFrom(
            parseFloat(item.selling_price || item.item_price || 0),
            parseFloat(item.tax || 0),
            item.tax_type || 'exclusive',
            parseFloat(item.discount_amount || 0),
            parseFloat(item.discount_percentage || 0)
        );
    },


    /** Text into markup, because a dish name is somebody's typing. */
    _escape: function (text) {
        return String(text == null ? '' : text).replace(/[&<>"']/g, function (c) {
            return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
        });
    },

    /*
     * ADDING A DISH WORKS LIKE THE SALE SCREEN.
     *
     * What was here was a 13px dropdown you had to type two letters into, and
     * a "Browse" button that showed the branch's most-ordered dishes. Owner:
     * "browse not good. VERY BAD. implement something good for add item. how
     * normal flow selecting item and search or barcode read."
     *
     * Fair. A waiter at a table has the menu in their head rather than a search
     * term, and a counter has a scanner. The sale screen has worked this way
     * for years - categories, then dishes, as tiles you tap - so this is that,
     * in the panel where a table is amended.
     *
     * Three ways in, so nobody is forced through the one that does not suit:
     *
     *   Menu      categories, then that category's dishes, as tiles
     *   typing    two letters search name, SKU and barcode
     *   a scan    the gun types and presses Enter; the dish is added at once
     *
     * All three land through addProductToEditMode, priced by _priceOf, so a
     * dish costs the same however it was chosen.
     */
    menuPick: function (saleId, keepOpen) {
        var $wrap = $('.kot-menu-pick[data-sale-id="' + saleId + '"]');
        if (!$wrap.length) return;
        if ($wrap.is(':visible') && !keepOpen) { $wrap.slideUp(120); return; }

        $wrap.html(PosnicPro.kot._menuNote('Loading the menu...')).slideDown(120);
        PosnicPro.get('categories/getCategoriesWithValidItems', function (response) {
            var rows = (response && response.data) || [];
            if (!rows.length) {
                $wrap.html(PosnicPro.kot._menuNote('No categories yet - use the box above.'));
                return;
            }
            var html = '<div style="font-size:12px;color:#6c757d;margin:10px 2px 6px;"><lang class="lang_pick_a_category">Pick a category</lang></div>'
                + '<div class="kot-menu-grid">';
            rows.forEach(function (c) {
                var id = String(c._id || c.id || c.category_id || '');
                var name = String(c.category_name || c.name || '');
                if (!id || !name) return;
                html += '<button type="button" class="kot-menu-category kot-menu-tile"'
                    + ' data-sale-id="' + saleId + '" data-category-id="' + PosnicPro.kot._escape(id) + '"'
                    + ' data-category-name="' + PosnicPro.kot._escape(name) + '">'
                    + '<span class="kot-menu-tile-name">' + PosnicPro.kot._escape(name) + '</span>'
                    + '</button>';
            });
            $wrap.html(html + '</div>');
        }, function () {
            $wrap.html(PosnicPro.kot._menuNote('Could not read the menu. The box above still works.'));
        });
    },

    /** One category's dishes, as tiles. */
    menuCategory: function (saleId, categoryId, categoryName) {
        var $wrap = $('.kot-menu-pick[data-sale-id="' + saleId + '"]');
        if (!$wrap.length) return;
        $wrap.html(PosnicPro.kot._menuNote('Loading ' + categoryName + '...'));

        PosnicPro.get('items/category/' + encodeURIComponent(categoryId), function (response) {
            var rows = (response && response.data) || [];
            var head = '<div style="display:flex;align-items:center;gap:8px;margin:10px 2px 6px;">'
                + '<button type="button" class="kot-menu-back btn btn-sm btn-outline-secondary"'
                + ' data-sale-id="' + saleId + '" style="min-height:34px;padding:2px 10px;font-size:12px;">'
                + '&larr; Categories</button>'
                + '<span style="font-size:12px;color:#6c757d;">' + PosnicPro.kot._escape(categoryName) + '</span>'
                + '</div>';
            if (!rows.length) {
                $wrap.html(head + PosnicPro.kot._menuNote('Nothing in this category.'));
                return;
            }
            /* Held for the tap: the tile carries an id, and the dish is priced
               from the row already read rather than fetched a second time. */
            PosnicPro.kot._menuItems = PosnicPro.kot._menuItems || {};
            var html = head + '<div class="kot-menu-grid">';
            rows.forEach(function (it) {
                var id = String(it._id || it.item_id || it.id || '');
                var name = String(it.item_name || it.name || '');
                if (!id || !name) return;
                PosnicPro.kot._menuItems[id] = it;
                const format = PosnicPro.kot.tableFormat($wrap.closest('.kot-item').data());
                var priced = PosnicPro.kot._priceOf(it,format.digits);
                html += '<button type="button" class="kot-menu-item kot-menu-tile"'
                    + ' data-sale-id="' + saleId + '" data-item-id="' + PosnicPro.kot._escape(id) + '">'
                    + '<span class="kot-menu-tile-name">' + PosnicPro.kot._escape(name) + '</span>'
                    + '<span class="kot-menu-tile-price">' + PosnicPro.escapeHtml(format.money(priced.priceDisplay)) + '</span>'
                    + '</button>';
            });
            $wrap.html(html + '</div>');
        }, function () {
            $wrap.html(PosnicPro.kot._menuNote('Could not read that category.'));
        });
    },

    /** A tapped tile, priced from the row its grid was built from. */
    addFromMenu: function (saleId, itemId) {
        var it = (PosnicPro.kot._menuItems || {})[String(itemId)];
        if (!it) {
            PosnicPro.alert('error', PosnicPro.i18n.t(
                'lang_that_dish_is_no_longer_on_the_menu',
                'That dish is no longer on the menu. Search for it to check.'));
            return;
        }
        const ticket = $('.kot-menu-pick').filter(function () { return this.dataset.saleId === String(saleId); }).closest('.kot-item');
        var priced = PosnicPro.kot._priceOf(it,PosnicPro.kot.tableFormat(ticket.data()).digits);
        PosnicPro.kot.addProductToEditMode(
            saleId, String(it._id || it.item_id || itemId),
            String(it.item_name || it.name || ''), priced.priceDisplay, priced.basePrice
        );
    },

    /** A line of explanation inside the picker. */
    _menuNote: function (text) {
        return '<div style="padding:14px;color:#6c757d;font-size:14px;">'
            + PosnicPro.kot._escape(text) + '</div>';
    },


    addProductToEditMode: function(saleId, itemId, itemName, itemPrice, basePrice, quantity) {
        quantity = quantity == null ? 1 : Number(quantity);
        if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 100000) return false;
        // Find the items table for this KOT
        var $kotItem = $('.kot-modify-btn[data-sale-id="' + saleId + '"]').closest('.kot-item');
        var $itemsTable = $kotItem.find('table');
        
        if ($itemsTable.length === 0) {
            PosnicPro.alert('error', PosnicPro.i18n.t('lang_could_not_find_items_table', 'Could not find items table'));
            return false;
        }

        // Check if item already exists in the table
        var itemExists = false;
        $itemsTable.find('tr').each(function() {
            var $qtyControls = $(this).find('.kot-item-qty-controls[data-item-id="' + itemId + '"]');
            if ($qtyControls.length > 0) {
                // Item exists, increment quantity
                var $input = $qtyControls.find('.qty-input');
                if (!PosnicPro.kot.stepQuantity($input,quantity)) {
                    $input.trigger('focus');
                    itemExists = null;
                    return false;
                }
                itemExists = true;
                return false; // break loop
            }
        });

        if (itemExists === null) return false;
        if (!itemExists) {
            const format = PosnicPro.kot.tableFormat($kotItem.data());
            // Add new row to table
            var rowIndex = $itemsTable.find('tr').length + 1;
            var newRow = `
                <tr style="border-bottom: 1px solid #f0f0f0;">
                    <td style="padding: 6px 0; width: 30px;">${rowIndex}.</td>
                    <td style="padding: 6px 0;">${PosnicPro.kot._escape(itemName)}</td>
                    <td style="padding: 6px 0; text-align: right; width: 80px;">
                        <span class="kot-item-price-display" data-sale-id="${saleId}" data-item-id="${itemId}" style="font-weight: 600; color: var(--theme-text-primary, #183047);">${PosnicPro.escapeHtml(format.money(itemPrice))}</span>
                    </td>
                    <td style="padding: 6px 0; text-align: right; width: 140px;">
                        <div class="kot-item-qty-display" data-sale-id="${saleId}" data-item-id="${itemId}" style="display: none; align-items: center; justify-content: flex-end;">
                            <span style="font-weight: 600; padding: 0 5px;">${format.quantity(quantity)}</span>
                        </div>
                        <div class="kot-item-qty-controls" data-sale-id="${saleId}" data-item-id="${itemId}" data-item-price="${itemPrice}" data-base-price="${basePrice == null ? itemPrice : basePrice}" style="display: inline-flex; align-items: center; justify-content: flex-end;">
                            <div class="btn-group btn-group-sm" style="display: inline-flex; align-items: center; margin-right: 8px;">
                                <button type="button" class="btn btn-light btn-sm qty-decrease" style="border: 1px solid #ced4da; padding: 2px 8px;" aria-label="Decrease quantity" data-t-aria-label="lang_decrease_quantity">
                                    <i class="feather icon-minus" style="font-size: 10px;"></i>
                                </button>
                                <input type="text" class="form-control form-control-sm qty-input" aria-label="${PosnicPro.escapeHtml(PosnicPro.i18n.t('lang_quantity','Quantity') + ' · ' + itemName)}" inputmode="decimal" value="${format.quantity(quantity)}" min="1" style="width: 50px; text-align: center; padding: 2px 5px; height: 28px;">
                                <button type="button" class="btn btn-light btn-sm qty-increase" style="border: 1px solid #ced4da; padding: 2px 8px;" aria-label="Increase quantity" data-t-aria-label="lang_increase_quantity">
                                    <i class="feather icon-plus" style="font-size: 10px;"></i>
                                </button>
                            </div>
                            <button type="button" class="btn btn-outline-danger btn-sm kot-remove-new-item" style="padding: 2px 6px; border-radius: 4px;" title="Remove Item" data-t-title="lang_remove_item">
                                <i class="feather icon-trash" style="font-size: 12px;"></i>
                            </button>
                        </div>
                    </td>
                </tr>
            `;
            $itemsTable.append(newRow);
            
            // Re-initialize event handlers for new elements
            PosnicPro.kot.initModifyUpdateHandlers();
        }

        // Update total display (optional - can calculate on Update)
        PosnicPro.kot.updateTotalDisplay(saleId);
        return true;
    },

    updateTotalDisplay: function(saleId) {
        // Preview only. Saving still reconciles the full order on the server.
        const total = $('.kot-total-display').filter(function () { return this.dataset.saleId === String(saleId); });
        const root = total.closest('.kot-item');
        const format = PosnicPro.kot.tableFormat(root.data());
        const changed = root.data('previewFormat') !== format.key;
        root.data('previewFormat',format.key);
        let amount = 0;
        root.find('.kot-item-qty-controls').each(function () {
            if (changed) $(this).closest('tr').find('.kot-item-price-display').text(format.money(this.dataset.itemPrice));
            const qty = format.read($(this).find('.qty-input').val());
            const valid = Number.isFinite(qty) && qty > 0 && qty <= 100000;
            $(this).find('.qty-input').attr('aria-invalid',String(!valid));
            amount += valid ? qty * Number(this.dataset.itemPrice) : NaN;
        });
        total.find('.kot-total-label').text(PosnicPro.i18n.t('lang_subtotal','Subtotal'));
        total.find('.kot-total-amount').text(Number.isFinite(amount) ? format.money(amount) : '—');
    },

    addProductToKOT: function(saleId, itemId) {
        if (!saleId || !itemId) return;

        var loader = $(".loader-table-kot-detail");
        if (loader.length === 0) loader = $("body");
        
        var spinner = $("<div class='loadingSpinner' style='position:absolute; top:50%; left:50%; transform:translate(-50%, -50%); z-index:9999;'></div>");
        if (loader.css('position') === 'static') loader.css('position', 'relative');
        loader.append(spinner);

        // Get current order details
        PosnicPro.get('sales/' + saleId, function(response) {
            if (response.type !== 'success') {
                spinner.remove();
                PosnicPro.alert('error', response.message || 'Failed to load order');
                return;
            }

            var data = response.data || {};
            var items = [];
            var newTotal = 0;
            var itemFound = false;

            // Prepare existing items
            if (data.items && data.items.length) {
                for (var i = 0; i < data.items.length; i++) {
                    var item = data.items[i];
                    var currentQty = parseFloat(item.item_quantity || 0);
                    var price = parseFloat(item.item_price || 0);
                    var id = item.item_id || '';

                    // Check if item already exists, if so increment quantity
                    if (!itemFound && id.toString() === itemId.toString()) {
                        currentQty += 1;
                        itemFound = true;
                    }

                    items.push(PosnicPro.kot.editLine(item, currentQty));

                    newTotal += (currentQty * price);
                }
            }

            // If item not found, fetch item details and add it
            if (!itemFound) {
                var params = {
                    url: 'items/getOnlineItemsAjaxList',
                    data: 'query=' + itemId
                };
                
                PosnicPro.get(params, function(itemResponse) {
                    var newItemData = null;
                    if (itemResponse && itemResponse.suggestions && itemResponse.suggestions.length > 0) {
                        newItemData = itemResponse.suggestions.find(function(s) { 
                            var d = s.data || s;
                            var sid = d.item_id || d.id || (d._id && (d._id.$oid || d._id)) || '';
                            return sid.toString() === itemId.toString();
                        });
                        
                    }
                    
                    if (newItemData) {
                        var d = newItemData.data || newItemData;
                        var price = parseFloat(d.selling_price || 0);
                        
                        items.push({
                            product_id: itemId,
                            quantity: 1,
                            price: price
                        });
                        
                        newTotal += price;
                        
                        PosnicPro.kot.finalizeAddProduct(saleId, data, items, newTotal, spinner);
                    } else {
                        spinner.remove();
                        PosnicPro.alert('error', PosnicPro.i18n.t('lang_item_details_not_found', 'Item details not found'));
                    }
                });
            } else {
                PosnicPro.kot.finalizeAddProduct(saleId, data, items, newTotal, spinner);
            }
        }, function(xhr) {
            spinner.remove();
            PosnicPro.alert('error', PosnicPro.i18n.t('lang_failed_to_load_order_details', 'Failed to load order details'));
        });
    },

    finalizeAddProduct: function(saleId, data, items, newTotal, spinner) {
        // Apply existing discount if any
        var discountType = data.extra_discount_type || 'amount';
        var discountValue = parseFloat(data.extra_discount || 0);
        
        if (discountValue > 0) {
            if (discountType === 'percentage' || discountType === 'percent') {
                var discAmount = (newTotal * discountValue) / 100;
                newTotal -= discAmount;
            } else {
                newTotal -= discountValue;
            }
        }
        
        if (newTotal < 0) newTotal = 0;

        var params = {
            url: 'sales/updateOrder',
            data: JSON.stringify({
                order_id: data._id || data.id || saleId,
                items: items,
                total_amount: newTotal,
                status: data.sale_status || 'pending',
                extra_discount_type: discountType,
                extra_discount: discountValue,
                discount_description: data.discount_description || '',
                table_number: data.table_number || '',
                dine_type: data.dine_type || ''
            })
        };

        PosnicPro.put(params, function(res) {
            spinner.remove();
            if (res.type === 'success') {
                if (PosnicPro.kotPrint) PosnicPro.kotPrint.afterSave(saleId);
                // Refresh KOT details
                if (PosnicPro.kot.currentTableNumber) {
                    PosnicPro.kot.loadTableDetails(PosnicPro.kot.currentTableNumber);
                }
                // Refresh tables list
                if (typeof PosnicPro.kot.refreshTables === 'function') {
                    PosnicPro.kot.refreshTables();
                }
                PosnicPro.alert('success', PosnicPro.i18n.t('lang_item_added', 'Item added'));
            } else {
                PosnicPro.alert(res.type, res.message);
            }
        }, function(xhr) {
            spinner.remove();
            var err = JSON.parse(xhr.responseText || '{}');
            PosnicPro.alert('error', err.message || 'Could not add the item. Please try again.');
        });
    },

    saveQuantityChanges: function(saleId) {
        const root = $('.kot-update-btn').filter(function () { return this.dataset.saleId === String(saleId); }).closest('.kot-item');
        if (!root.length || root.data('savingQuantity')) return;
        const seenAt = root.data('kotSeenAt');
        PosnicPro.kot.updateTotalDisplay(saleId);
        const invalid = root.find('.qty-input[aria-invalid=true]').first();
        if (invalid.length) {
            invalid.trigger('focus');
            PosnicPro.alert('error', PosnicPro.i18n.t('lang_enter_a_valid_quantity','Enter a valid quantity.'));
            return;
        }
        var loader = $(".loader-table-kot-detail");
        if (loader.length === 0) loader = $("body");
        
        var spinner = $("<div class='loadingSpinner' style='position:absolute; top:50%; left:50%; transform:translate(-50%, -50%); z-index:9999;'></div>");
        if (loader.css('position') === 'static') loader.css('position', 'relative');
        loader.append(spinner);
        root.data('savingQuantity',true);
        root.find('.kot-update-btn,.kot-discard-btn').prop('disabled',true);
        function finish() {
            spinner.remove();
            root.removeData('savingQuantity').find('.kot-update-btn,.kot-discard-btn').prop('disabled',false);
        }

        // Get current order details
        PosnicPro.get('sales/' + saleId, function(response) {
            if (response.type !== 'success') {
                finish();
                PosnicPro.alert('error', response.message || 'Failed to load order');
                return;
            }

            var data = response.data || {};
            var items = [];
            var newTotal = 0;

            if (!root[0].isConnected || (seenAt && Date.parse(data.order_revision || data.updated_date || data.created_date) > Date.parse(seenAt))) {
                finish();
                if (root[0].isConnected) PosnicPro.alert('error', PosnicPro.i18n.t('lang_items_changed','Items changed') + ' · ' + PosnicPro.i18n.t('lang_refresh_orders','Refresh orders'));
                return;
            }
            PosnicPro.kot.updateTotalDisplay(saleId);
            const changed = root.find('.qty-input[aria-invalid=true]').first();
            if (changed.length) { finish(); changed.trigger('focus'); return; }
            root.find('.kot-item-qty-controls').each(function() {
                var itemId = $(this).data('item-id');
                var newQty = PosnicPro.kot.tableFormat().read($(this).find('.qty-input').val());
                var savedLineId = $(this).attr('data-line-id');
                var savedLine = null;
                
                // Try to get the original base price from order data first
                var price = 0;
                var itemFound = false;
                if (data.items && data.items.length) {
                    for (var i = 0; i < data.items.length; i++) {
                        var item = data.items[i];
                        if (savedLineId ? item.line_id === savedLineId : (!item.line_id && (item.item_id || '').toString() === itemId.toString())) {
                            savedLine = item;
                            price = parseFloat(item.item_price || 0);
                            console.log('Existing item - Base Price:', price, '- Qty:', newQty);
                            itemFound = true;
                            break;
                        }
                    }
                }
                
                // If not found in order data, this is a newly added item - get base price from data attribute
                if (!itemFound) {
                    price = parseFloat($(this).data('base-price')) || 0;
                    console.log('New item - Using base price:', price, '- Qty:', newQty);
                }
                
                items.push(savedLine ? PosnicPro.kot.editLine(savedLine, newQty) : { product_id: itemId, quantity: newQty, price: price });
                newTotal += (newQty * price);
            });

            // Apply existing discount if any
            var discountType = data.extra_discount_type || 'amount';
            var discountValue = parseFloat(data.extra_discount || 0);
            
            if (discountValue > 0) {
                if (discountType === 'percentage' || discountType === 'percent') {
                    var discAmount = (newTotal * discountValue) / 100;
                    newTotal -= discAmount;
                } else {
                    newTotal -= discountValue;
                }
            }
            
            if (newTotal < 0) newTotal = 0;

            var params = {
                url: 'sales/updateOrder',
                data: JSON.stringify({
                    order_id: data._id || data.id || saleId,
                    seen_at: seenAt || data.order_revision || data.updated_date || data.created_date,
                    items: items,
                    total_amount: newTotal,
                    status: data.sale_status || 'pending',
                    extra_discount_type: discountType,
                    extra_discount: discountValue,
                    discount_description: data.discount_description || '',
                    table_number: data.table_number || '',
                    dine_type: data.dine_type || ''
                })
            };

            PosnicPro.put(params, function(res) {
                finish();
                if (res.type === 'success') {
                    if (PosnicPro.kotPrint) PosnicPro.kotPrint.afterSave(saleId);
                    // Refresh KOT details
                    if (PosnicPro.kot.currentTableNumber) {
                        PosnicPro.kot.loadTableDetails(PosnicPro.kot.currentTableNumber);
                    }
                    // Refresh tables list
                    if (typeof PosnicPro.kot.refreshTables === 'function') {
                        PosnicPro.kot.refreshTables();
                    }
                    PosnicPro.alert('success', PosnicPro.i18n.t('lang_quantities_updated', 'Quantities updated'));
                } else {
                    PosnicPro.alert(res.type, res.message);
                }
            }, function(xhr) {
                finish();
                var err = xhr?.responseJSON || {};
                PosnicPro.alert('error', err.message || 'Could not update quantities. Please try again.');
            });
        }, function(xhr) {
            finish();
            PosnicPro.alert('error', PosnicPro.i18n.t('lang_failed_to_load_order_details', 'Failed to load order details'));
        });
    },

    addCustomTableKOT: function () {
        var customTableNumber = $('#custom_table_number_input').val().trim();
        if (!customTableNumber) {
            PosnicPro.alert('error', PosnicPro.i18n.t('lang_enter_a_table_or_room_number', 'Enter a table or room number.'));
            return;
        }

        // Prevent using TA as it's reserved for takeaway
        if (customTableNumber.toUpperCase() === 'TA') {
            PosnicPro.alert('error', PosnicPro.i18n.t('lang_ta_is_reserved_for_takeaway_orders_use_a_d', 'TA is reserved for takeaway orders. Use a different table number.'));
            return;
        }

        // Add to localStorage
        PosnicPro.kot.addCustomTable(customTableNumber);

        PosnicPro.kotorder = PosnicPro.kotorder || {};
        PosnicPro.kotorder.preSelectedTable = customTableNumber;

        if (typeof hasher !== 'undefined') {
            hasher.setHash('kotorder/new');
        } else {
            window.location.hash = '#/kotorder/new';
        }
    },

    addTakeawayBox: function () {
        var takeawayHtml = `
            <div onclick="PosnicPro.kot.addTakeawayKOT()" 
                 style="grid-column: span 2; border: 2px solid #ffc107; border-radius: 8px; padding: 10px; 
                        background: #fff3cd; cursor: pointer; transition: all 0.3s; display: flex; 
                        align-items: center; justify-content: center;">
                <i class="feather icon-shopping-bag" style="font-size: 20px; color: #856404; margin-right: 8px;"></i>
                <span style="font-weight: 600; color: #856404; font-size: 14px;"><lang class="lang_takeaway">Takeaway</lang></span>
                <i class="feather icon-plus" style="font-size: 16px; color: #856404; margin-left: 8px;"></i>
            </div>
        `;
        $('#kot_tables_grid').append(takeawayHtml);
    },

    addTakeawayKOT: function () {
        // Set up sales with TA table, Take away type, and 0 PAX
        PosnicPro.sales = PosnicPro.sales || {};
        PosnicPro.sales.saleProcess = 'KOT';
        PosnicPro.sales.selectedTable = { id: 'TA', tableNumber: 'TA' };

        // Set KOT-specific values
        PosnicPro.kotorder = PosnicPro.kotorder || {};
        PosnicPro.kotorder.kotTableNumber = 'TA';
        PosnicPro.kotorder.kotOrderType = 'Take away';
        PosnicPro.kotorder.kotPersonCount = 0;
        PosnicPro.kotorder.selectedPerson = 0;

        // Set dine type in sale form
        $('#sale_dine_type').val('Take away');

        // Go directly to sales/new page
        if (typeof hasher !== 'undefined') {
            hasher.setHash('sales/new');
        } else {
            window.location.hash = '#/sales/new';
        }
    },

    loadTableKOTs: function (table, callback) {
        var filters = {
            sale_process: 'KOT',
            payment_status: 'Unpaid'
        };
        
        if (table.tableorder_value === 'TA') {
            filters.dine_type = 'Take away';
        } else {
            filters.table_number = table.tableorder_value;
        }
        
        var params = {
            url: 'sales',
            data: {
                page: 1,
                limit: 100,
                filters: JSON.stringify(filters)
            }
        };

        PosnicPro.get(params, function (response) {
            var kotList = [];
            var kotCount = 0;

            if (response.type === 'success' && response.data && response.data.list && response.data.list.length > 0) {
                kotList = response.data.list;
                kotCount = response.data.total;
            }

            // Check if this is a custom table or TA table
            var isCustomTable = table.tableorder_id && table.tableorder_id.toString().startsWith('custom_');
            var isTATable = table.tableorder_value === 'TA';

            // Only show custom tables if they have active KOTs
            if (isCustomTable && kotCount === 0) {
                // Remove from localStorage if no KOTs
                PosnicPro.kot.removeCustomTable(table.tableorder_value);
                // Don't render the card
                if (callback && typeof callback === 'function') {
                    callback();
                }
                return;
            }

            // Build appropriate card based on table type
            var tableCard;
            if (isTATable) {
                tableCard = PosnicPro.kot.buildTakeawayCard(kotList, kotCount);
            } else {
                tableCard = PosnicPro.kot.buildTableCard(table, kotList, kotCount);
            }

            $('#kot_tables_grid').append(tableCard);

            // Initialize tooltips after adding cards
            PosnicPro.kot.initTooltips();

            if (callback && typeof callback === 'function') {
                callback();
            }
        });
    },

    showTableKOTs: function (tableNumber, tableId) {
        PosnicPro.kot.currentTableNumber = tableNumber;
        PosnicPro.kot.currentTableId = tableId;

        var loader = $(".loader-table-kot-detail");
        $("<div class='loadingSpinner'></div>").appendTo(loader);

        $('#table_kot_number').text(tableNumber);
        $('#table_kot_modal').modal('show');

        var filters = {
            sale_process: 'KOT',
            payment_status: 'Unpaid'
        };
        
        if (tableNumber === 'TA') {
            filters.dine_type = 'Take away';
        } else {
            filters.table_number = tableNumber;
        }

        var params = {
            url: 'sales',
            data: {
                page: 1,
                limit: 100,
                filters: JSON.stringify(filters)
            }
        };

        PosnicPro.get(params, function (response) {
            loader.find(".loadingSpinner:first").remove();

            $('#table_kot_tbody').empty();

            if (response.type === 'success' && response.data && response.data.list && response.data.list.length > 0) {
                $('#table_kot_empty').hide();
                $('#table_kot_list').show();

                response.data.list.forEach(function (kot, index) {
                    var updateDate = PosnicPro.convertDate(kot.string_date);
                    var dineType = kot.dine_type || 'Dine-in';
                    var pax = (typeof kot.person_count !== 'undefined' && kot.person_count !== null) ? kot.person_count : '-';
                    var status = kot.sale_status || 'Pending';

                    var statusBadge = 'badge-warning';
                    if (status === 'Completed') statusBadge = 'badge-success';
                    if (status === 'Cancelled') statusBadge = 'badge-danger';

                    var actions = `
                        <a href="javascript:void(0);" class="btn btn-sm btn-primary-rgba mr-1" data-toggle="tooltip" title="View" data-t-title="lang_view" onclick="PosnicPro.kothistory.view('${kot._id}')">
                            <i class="feather icon-eye"></i>
                        </a>
                        <a href="javascript:void(0);" class="btn btn-sm btn-info-rgba mr-1" data-toggle="tooltip" title="Edit KOT" data-t-title="lang_edit_kot" onclick="PosnicPro.kothistory.edit('${kot._id}')">
                            <i class="feather icon-edit-1"></i>
                        </a>
                        <a href="javascript:void(0);" class="btn btn-sm btn-warning-rgba mr-1" data-toggle="tooltip" title="Discount" data-t-title="lang_discount_title" onclick="PosnicPro.kot.showDiscount('${kot._id}')">
                            <i class="feather icon-percent"></i>
                        </a>
                        <a href="javascript:void(0);" class="btn btn-sm btn-success-rgba mr-1" data-toggle="tooltip" title="Take Payment" data-t-title="lang_settlement" onclick="PosnicPro.kothistory.proceed('${kot._id}')">
                            <i class="feather icon-arrow-right-circle"></i>
                        </a>
                        <a href="javascript:void(0);" class="btn btn-sm btn-secondary-rgba mr-1" data-toggle="tooltip" title="Print Bill" data-t-title="lang_print_bill" onclick="PosnicPro.kothistory.print('${kot._id}')">
                            <i class="feather icon-printer"></i>
                        </a>
                        <a href="javascript:void(0);" class="btn btn-sm btn-danger-rgba" data-toggle="tooltip" title="Cancel" data-t-title="lang_cancel_title" data-cancel-ticket-id="${kot._id}" onclick="PosnicPro.kot.cancelKOTFromList('${kot._id}', this)">
                            <i class="feather icon-x-circle"></i>
                        </a>
                    `;

                    var row = `
                        <tr>
                            <td>${index + 1}</td>
                            <td>${kot.sales_id}</td>
                            <td>${updateDate}</td>
                            <td>${dineType}</td>
                            <td class="text-center">${pax}</td>
                            <td class="text-center"><span class="badge ${statusBadge}">${status}</span></td>
                            <td class="text-center">${actions}</td>
                        </tr>
                    `;

                    $('#table_kot_tbody').append(row);
                });

                $('[data-toggle="tooltip"]').tooltip();
            } else {
                $('#table_kot_list').hide();
                $('#table_kot_empty').show();
            }
        }, function (xhr) {
            loader.find(".loadingSpinner:first").remove();
            var response = jQuery.parseJSON(xhr.responseText);
            PosnicPro.alert(response.type, response.message);
        });
    },

    buildTakeawayCard: function (kotList, kotCount) {
        var statusClass = kotCount > 0 ? 'border-warning' : 'border-secondary';
        var statusBadge = kotCount > 0 ? 'badge-warning' : 'badge-secondary';
        var statusText = kotCount > 0 ? kotCount + ' Active KOT' + (kotCount > 1 ? 's' : '') : 'Empty';

        var kotItemsHtml = '';
        if (kotList.length > 0) {
            kotList.forEach(function (kot, index) {
                // Extract time in 24-hour format from date
                var timeStr = '';
                if (kot.string_date) {
                    var dateObj = new Date(kot.string_date);
                    var hours = dateObj.getHours().toString().padStart(2, '0');
                    var minutes = dateObj.getMinutes().toString().padStart(2, '0');
                    timeStr = hours + ':' + minutes;
                }

                var total = (typeof kot.total_amount !== 'undefined' && kot.total_amount !== null) ? parseFloat(kot.total_amount).toFixed(2) : '0.00';
                var hasDiscount = (typeof kot.discount_amount !== 'undefined' && kot.discount_amount !== null && parseFloat(kot.discount_amount) > 0);
                var discountIcon = hasDiscount ? '<i class="feather icon-tag" style="font-size: 12px; margin-left: 4px; color: #ffc107;" title="Discount Applied" data-t-title="lang_discount_applied_2" data-toggle="tooltip"></i>' : '';

                kotItemsHtml += `
                    <div class="kot-item" style="border-bottom: 1px solid #e9ecef; padding: 8px 0; margin-bottom: 8px;">
                        <div class="d-flex justify-content-between align-items-center">
                            <div style="flex: 1; display: flex; align-items: center; gap: 15px;">
                                <span class="text-muted" style="font-size: 13px; font-weight: 600; display: flex; align-items: center;">
                                    <i class="feather icon-clock" style="font-size: 14px; margin-right: 4px;"></i>${timeStr}
                                </span>
                                <span class="text-primary" style="font-size: 15px; font-weight: 700; display: flex; align-items: center;">₹${total}${discountIcon}</span>
                            </div>
                            <div class="btn-group" role="group">
                                <button type="button" class="btn btn-sm btn-outline-primary" onclick="PosnicPro.kot.viewKOT('${kot._id}')" title="View KOT" data-t-title="lang_view_kot" data-toggle="tooltip">
                                    <i class="feather icon-eye"></i>
                                </button>
                                <button type="button" class="btn btn-sm btn-outline-success" onclick="PosnicPro.kothistory.proceed('${kot._id}')" title="Take Payment" data-t-title="lang_settlement" data-toggle="tooltip">
                                    <i class="feather icon-dollar-sign"></i>
                                </button>
                                <button type="button" class="btn btn-sm btn-outline-success kot-serve-all" data-sale-id="${kot._id}" onclick="PosnicPro.kot.serveAll('${kot._id}')"><i class="feather icon-check-circle" aria-hidden="true"></i> <lang class="lang_serve_all">Serve all</lang></button>
                                <button type="button" class="btn btn-sm btn-outline-secondary" onclick="PosnicPro.kot.printKOTReceipt('${kot._id}')" title="Print Bill" data-t-title="lang_print_bill" data-toggle="tooltip">
                                    <i class="feather icon-printer"></i>
                                </button>
                                <button type="button" class="btn btn-sm btn-outline-primary" onclick="PosnicPro.kot.printKOTSlip('${kot._id}')"><lang class="lang_kot_print_button">Print KOT</lang></button>
                            </div>
                        </div>
                    </div>
                `;
            });
        } else {
            kotItemsHtml = '<div class="text-center text-muted" style="padding: 20px 0;"><small><lang class="lang_no_active_orders_2">No active orders</lang></small></div>';
        }

        return `
            <div class="col-lg-6 col-xl-4 mb-4">
                <div class="card ${statusClass}" style="border-width: 2px; min-height: 280px;">
                    <div class="card-header" style="background: #fff3cd; border-bottom: 2px solid #ffc107; padding: 12px 15px;">
                        <div class="d-flex justify-content-between align-items-center">
                            <div class="d-flex align-items-center" style="flex: 1;">
                                <h2 class="mb-0 mr-3" style="font-weight: 700; font-size: 40px; color: #856404; line-height: 1;"><lang class="lang_ta">TA</lang></h2>
                                <div style="margin-right: auto;">
                                    <i class="feather icon-shopping-bag" style="font-size: 40px; color: #ffc107;"></i>
                                </div>
                                <div class="text-center" style="flex: 1;">
                                    <span class="badge ${statusBadge}" style="font-size: 11px; padding: 4px 10px;">${statusText}</span>
                                </div>
                            </div>
                            <button type="button" class="btn btn-warning btn-sm" onclick="PosnicPro.kot.addTakeawayKOT()">
                                <i class="feather icon-plus"></i> Add KOT
                            </button>
                        </div>
                    </div>
                    <div class="card-body" style="padding: 12px; max-height: 400px; overflow-y: auto;">
                        ${kotItemsHtml}
                    </div>
                </div>
            </div>
        `;
    },

    buildTableCard: function (table, kotList, kotCount) {
        var statusClass = kotCount > 0 ? 'border-success' : 'border-secondary';
        var statusBadge = kotCount > 0 ? 'badge-success' : 'badge-secondary';
        var statusText = kotCount > 0 ? kotCount + ' Active KOT' + (kotCount > 1 ? 's' : '') : 'Empty';

        var kotItemsHtml = '';
        if (kotList.length > 0) {
            kotList.forEach(function (kot, index) {
                // Extract time in 24-hour format from date
                var timeStr = '';
                if (kot.string_date) {
                    var dateObj = new Date(kot.string_date);
                    var hours = dateObj.getHours().toString().padStart(2, '0');
                    var minutes = dateObj.getMinutes().toString().padStart(2, '0');
                    timeStr = hours + ':' + minutes;
                }

                var total = (typeof kot.total_amount !== 'undefined' && kot.total_amount !== null) ? parseFloat(kot.total_amount).toFixed(2) : '0.00';
                var hasDiscount = (typeof kot.discount_amount !== 'undefined' && kot.discount_amount !== null && parseFloat(kot.discount_amount) > 0);
                var discountIcon = hasDiscount ? '<i class="feather icon-tag" style="font-size: 12px; margin-left: 4px; color: #ffc107;" title="Discount Applied" data-t-title="lang_discount_applied_2" data-toggle="tooltip"></i>' : '';

                kotItemsHtml += `
                    <div class="kot-item" style="border-bottom: 1px solid #e9ecef; padding: 8px 0; margin-bottom: 8px;">
                        <div class="d-flex justify-content-between align-items-center">
                            <div style="flex: 1; display: flex; align-items: center; gap: 15px;">
                                <span class="text-muted" style="font-size: 13px; font-weight: 600; display: flex; align-items: center;">
                                    <i class="feather icon-clock" style="font-size: 14px; margin-right: 4px;"></i>${timeStr}
                                </span>
                                <span class="text-primary" style="font-size: 15px; font-weight: 700; display: flex; align-items: center;">₹${total}${discountIcon}</span>
                            </div>
                            <div class="btn-group" role="group">
                                <button type="button" class="btn btn-sm btn-outline-primary" onclick="PosnicPro.kot.viewKOT('${kot._id}')" title="View KOT" data-t-title="lang_view_kot" data-toggle="tooltip">
                                    <i class="feather icon-eye"></i>
                                </button>
                                <button type="button" class="btn btn-sm btn-outline-success" onclick="PosnicPro.kothistory.proceed('${kot._id}')" title="Take Payment" data-t-title="lang_settlement" data-toggle="tooltip">
                                    <i class="feather icon-dollar-sign"></i>
                                </button>
                                <button type="button" class="btn btn-sm btn-outline-success kot-serve-all" data-sale-id="${kot._id}" onclick="PosnicPro.kot.serveAll('${kot._id}')"><i class="feather icon-check-circle" aria-hidden="true"></i> <lang class="lang_serve_all">Serve all</lang></button>
                                <button type="button" class="btn btn-sm btn-outline-secondary" onclick="PosnicPro.kot.printKOTReceipt('${kot._id}')" title="Print Bill" data-t-title="lang_print_bill" data-toggle="tooltip">
                                    <i class="feather icon-printer"></i>
                                </button>
                                <button type="button" class="btn btn-sm btn-outline-primary" onclick="PosnicPro.kot.printKOTSlip('${kot._id}')"><lang class="lang_kot_print_button">Print KOT</lang></button>
                            </div>
                        </div>
                    </div>
                `;
            });
        } else {
            kotItemsHtml = '<div class="text-center text-muted" style="padding: 20px 0;"><small><lang class="lang_no_active_orders_2">No active orders</lang></small></div>';
        }

        // Use table.png icon with gray filter
        var tableIcon = '<img loading="lazy" decoding="async" src="static/images/icons/table.png" width="40" height="40" style="opacity: 0.4; filter: grayscale(100%);" alt="Table">';

        return `
            <div class="col-lg-6 col-xl-4 mb-4">
                <div class="card ${statusClass}" style="border-width: 2px; min-height: 280px;">
                    <div class="card-header" style="background: #f8f9fa; border-bottom: 2px solid #dee2e6; padding: 12px 15px;">
                        <div class="d-flex justify-content-between align-items-center">
                            <div class="d-flex align-items-center" style="flex: 1;">
                                <h2 class="mb-0 mr-3" style="font-weight: 700; font-size: 40px; color: #2c3e50; line-height: 1;">${table.tableorder_value}</h2>
                                <div style="margin-right: auto;">
                                    ${tableIcon}
                                </div>
                                <div class="text-center" style="flex: 1;">
                                    <span class="badge ${statusBadge}" style="font-size: 11px; padding: 4px 10px;">${statusText}</span>
                                </div>
                            </div>
                            <button type="button" class="btn btn-success btn-sm" onclick="PosnicPro.kot.addNewKOT('${table.tableorder_value}', '${table.tableorder_id}')">
                                <i class="feather icon-plus"></i> Add KOT
                            </button>
                        </div>
                    </div>
                    <div class="card-body" style="padding: 12px; max-height: 400px; overflow-y: auto;">
                        ${kotItemsHtml}
                    </div>
                </div>
            </div>
        `;
    },

    addNewKOT: function (tableNumber, tableId) {
        console.log('=== addNewKOT called ===');
        console.log('tableNumber:', tableNumber, 'tableId:', tableId);

        if (tableNumber === 'TA') {
            console.log('TA detected - going to sales/new');
            PosnicPro.sales = PosnicPro.sales || {};
            PosnicPro.sales.saleProcess = 'KOT';
            PosnicPro.sales.selectedTable = { id: 'TA', tableNumber: 'TA' };

            PosnicPro.kotorder = PosnicPro.kotorder || {};
            PosnicPro.kotorder.kotTableNumber = 'TA';
            PosnicPro.kotorder.kotOrderType = 'Take away';
            PosnicPro.kotorder.kotPersonCount = 0;
            PosnicPro.kotorder.selectedPerson = 0;

            $('#sale_dine_type').val('Take away');

            console.log('Set for TA - selectedTable:', PosnicPro.sales.selectedTable);

            if (typeof hasher !== 'undefined') {
                hasher.setHash('sales/new');
            } else {
                window.location.hash = '#/sales/new';
            }
        } else {
            console.log('Regular table - going to kotorder/new');

            PosnicPro.kot.currentTableNumber = tableNumber;
            PosnicPro.kot.currentTableId = tableId;

            PosnicPro.kotorder = PosnicPro.kotorder || {};

            PosnicPro.kotorder.preSelectedTable = tableNumber;
            PosnicPro.kotorder.preSelectedTableId = tableId;

            console.log('Set preSelectedTable:', PosnicPro.kotorder.preSelectedTable);
            console.log('Set preSelectedTableId:', PosnicPro.kotorder.preSelectedTableId);

            if (typeof hasher !== 'undefined') {
                hasher.setHash('kotorder/new');
            } else {
                window.location.hash = '#/kotorder/new';
            }
        }
    },

    startNewKOT: function () {
        var tableNumber = PosnicPro.kot.currentTableNumber;
        var tableId = PosnicPro.kot.currentTableId;

        if (tableNumber) {
            if (!tableId && tableNumber !== 'TA') {
                tableId = 'table_' + tableNumber;
            }
            PosnicPro.kot.addNewKOT(tableNumber, tableId);
        } else {
            if (typeof hasher !== 'undefined') {
                hasher.setHash('kotorder/new');
            } else {
                window.location.hash = '#/kotorder/new';
            }
        }
    },

    openBlankKOT: function () {
        // ✅ Initialize sales object and reset submission flag FIRST
        PosnicPro.sales = PosnicPro.sales || {};
        PosnicPro.sales.submissionInProgress = false;
        $("#save_btn").prop('disabled', false);
        $("#save_submit").removeClass('disabled');
        
        
        // Clear any previously selected table context so the KOT
        // wizard starts with an empty table selection.
        PosnicPro.kot.currentTableNumber = null;
        PosnicPro.kot.currentTableId = null;

        PosnicPro.kotorder = PosnicPro.kotorder || {};
        PosnicPro.kotorder.preSelectedTable = null;
        PosnicPro.kotorder.preSelectedTableId = null;

        // Also clear preserved sales table so showAdd() does not
        // restore an old table into the wizard.
        PosnicPro.sales.selectedTable = null;

        if (typeof hasher !== 'undefined') {
            hasher.setHash('kotorder/new');
        } else {
            window.location.hash = '#/kotorder/new';
        }
    },

    viewKOT: function (saleId) {
        var loader = $(".loader-view-kot");
        $("<div class='loadingSpinner'></div>").appendTo(loader);

        PosnicPro.get('sales/' + saleId, function (response) {
            if (response.type === 'success') {
                var data = response.data;

                $('#kot_view_modal').data('sale-id', saleId);
                $('#kot_view_sales_id').text(data.sales_id || '');

                var updateDate = PosnicPro.convertDate(data.date);
                $('#kot_view_date').text(updateDate || '');

                var dineType = data.dine_type || '';
                $('#kot_view_dine_type').text(dineType);

                var tableNumber = data.table_number || '-';
                $('#kot_view_table_number').text(tableNumber);

                var personCount = (typeof data.person_count !== 'undefined' && data.person_count !== null) ? data.person_count : '-';
                $('#kot_view_pax').text(personCount);

                // Show discount information if applied
                var hasDiscount = (typeof data.extra_discount !== 'undefined' && data.extra_discount !== null && parseFloat(data.extra_discount) > 0);
                if (hasDiscount) {
                    var discountType = (data.extra_discount_type || 'amount').toString().toLowerCase();
                    if (discountType === 'percentage') discountType = 'percent';
                    if (discountType === 'fixed') discountType = 'amount';

                    var discountValue = parseFloat(data.extra_discount);
                    var discountText = discountType === 'percent'
                        ? discountValue + '%'
                        : '₹' + discountValue.toFixed(2);
                    var discountDesc = data.discount_description ? ' - ' + data.discount_description : '';
                    $('#kot_view_discount_text').text(discountText + discountDesc);
                    $('#kot_view_discount_section').show();
                } else {
                    $('#kot_view_discount_section').hide();
                }

                var itemsHtml = '';
                if (data.items && data.items.length > 0) {
                    for (var i = 0; i < data.items.length; i++) {
                        var item = data.items[i];
                        var itemName = PosnicPro.itemName ? PosnicPro.itemName(item) : (item.item_name || '');
                        var itemQty = item.item_quantity || 0;

                        itemsHtml += '<tr>' +
                            '<td>' + (i + 1) + '</td>' +
                            '<td>' + itemName + '</td>' +
                            '<td class="text-center">' + itemQty + '</td>' +
                            '</tr>';
                    }
                } else {
                    itemsHtml = '<tr><td colspan="3" class="text-center text-muted"><lang class="lang_no_items">No items</lang></td></tr>';
                }
                $('#kot_view_items_tbody').html(itemsHtml);

                loader.find(".loadingSpinner:first").remove();
                $('#kot_view_modal').modal('show');
            } else {
                loader.find(".loadingSpinner:first").remove();
                PosnicPro.alert(response.type, response.message);
            }
        }, function (xhr) {
            loader.find(".loadingSpinner:first").remove();
            var err = jQuery.parseJSON(xhr.responseText);
            PosnicPro.alert(err.type, err.message);
        });
    },

    editKOT: function () {
        var saleId = $('#kot_view_modal').data('sale-id');
        if (saleId) {
            $('#kot_view_modal').modal('hide');
            if (typeof hasher !== 'undefined') {
                hasher.setHash('kotorder/' + saleId + '/edit');
            } else {
                window.location.hash = '#/kotorder/' + saleId + '/edit';
            }
        }
    },

    cancelKOT: function () {
        const modal = $('#kot_view_modal');
        const saleId = modal.data('sale-id');
        if (!saleId) return;
        // Wait for Bootstrap to release focus before opening the review.
        const route = location.hash, branch = PosnicPro.local.get('branch_id_set');
        modal.one('hidden.bs.modal', () => {
            if (location.hash === route && branch === PosnicPro.local.get('branch_id_set'))
                PosnicPro.kot.cancelKOTFromList(saleId);
        }).modal('hide');
    },

    servingOrders: {},
    serveAll: function (saleId) {
        if (!saleId || PosnicPro.kot.servingOrders[saleId]) return;
        PosnicPro.kot.servingOrders[saleId] = true;
        var buttons = $('.kot-serve-all').filter(function () { return $(this).attr('data-sale-id') === saleId; });
        buttons.prop('disabled', true).attr('aria-busy', 'true');
        function finish() {
            delete PosnicPro.kot.servingOrders[saleId];
            buttons.prop('disabled', false).removeAttr('aria-busy');
        }
        PosnicPro.post({ url: 'sales/serveKitchenItems', processData: false,
            data: JSON.stringify({ saleId: saleId, branchId: PosnicPro.local.get('branch_id_set'), all: true })
        }, function (response) {
            finish();
            if (response.type !== 'success') { PosnicPro.alert('error', response.message); return; }
            PosnicPro.alert('success', PosnicPro.i18n.t('lang_items_marked_served', 'Items marked served'));
            if (PosnicPro.kot.currentTableNumber) PosnicPro.kot.loadTableDetails(PosnicPro.kot.currentTableNumber, true);
            PosnicPro.kot.loadTables(null, true);
        }, function () { finish(); });
    },

    printKOT: function () {
        var saleId = $('#kot_view_modal').data('sale-id');
        if (saleId) {
            PosnicPro.kot.printKOTReceipt(saleId);
        }
    },

    printKOTReceipt: function (saleId) {
        // Print KOT receipt with only items, quantity, and customization (no payment details)
        if (PosnicPro && PosnicPro.sales && PosnicPro.sales.view && typeof PosnicPro.sales.view.printSale === 'function') {
            // The third parameter 'true' hides payment/payment status for KOT print
            PosnicPro.sales.view.printSale(saleId, 'sale', true);
        }
    },

    printKOTSlip: function (saleId) {
        $('#kot_view_modal').modal('hide');
        return PosnicPro.kotPrint.print(saleId);
    },

    editKOTFromList: function (saleId) {
        if (saleId) {
            if (typeof hasher !== 'undefined') {
                hasher.setHash('kotorder/' + saleId + '/edit');
            } else {
                window.location.hash = '#/kotorder/' + saleId + '/edit';
            }
        }
    },

    cancelKOTFromList: function (saleId, origin) {
        const P = PosnicPro;
        const branch = P.local.get('branch_id_set'), user = P.local.get('userid');
        const route = location.hash, table = P.kot.currentTableNumber;
        const valid = () => location.hash === route && table === P.kot.currentTableNumber &&
            branch === P.local.get('branch_id_set') && user === P.local.get('userid') &&
            (!P.aclLoaded?.() || (P.checkAccess('sales','read') && P.checkAccess('sales','write')));
        if (!saleId || !valid() || !P.kothistory?.cancel) return;
        const trigger = origin || Array.from(document.querySelectorAll('[data-cancel-ticket-id]'))
            .find(el => el.dataset.cancelTicketId === String(saleId)) || document.getElementById('kot_table_details');
        P.kothistory.cancel(saleId, trigger, valid, () => {
            // The selected table can disappear from the grid after its last
            // order closes. Refresh its details even in that case.
            P.kot.loadTables(null, true);
            if (table != null) P.kot.loadTableDetails(table, true, {trigger, saleId, valid});
        });
    },

    showDiscount: function (saleId) {
        // Fetch KOT data first to check if discount already exists
        PosnicPro.get('sales/' + saleId, function (response) {
            if (response.type === 'success' && response.data) {
                var data = response.data;
                $('#kot_discount_sale_id').val(saleId);
                var hasDiscount = (typeof data.extra_discount !== 'undefined' && data.extra_discount !== null && parseFloat(data.extra_discount) > 0);

                // Store sale ID for discount modal
                $('#kot_discount_modal').data('sale-id', saleId);

                // Close view modal if open
                $('#kot_view_modal').modal('hide');

                // Show discount modal first
                $('#kot_discount_modal').modal('show');

                // Wait for modal to be fully shown before setting values
                setTimeout(function () {
                    // If discount exists, pre-fill the form for editing
                    if (hasDiscount) {
                        var discountType = (data.extra_discount_type || 'amount').toString().toLowerCase();
                        if (discountType === 'fixed') discountType = 'amount';
                        if (discountType === 'percentage') discountType = 'percent';
                        $('#kot_discount_type').val(discountType);
                        var discountValue = data.extra_discount || 0;
                        var discountDesc = data.discount_description || '';
                        $('#kot_discount_value').val(discountValue);
                        $('#kot_discount_description').val(discountDesc);

                        // Change button text to Update for editing
                        $('#kot_discount_modal').find('.btn-success').html('<i class="feather icon-save mr-2"></i>Update');
                        $('#kot_discount_modal').data('edit-mode', true);
                        $('#kot_discount_clear_btn').show();
                    } else {
                        // Clear form for new discount
                        $('#kot_discount_type').val('amount');
                        $('#kot_discount_value').val('0');
                        $('#kot_discount_description').val('');

                        // Change button text to Save for new discount
                        $('#kot_discount_modal').find('.btn-success').html('<i class="feather icon-save mr-2"></i><lang class="lang_save_title">Save</lang>');
                        $('#kot_discount_modal').data('edit-mode', false);
                        $('#kot_discount_clear_btn').hide();
                    }
                }, 200);
            }
        });
    },

    addDiscountFromView: function () {
        var saleId = $('#kot_view_modal').data('sale-id');
        if (saleId) {
            // Hide the view modal first to prevent z-index issues
            $('#kot_view_modal').modal('hide');
            // Small delay to allow view modal to close before opening discount modal
            setTimeout(function () {
                PosnicPro.kot.showDiscount(saleId);
            }, 300);
        }
    },

    saveDiscount: function () {
        PosnicPro.kot.applyDiscount(false);
    },

    saveAndPrintBill: function () {
        PosnicPro.kot.applyDiscount(true);
    },

    applyDiscount: function (printAfterSave) {

        var saleId = $('#kot_discount_sale_id').val();
        var discountType = $('#kot_discount_type').val();
        if (discountType === 'percentage') discountType = 'percent';
        if (discountType === 'fixed') discountType = 'amount';

        var rawDiscountValue = $('#kot_discount_value').val();
        var discountValue = rawDiscountValue === '' ? NaN : parseFloat(rawDiscountValue);
        var description = ($('#kot_discount_description').val() || '').trim();

        // JS-based validation so we don't show native browser tooltip
        if (!saleId || isNaN(discountValue) || description === '') {
            PosnicPro.alert('error', PosnicPro.i18n.t('lang_fill_in_all_required_fields', 'Fill in all required fields.'));
            return;
        }

        var loader = $(".loader-table-kot-detail");
        $("<div class='loadingSpinner'></div>").appendTo(loader);

        PosnicPro.get('sales/' + saleId, function (response) {
            if (response.type === 'success') {
                var data = response.data || {};
                var items = [];

                if (data.items && data.items.length) {
                    for (var i = 0; i < data.items.length; i++) {
                        var item = data.items[i];
                        items.push(PosnicPro.kot.editLine(item));
                    }
                }

                var params = {
                    url: 'sales/updateOrder',
                    data: JSON.stringify({
                        order_id: data._id || data.id || saleId,
                        items: items,
                        total_amount: data.sales_total || 0,
                        status: data.sale_status || 'pending',
                        extra_discount_type: discountType,
                        extra_discount: discountValue,
                        discount_description: description,
                        table_number: data.table_number || '',
                        dine_type: data.dine_type || ''
                    })
                };

                PosnicPro.put(params, function (res) {
                    loader.find(".loadingSpinner:first").remove();
                    PosnicPro.alert(res.type, res.message);

                    if (res.type === 'success') {
                        $('#kot_discount_modal').modal('hide');

                        if (printAfterSave) {
                            // Print the bill after saving discount
                            if (PosnicPro && PosnicPro.sales && PosnicPro.sales.view && typeof PosnicPro.sales.view.printSale === 'function') {
                                PosnicPro.sales.view.printSale(saleId, 'sale', true);
                            }
                        }

                        // Refresh both left and right panels
                        PosnicPro.kot.refreshKOTData();
                    }
                }, function (xhr) {
                    loader.find(".loadingSpinner:first").remove();
                    var err = jQuery.parseJSON(xhr.responseText);
                    PosnicPro.alert(err.type, err.message);
                });
            } else {
                loader.find(".loadingSpinner:first").remove();
                PosnicPro.alert(response.type, response.message);
            }
        }, function (xhr) {
            loader.find(".loadingSpinner:first").remove();
            var err = jQuery.parseJSON(xhr.responseText);
            PosnicPro.alert(err.type, err.message);
        });
    },

    clearDiscountFromIcon: function (saleId) {
        if (!saleId) return;
        $('#kot_clear_discount_modal').data('sale-id', saleId);
        $('#kot_clear_discount_modal').modal('show');
    },

    confirmClearDiscount: function () {
        var saleId = $('#kot_clear_discount_modal').data('sale-id');
        if (!saleId) return;

        $('#kot_clear_discount_modal').modal('hide');

        $('#kot_discount_sale_id').val(saleId);
        PosnicPro.kot.clearDiscount();
    },

    clearDiscount: function () {
        var saleId = $('#kot_discount_sale_id').val();
        if (!saleId) {
            PosnicPro.alert('error', PosnicPro.i18n.t('lang_sale_id_not_found', 'Sale ID not found'));
            return;
        }

        var loader = $(".loader-table-kot-detail");
        $("<div class='loadingSpinner'></div>").appendTo(loader);

        PosnicPro.get('sales/' + saleId, function (response) {
            if (response.type !== 'success') {
                loader.find(".loadingSpinner:first").remove();
                PosnicPro.alert('error', response.message || 'Failed to load sale');
                return;
            }

            var data = response.data || {};
            var items = [];

            if (data.items && data.items.length) {
                for (var i = 0; i < data.items.length; i++) {
                    var item = data.items[i];
                    items.push(PosnicPro.kot.editLine(item));
                }
            }

            var params = {
                url: 'sales/updateOrder',
                data: JSON.stringify({
                    order_id: data._id || data.id || saleId,
                    items: items,
                    total_amount: data.sales_total || 0,
                    status: data.sale_status || 'pending',
                    extra_discount_type: 'amount',
                    extra_discount: 0,
                    discount_description: '',
                    table_number: data.table_number || '',
                    dine_type: data.dine_type || ''
                })
            };

            PosnicPro.put(params, function (res) {
                loader.find(".loadingSpinner:first").remove();
                PosnicPro.alert(res.type, res.message);

                if (res.type === 'success') {
                    $('#kot_discount_modal').modal('hide');
                    PosnicPro.kot.refreshKOTData();
                }
            }, function () {
                loader.find(".loadingSpinner:first").remove();
                PosnicPro.alert('error', PosnicPro.i18n.t('lang_failed_to_clear_discount', 'Failed to clear discount'));
            });
        });
    },

    refreshTables: function (quiet) {
        var selected = PosnicPro.kot.currentTableNumber;

        PosnicPro.kot.loadTables(function (tables, hasTakeaway) {
            if (PosnicPro.kot.currentTableNumber !== selected) return;
            // Only reselect if a table was already selected
            if (selected) {
                var tableBox = $('[data-table-number="' + selected + '"]');
                if (tableBox.length > 0) {
                    $('.kot-table-box').css({
                        'background': 'white',
                        'transform': 'scale(1)',
                        'box-shadow': 'none'
                    });

                    tableBox.css({
                        'background': '#e3f2fd',
                        'transform': 'scale(1.05)',
                        'box-shadow': '0 4px 8px rgba(33, 150, 243, 0.3)'
                    });

                    PosnicPro.kot.loadTableDetails(selected, quiet);
                }
            }
        }, quiet);
    },

    updateItemQuantity: function (saleId, itemId, change) {
        if (!saleId || !itemId) return;

        var loader = $(".loader-table-kot-detail"); 
        if (loader.length === 0) loader = $("body");
        
        // Show loading indicator
        var spinner = $("<div class='loadingSpinner' style='position:absolute; top:50%; left:50%; transform:translate(-50%, -50%); z-index:9999;'></div>");
        // Ensure parent has relative position
        if (loader.css('position') === 'static') loader.css('position', 'relative');
        loader.append(spinner);

        PosnicPro.get('sales/' + saleId, function (response) {
            if (response.type !== 'success') {
                spinner.remove();
                PosnicPro.alert('error', response.message || 'Failed to load order');
                return;
            }

            var data = response.data || {};
            var items = [];
            var newTotal = 0;
            var itemFound = false;

            if (data.items && data.items.length) {
                for (var i = 0; i < data.items.length; i++) {
                    var item = data.items[i];
                    var currentQty = parseFloat(item.item_quantity || 0);
                    var price = parseFloat(item.item_price || 0);
                    var id = item.item_id || '';

                    if (id.toString() === itemId.toString()) {
                        currentQty += change;
                        if (currentQty < 1) {
                            currentQty = 1; // Minimum 1
                        }
                        itemFound = true;
                    }

                    items.push(PosnicPro.kot.editLine(item, currentQty));

                    newTotal += (currentQty * price);
                }
            }

            if (!itemFound) {
                spinner.remove();
                return;
            }

            // Apply existing discount if any
            var discountType = data.extra_discount_type || 'amount';
            var discountValue = parseFloat(data.extra_discount || 0);
            
            if (discountValue > 0) {
                 if (discountType === 'percentage' || discountType === 'percent') {
                     var discAmount = (newTotal * discountValue) / 100;
                     newTotal -= discAmount;
                 } else {
                     newTotal -= discountValue;
                 }
            }
            
            // Ensure total is not negative
            if (newTotal < 0) newTotal = 0;

            var params = {
                url: 'sales/updateOrder',
                data: JSON.stringify({
                    order_id: data._id || data.id || saleId,
                    items: items,
                    total_amount: newTotal,
                    status: data.sale_status || 'pending',
                    extra_discount_type: discountType,
                    extra_discount: discountValue,
                    discount_description: data.discount_description || '',
                    table_number: data.table_number || '',
                    dine_type: data.dine_type || ''
                })
            };

            PosnicPro.put(params, function (res) {
                spinner.remove();
                if (res.type === 'success') {
                    // ✅ FIX: Only refresh details panel, don't navigate/reload page
                    if (PosnicPro.kot.currentTableNumber) {
                        PosnicPro.kot.loadTableDetails(PosnicPro.kot.currentTableNumber);
                    }
                    // ✅ FIX: Also refresh tables list to update status without navigation
                    if (typeof PosnicPro.kot.refreshTables === 'function') {
                        PosnicPro.kot.refreshTables();
                    }
                } else {
                    PosnicPro.alert(res.type, res.message);
                }
            }, function (xhr) {
                spinner.remove();
                var err = JSON.parse(xhr.responseText || '{}');
                PosnicPro.alert('error', err.message || 'Failed to update quantity');
            });

        }, function (xhr) {
            spinner.remove();
            PosnicPro.alert('error', PosnicPro.i18n.t('lang_failed_to_load_order', 'Failed to load order'));
        });
    },

    deleteItem: function (saleId, itemId, control) {
        if (!saleId || !itemId) return;
        var $line = control ? $(control).closest('.kot-item-qty-controls') :
            $('.kot-item-qty-controls[data-sale-id="' + saleId + '"][data-item-id="' + itemId + '"]').first();

        // Check if we're in edit mode
        var $updateBtn = $('.kot-update-btn[data-sale-id="' + saleId + '"]');
        
        if ($updateBtn.is(':visible')) {
            // In edit mode - just remove from table (no API call)
            var $table = $line.closest('table');
            var rowCount = $table.find('tr').length;
            
            // Check if this is the last item
            if (rowCount <= 1) {
                PosnicPro.alert('error', PosnicPro.i18n.t('lang_you_cannot_remove_the_last_item_an_order_n', 'You cannot remove the last item. An order needs at least one product.'));
                return;
            }
            
            // Remove the row from table (no API call)
            $line.closest('tr').remove();
            
            // Update total display
            PosnicPro.kot.updateTotalDisplay(saleId);
            return;
        }

        // Not in edit mode - show confirmation modal for API delete
        $('#kot_delete_item_modal').data('sale-id', saleId);
        $('#kot_delete_item_modal').data('item-id', itemId);
        $('#kot_delete_item_modal').data('line-id', $line.attr('data-line-id') || '');
        $('#kot_delete_item_modal').modal('show');
    },

    confirmDeleteItem: function () {
        var saleId = $('#kot_delete_item_modal').data('sale-id');
        var itemId = $('#kot_delete_item_modal').data('item-id');
        var lineId = $('#kot_delete_item_modal').data('line-id');
        
        // Hide modal
        $('#kot_delete_item_modal').modal('hide');

        if (!saleId || !itemId) return;

        var loader = $(".loader-table-kot-detail");
        if (loader.length === 0) loader = $("body");
        
        // Show loading indicator
        var spinner = $("<div class='loadingSpinner' style='position:absolute; top:50%; left:50%; transform:translate(-50%, -50%); z-index:9999;'></div>");
        // Ensure parent has relative position
        if (loader.css('position') === 'static') loader.css('position', 'relative');
        loader.append(spinner);

        PosnicPro.get('sales/' + saleId, function (response) {
            if (response.type !== 'success') {
                spinner.remove();
                PosnicPro.alert('error', response.message || 'Failed to load order');
                return;
            }

            var data = response.data || {};
            var items = [];
            var newTotal = 0;
            var itemFound = false;

            if (data.items && data.items.length) {
                for (var i = 0; i < data.items.length; i++) {
                    var item = data.items[i];
                    var currentQty = parseFloat(item.item_quantity || 0);
                    var price = parseFloat(item.item_price || 0);
                    var id = item.item_id || '';

                    if (!itemFound && (lineId ? item.line_id === lineId : id.toString() === itemId.toString())) {
                        itemFound = true;
                        continue; // Skip adding this item to new list
                    }

                    items.push(PosnicPro.kot.editLine(item, currentQty));

                    newTotal += (currentQty * price);
                }
            }

            if (!itemFound) {
                spinner.remove();
                return;
            }

            // If no items left, cancel the order instead of updating
            if (items.length === 0) {
                PosnicPro.post({ url: 'sales/cancel/' + saleId, data: '{}' }, function (res) {
                    spinner.remove();
                    if (res.type === 'success') {
                        PosnicPro.alert('success', PosnicPro.i18n.t('lang_order_cancelled_all_items_were_removed', 'Order cancelled - all items were removed.'));
                        if (PosnicPro.kotPrint) PosnicPro.kotPrint.afterSave(saleId);
                        if (PosnicPro.kot.currentTableNumber) {
                             // Refresh tables and clear details panel
                             PosnicPro.kot.refreshTables();
                             $('#kot_table_details').html('<div class="text-center" style="padding: 100px 20px; color: #6c757d;"><i class="feather icon-arrow-left" style="font-size: 48px; margin-bottom: 20px; opacity: 0.3;"></i><p style="font-size: 16px; margin: 0;"><lang class="lang_select_a_table_from_the_left_to_view_kot_d">Select a table from the left to view KOT details</lang></p></div>');
                        } else {
                            PosnicPro.kot.refreshKOTData();
                        }
                    } else {
                        PosnicPro.alert(res.type, res.message);
                    }
                }, function(xhr) {
                    spinner.remove();
                    PosnicPro.alert('error', PosnicPro.i18n.t('lang_failed_to_cancel_empty_order', 'Failed to cancel empty order'));
                });
                return;
            }

            // Apply existing discount if any
            var discountType = data.extra_discount_type || 'amount';
            var discountValue = parseFloat(data.extra_discount || 0);
            
            if (discountValue > 0) {
                 if (discountType === 'percentage' || discountType === 'percent') {
                     var discAmount = (newTotal * discountValue) / 100;
                     newTotal -= discAmount;
                 } else {
                     newTotal -= discountValue;
                 }
            }
            
            // Ensure total is not negative
            if (newTotal < 0) newTotal = 0;

            var params = {
                url: 'sales/updateOrder',
                data: JSON.stringify({
                    order_id: data._id || data.id || saleId,
                    items: items,
                    total_amount: newTotal,
                    status: data.sale_status || 'pending',
                    extra_discount_type: discountType,
                    extra_discount: discountValue,
                    discount_description: data.discount_description || '',
                    table_number: data.table_number || '',
                    dine_type: data.dine_type || ''
                })
            };

            PosnicPro.put(params, function (res) {
                spinner.remove();
                if (res.type === 'success') {
                    // Refresh KOT details for the current table
                    if (PosnicPro.kotPrint) PosnicPro.kotPrint.afterSave(saleId);
                    if (PosnicPro.kot.currentTableNumber) {
                        PosnicPro.kot.loadTableDetails(PosnicPro.kot.currentTableNumber);
                    } else {
                        PosnicPro.kot.refreshKOTData();
                    }
                } else {
                    PosnicPro.alert(res.type, res.message);
                }
            }, function (xhr) {
                spinner.remove();
                var err = JSON.parse(xhr.responseText || '{}');
                PosnicPro.alert('error', err.message || 'Failed to delete item');
            });

        }, function (xhr) {
            spinner.remove();
            PosnicPro.alert('error', PosnicPro.i18n.t('lang_failed_to_load_order', 'Failed to load order'));
        });
    },

    initTooltips: function () {
        // Initialize Bootstrap tooltips for dynamically added elements
        if (typeof $('[data-toggle="tooltip"]').tooltip === 'function') {
            $('[data-toggle="tooltip"]').tooltip();
        }
    },

    showAddItemFromView: function () {
        var saleId = $('#kot_view_modal').data('sale-id');
        if (saleId) {
            // Hide view modal
            $('#kot_view_modal').modal('hide');
            
            // Store sale ID
            $('#kot_add_item_modal').data('sale-id', saleId);
            
            // Clear search
            $('#kot_item_search').val('');
            $('#kot_item_search_results').html(`
                <div class="text-center text-muted mt-4">
                    <i class="feather icon-search" style="font-size: 32px; opacity: 0.2;"></i>
                    <p class="mt-2"><lang class="lang_type_to_search_for_items">Type to search for items</lang></p>
                </div>
            `);
            
            // Show add modal
            setTimeout(function() {
                $('#kot_add_item_modal').modal('show');
                setTimeout(function() {
                    $('#kot_item_search').focus();
                }, 500);
            }, 300);
            
            // Initialize search listener if not already done
            if (!PosnicPro.kot.searchInitialized) {
                PosnicPro.kot.initItemSearch();
                PosnicPro.kot.searchInitialized = true;
            }
        }
    },

    showAddItemFromPanel: function (saleId) {
        if (saleId) {
            // Store sale ID
            $('#kot_add_item_modal').data('sale-id', saleId);
            
            // Clear search
            $('#kot_item_search').val('');
            $('#kot_item_search_results').html(`
                <div class="text-center text-muted mt-4">
                    <i class="feather icon-search" style="font-size: 32px; opacity: 0.2;"></i>
                    <p class="mt-2"><lang class="lang_type_to_search_for_items">Type to search for items</lang></p>
                </div>
            `);
            
            // Show add modal
            $('#kot_add_item_modal').modal('show');
            setTimeout(function() {
                $('#kot_item_search').focus();
            }, 500);
            
            // Initialize search listener if not already done
            if (!PosnicPro.kot.searchInitialized) {
                PosnicPro.kot.initItemSearch();
                PosnicPro.kot.searchInitialized = true;
            }
        }
    },

    initItemSearch: function () {
        $('#kot_add_item_modal').off('.kot-picker')
            .on('shown.bs.modal.kot-picker', function () { $('#kot_item_search').trigger('focus'); })
            .on('hide.bs.modal.kot-picker', function (e) {
                if ($(this).find('.kot-search-quantity').data('saving')) { e.preventDefault(); return; }
                $(this).find('.kot-search-quantity').remove();
                $('#kot_item_search').prop('disabled', false).autocomplete('hide');
            })
            .on('hidden.bs.modal.kot-picker', function () {
                if (!$(this).data('kot-dirty')) return;
                $(this).data('kot-dirty', false);
                if (PosnicPro.kot.currentTableNumber) PosnicPro.kot.loadTableDetails(PosnicPro.kot.currentTableNumber);
                else PosnicPro.kot.refreshKOTData();
            });
        PosnicPro.kot.bindProductSearch($('#kot_item_search'), function (data, quantity, done) {
            var id = String(data.item_id || data.id || (data._id && data._id.$oid) || '');
            PosnicPro.kot.addItemToOrder(id, quantity, done);
        });
    },

    bindProductSearch: function ($input, commit) {
        if (!$input.length || !$.fn.autocomplete || $input.data('kot-picker')) return;
        $input.data('kot-picker', true);
        var sequence = 0;
        $input.on('input.kot-picker', function () { sequence++; if (this.id === 'kot_item_search') $('#kot_item_search_results').empty(); });
        $input.on('keydown.kot-picker', function (e) {
            if (e.key === 'Enter' && e.ctrlKey && $input.hasClass('kot-product-search')) {
                e.preventDefault(); e.stopImmediatePropagation();
                $input.closest('.kot-item').find('.kot-update-btn:visible').trigger('click');
            }
        });
        $input.autocomplete({
            minChars: 1, deferRequestBy: 0, autoSelectFirst: true,
            triggerSelectOnValidInput: false, zIndex: 1060, forceFixPosition: true,
            appendTo: $input.closest('.modal').length ? $input.closest('.modal') : document.body,
            lookup: function (query, done) {
                var current = ++sequence;
                function receive(response) {
                    if (current !== sequence || $input.prop('disabled') || !$input[0].isConnected || $input.val() !== query || ($input.closest('.modal').length && !$input.closest('.modal').hasClass('show'))) return;
                    done({ suggestions: ((response && response.suggestions) || []).map(function (item) {
                        var data = item.data || item;
                        return { value: PosnicPro.itemName ? PosnicPro.itemName(data) : (data.item_name || data.name || item.value || ''), data: data };
                    }).filter(function (item) { return !PosnicBillingSearch.expired(item.data.items_expiry_date); }) });
                }
                var catalogue = PosnicPro.sales && PosnicPro.sales._billingCatalogue;
                if (catalogue && Date.now() - PosnicPro.sales._catalogueAt < 60000) {
                    receive({ suggestions: PosnicBillingSearch.search(query, catalogue, 20) });
                } else {
                    PosnicPro.get({ url: 'items/getOnlineItemsAjaxList', data: { query: query, type: 'normal', limit: 20 } }, receive,
                        function () { receive({ suggestions: [] }); });
                }
            },
            formatResult: function (suggestion, query) {
                var taxEnabled = true;
                try { taxEnabled = JSON.parse(PosnicPro.local.get('general_settings') || '{}').module_tax_enable !== false; } catch (e) {}
                var pricing = PosnicBillingSearch.price(suggestion.data, taxEnabled);
                const format = PosnicPro.kot.tableFormat($input.closest('.kot-item').data());
                return PosnicPro.sugRow(suggestion.data, $.Autocomplete.formatResult(suggestion, query), {
                    currency: PosnicPro.escapeHtml(format.currency), digits: format.digits, price: pricing.price, was: pricing.was
                });
            },
            onSelect: function (suggestion) {
                sequence++;
                PosnicPro.kot.searchQuantity($input, suggestion.data, commit);
            }
        });
    },

    searchQuantity: function ($input, data, commit) {
        if ($input.prop('disabled')) return;
        var t = function (key, fallback) { return PosnicPro.i18n.t(key, fallback); };
        var $box = $('<div class="kot-search-quantity border rounded p-2 mt-2" role="group"></div>');
        $('<div class="font-weight-bold mb-2"></div>').text(PosnicPro.itemName ? PosnicPro.itemName(data) : (data.item_name || data.name || '')).appendTo($box);
        var $row = $('<div class="d-flex align-items-center" style="gap:8px"></div>').appendTo($box);
        var $qty = $('<input type="text" class="form-control" inputmode="decimal" value="1" style="max-width:120px">').attr('aria-label', t('lang_quantity', 'Quantity')).appendTo($row);
        var $add = $('<button type="button" class="btn btn-primary"></button>').text(t('lang_add_item', 'Add item')).appendTo($row);
        var $cancel = $('<button type="button" class="btn btn-light"></button>').text(t('lang_cancel', 'Cancel')).appendTo($row);
        $('<small class="text-muted d-block mt-1">↑ ↓ · Enter · Esc</small>').appendTo($box);
        $input.prop('disabled', true).after($box);
        $qty.trigger('focus').trigger('select');
        var busy = false;
        function close(clear) { $box.remove(); $input.prop('disabled', false); if (clear) $input.val(''); $input.trigger('focus'); }
        function add() {
            if (busy) return;
            var quantity = PosnicPro.kot.tableFormat().read($qty.val());
            if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 100000) { $qty[0].setCustomValidity(t('lang_enter_a_valid_quantity', 'Enter a valid quantity.')); $qty[0].reportValidity(); return; }
            busy = true; $box.data('saving', true); $box.find('input,button').prop('disabled', true);
            commit(data, quantity, function (success) {
                if (success) close(true);
                else { busy = false; $box.data('saving', false); $box.find('input,button').prop('disabled', false); $qty.trigger('focus').trigger('select'); }
            });
        }
        $qty.on('input', function () { this.setCustomValidity(''); });
        $qty.on('keydown', function (e) {
            if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
            e.preventDefault(); this.setCustomValidity('');
            PosnicPro.kot.stepQuantity($qty,e.key === 'ArrowUp' ? 1 : -1);
        });
        $box.on('keydown', function (e) {
            if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); add(); }
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (!busy) close(false); }
        });
        $add.on('click', add); $cancel.on('click', function () { if (!busy) close(false); });
    },

    addItemToOrder: function (itemId, quantity, onComplete) {
        quantity = quantity == null ? 1 : Number(quantity);
        var finished = function (success) { if (onComplete) onComplete(success); };
        var saleId = $('#kot_add_item_modal').data('sale-id');
        if (!saleId || !itemId || !Number.isFinite(quantity) || quantity <= 0 || quantity > 100000) { finished(false); return; }
        
        // Show loading overlay on modal
        var modalContent = $('#kot_add_item_modal .modal-content');
        var spinner = $("<div class='loadingSpinner' style='position:absolute; top:50%; left:50%; transform:translate(-50%, -50%); z-index:9999;'></div>");
        if (modalContent.css('position') === 'static') modalContent.css('position', 'relative');
        modalContent.append(spinner);
        
        // 1. Get current order details
        PosnicPro.get('sales/' + saleId, function (response) {
            if (response.type !== 'success') {
                spinner.remove(); finished(false);
                PosnicPro.alert('error', PosnicPro.i18n.t('lang_failed_to_load_order', 'Failed to load order'));
                return;
            }

            var data = response.data || {};
            var items = [];
            var newTotal = 0;
            var itemFound = false;

            // 2. Prepare existing items
            if (data.items && data.items.length) {
                for (var i = 0; i < data.items.length; i++) {
                    var item = data.items[i];
                    var currentQty = parseFloat(item.item_quantity || 0);
                    var price = parseFloat(item.item_price || 0);
                    var id = item.item_id || '';

                    // Check if item already exists, if so increment quantity
                    if (!itemFound && id.toString() === itemId.toString()) {
                        currentQty += quantity;
                        itemFound = true;
                    }

                    items.push(PosnicPro.kot.editLine(item, currentQty));

                    newTotal += (currentQty * price);
                }
            }

            // 3. If item not found in existing list, fetch item details and add it
            if (!itemFound) {
                var params = {
                    url: 'items/getOnlineItemsAjaxList',
                    data: 'query=' + itemId + '&type=id' // Assuming we can fetch by ID or using existing search
                };
                
                // Since getOnlineItemsAjaxList is search, let's use a more direct way if possible or search by ID
                // Alternatively, we can use the same search endpoint with specific query
                
                PosnicPro.get(params, function (itemResponse) {
                    var newItemData = null;
                    if (itemResponse && itemResponse.suggestions && itemResponse.suggestions.length > 0) {
                        // Find exact match - items are returned directly, not wrapped in 'data'
                        newItemData = itemResponse.suggestions.find(function(s) { 
                             var d = s.data || s;
                             var sid = d.item_id || d.id || (d._id ? d._id.$oid : '');
                             return sid.toString() === itemId.toString();
                        });
                        
                        // Only the exact selected product can be added.
                    }
                    
                    if (newItemData) {
                        var d = newItemData.data || newItemData;
                        var price = parseFloat(d.selling_price || 0);
                        
                        // Calculate price with tax/discount logic if needed (simplified here for KOT)
                        // Ideally we should reuse sales.js logic for price calculation, but for now take selling_price
                        
                        items.push({
                            product_id: itemId,
                            quantity: quantity,
                            price: price
                        });
                        
                        newTotal += price * quantity;
                        
                        PosnicPro.kot.finalizeAddItem(saleId, data, items, newTotal, spinner, onComplete);
                    } else {
                        spinner.remove(); finished(false);
                        PosnicPro.alert('error', PosnicPro.i18n.t('lang_item_details_not_found', 'Item details not found'));
                    }
                }, function () {
                    spinner.remove(); finished(false);
                    PosnicPro.alert('error', PosnicPro.i18n.t('lang_item_details_not_found', 'Item details not found'));
                });
            } else {
                PosnicPro.kot.finalizeAddItem(saleId, data, items, newTotal, spinner, onComplete);
            }

        }, function (xhr) {
            spinner.remove(); finished(false);
            PosnicPro.alert('error', PosnicPro.i18n.t('lang_failed_to_load_order', 'Failed to load order'));
        });
    },

    finalizeAddItem: function(saleId, orderData, items, newTotal, spinner, onComplete) {
        // Apply existing discount if any
        var discountType = orderData.extra_discount_type || 'amount';
        var discountValue = parseFloat(orderData.extra_discount || 0);
        
        if (discountValue > 0) {
             if (discountType === 'percentage' || discountType === 'percent') {
                 var discAmount = (newTotal * discountValue) / 100;
                 newTotal -= discAmount;
             } else {
                 newTotal -= discountValue;
             }
        }
        
        // Ensure total is not negative
        if (newTotal < 0) newTotal = 0;

        var params = {
            url: 'sales/updateOrder',
            data: JSON.stringify({
                order_id: orderData._id || orderData.id || saleId,
                items: items,
                total_amount: newTotal,
                status: orderData.sale_status || 'pending',
                extra_discount_type: discountType,
                extra_discount: discountValue,
                discount_description: orderData.discount_description || '',
                table_number: orderData.table_number || '',
                dine_type: orderData.dine_type || ''
            })
        };

        PosnicPro.put(params, function (res) {
            spinner.remove();
            if (res.type === 'success') {
                PosnicPro.alert('success', PosnicPro.i18n.t('lang_item_added', 'Item added'));
                
                if (PosnicPro.kotPrint) PosnicPro.kotPrint.afterSave(saleId);
                if (onComplete) { $('#kot_add_item_modal').data('kot-dirty', true); onComplete(true); return; }
                // Hide add modal
                $('#kot_add_item_modal').modal('hide');
                
                // Refresh table details or list
                if (PosnicPro.kot.currentTableNumber) {
                     PosnicPro.kot.loadTableDetails(PosnicPro.kot.currentTableNumber);
                } else {
                    PosnicPro.kot.refreshKOTData();
                }
                
                // Re-open view modal after short delay to show updated list
                setTimeout(function() {
                    PosnicPro.kot.viewKOT(saleId);
                }, 500);
            } else {
                PosnicPro.alert(res.type, res.message);
                if (onComplete) onComplete(false);
            }
        }, function (xhr) {
            spinner.remove();
            if (onComplete) onComplete(false);
            var err = {};
            try { err = JSON.parse(xhr.responseText || '{}'); } catch (e) {}
            PosnicPro.alert('error', err.message || 'Failed to update order');
        });
    },
};

/* Refresh arrivals where staff are already looking, without interrupting edits. */
(function () {
    var scheduled;
    function refresh() {
        if (document.hidden || !$('#kot').is(':visible') || $('.modal.show:visible').length ||
            PosnicPro.kothistory?.viewLoading || document.getElementById('kot-history-detail')) return;
        if (document.activeElement && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) return;
        PosnicPro.kot.refreshTables(true);
    }
    window.addEventListener('posnic:orders-changed', function () {
        clearTimeout(scheduled);
        scheduled = setTimeout(refresh, 250);
    });
    document.addEventListener('visibilitychange', function () { if (!document.hidden) refresh(); });
    window.addEventListener('focus', refresh);
    setInterval(refresh, 5000);
})();
