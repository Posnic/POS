let catalogMoney;
function catalogCurrency() {
    return catalogMoney?.currencySymbol || PosnicPro.local.get('currencySign') || '';
}
function catalogPrice(data) {
    if (Number.isFinite(data.display_price)) return data.display_price;
    // Backwards compatibility for a cached screen connected to an older API.
    let price = 0;
    const sellingPrice = Number(data.selling_price);
    const discountAmount = Number(data.discount_amount) || 0;
    const discountPercentage = Number(data.discount_percentage) || 0;
    const tax = Number(data.tax) || 0;
    let taxType = data.tax_type;
    let taxPrice = (sellingPrice * tax) / (100 + tax);
    var inclusive_price = sellingPrice - taxPrice.toFixed(catalogMoney?.currencyDigits ?? 2);
    if (discountAmount > 0 && tax > 0) {
        var discountValue = 0;
        if (taxType === 'exclusive') {
            discountValue = sellingPrice - discountAmount;
        } else {
            discountValue = inclusive_price - discountAmount;
        }
        price = discountValue + (tax / 100) * discountValue;

    } else if (discountPercentage > 0 && tax > 0) {
        var discountValue = 0;
        var taxValue = 0;
        if (taxType === 'exclusive') {
            discountValue = (sellingPrice * (discountPercentage / 100));
            taxValue = sellingPrice - discountValue;
        } else {
            discountValue = (inclusive_price * (discountPercentage / 100));
            taxValue = inclusive_price - discountValue;
        }
        price = taxValue + (tax / 100) * taxValue;
    } else if (discountAmount > 0) {
        price = sellingPrice - discountAmount;
    } else if (discountPercentage > 0) {
        price = sellingPrice - (sellingPrice * (discountPercentage / 100));
    } else if (tax > 0) {
        if (taxType === 'exclusive') {
            price = sellingPrice + (sellingPrice * tax / 100);
        } else {
            price = inclusive_price + (inclusive_price / 100) * tax;
        }
    } else {
        price = sellingPrice;
    }
    return price;
}

PosnicPro.customersearch = {
    viewCustomerViewItem: function (id, openerImage, quote) {
        const modal = $('#view_item_details');
        const request = Symbol();
        modal.data('item-load',request);
        const content = modal.find('.loader-customer-search-view > div').prop('hidden', true);
        modal.find('.loadingSpinner').remove();
        modal.find('.search-branch-name,.search-branch-address,.search-branch-no,.search-branch-mobile,.search-branch-email').empty();
        modal.modal('show');
        function failed() {
            if (modal.data('item-load') !== request) return;
            modal.find('.loadingSpinner').remove();
            modal.modal('hide');
            PosnicPro.alert('error',PosnicPro.i18n.t('lang_something_went_wrong_please_try_again','Something went wrong. Please try again.'));
        }
        $('#item_view_discriptions,#item_view_discription').html('');
        var loader = $(".loader-customer-search-view");
        $("<div class='loadingSpinner'></div>").appendTo(loader);
        PosnicPro.get('items/' + id, function (response) {
            if (modal.data('item-load') !== request) return;
            if (response.type === 'success') {
                loader.find(".loadingSpinner:first").remove();
                const data = response.data;
                $('.show-branch-list').empty();
                $.each(data.branch_access || [], function (_, val) {
                    const branch = val.branch_id?.$oid || val.branch_id;
                    if (!branch || !val.branch_name) return;
                    $('<button type="button" class="btn btn-primary-rgba">').text(val.branch_name)
                        .on('click', () => PosnicPro.customersearch.getBranchDetails(branch))
                        .appendTo('.show-branch-list');
                });
                $('#customer_item_name').text(data.name);
                const samePrice = quote && ['selling_price','discount_amount','discount_percentage','tax','tax_type']
                    .every(key=>String(data[key] || '') === String(quote[key] || ''));
                const price = catalogPrice(samePrice ? quote : data);
                const sellingPrice = Number(data.selling_price);
                $('.hide-total-customer-search').show();
                if (sellingPrice.toFixed(catalogMoney?.currencyDigits ?? 2) === price.toFixed(catalogMoney?.currencyDigits ?? 2)) {
                    $('.hide-total-customer-search').hide();
                }
                const currency = catalogCurrency();
                $('.current-currency').text(currency);
                $('#item_view_sellingprice').number(sellingPrice, catalogMoney?.currencyDigits ?? 2);
                $('#item_view_sellingprice_discount').number(price, catalogMoney?.currencyDigits ?? 2);
                if (data.track_inventory === false || Number(data.available_quantity) > 0) {
                    $('#available_stock_display').show();
                    $('#no_stock_display').hide();
                } else {
                    $('#no_stock_display').show();
                    $('#available_stock_display').hide();
                }
                var image_path = (data.image !== "item.svg") ? data.image : 'static/images/default/item.svg';
                $('.customer_image_view').attr('src', image_path);
                $('#item_view_category').text(data.category_name);
                $('#item_view_discription').text(data.description || '');
                const description = !!String(data.description || '').trim();
                const branches = !!$('.show-branch-list button').length;
                content.prop('hidden', false);
                $('#catalog-secondary').prop('hidden',!description && !branches);
                $('#description-tab-line').parent().prop('hidden',!description);
                $('#guide-tab-line').parent().prop('hidden',!branches);
                $(description ? '#description-tab-line' : '#guide-tab-line').tab('show');
                var htmlView = $('#item_view_discription').text();
                $('#item_view_discriptions').text(htmlView);

                const photo = document.getElementById('catalog-photo');
                const choices = $('#catalog-photos').empty();
                const sources = (data.multi_image || []).map(entry => entry.name || entry).filter(url => typeof url === 'string');
                if (!sources.length) sources.push(image_path || openerImage || 'static/images/default/item.svg');
                photo.onerror = () => { photo.onerror = null; photo.src = openerImage || 'static/images/default/item.svg'; };
                photo.src = sources[0];
                if (sources.length > 1) sources.forEach((url,index) => {
                    const label = PosnicPro.i18n.t('lang_image','Image') + ' ' + (index + 1);
                    const choice = $('<button type="button">').attr({'aria-label':label,'aria-pressed':index === 0})
                        .on('click',()=>{
                            photo.src = url;
                            choices.children().attr('aria-pressed','false');
                            choice.attr('aria-pressed','true');
                        }).appendTo(choices);
                    $('<img alt="" width="40" height="40">').attr('src',url).appendTo(choice);
                });
            } else failed();
        }, failed);
    },
    getBranchDetails: function (id) {
        const modal = $('#view_item_details');
        const request = Symbol();
        modal.data('branch-load', request);
        const loader = $('.loader-branch-search-view');
        loader.find('.loadingSpinner').remove();
        loader.find('span').empty();
        $('<div class="loadingSpinner"></div>').appendTo(loader);
        function finish(response) {
            if (modal.data('branch-load') !== request) return;
            loader.find('.loadingSpinner').remove();
            if (response?.type !== 'success') {
                PosnicPro.alert('error',PosnicPro.i18n.t('lang_unavailable','Unavailable'));
                return;
            }
            const data = response.data;
            $('.search-branch-no').text(data.branch_no || '');
            $('.search-branch-name').text(data.branch_name || '');
            $('.search-branch-address').text(data.store_address || '');
            $('.search-branch-mobile').text(data.store_telephone || '');
            $('.search-branch-email').text(data.store_email || '');
        }
        PosnicPro.get('branches/' + id,finish,()=>finish(null));
    }
};
$(document).ready(function () {
    if (typeof PosnicPro.themeManager !== 'undefined') {
        PosnicPro.themeManager.init();
        window.addEventListener('storage', function (e) {
            if (e.key === 'posnic_theme_settings') {
                PosnicPro.themeManager.init();
            }
        });
    }
});

$(function () {
    const form = document.getElementById('catalog-form');
    const field = document.getElementById('catalog-query');
    const low = document.getElementById('catalog-low');
    const high = document.getElementById('catalog-high');
    const list = document.getElementById('list-item');
    const status = document.getElementById('catalog-status');
    const t = (key, fallback) => PosnicPro.i18n.t(key, fallback);
    let timer, generation = 0, current = 1, opener;
    const fallbackImage = 'static/images/default/item.svg';
    const choices = document.getElementById('catalog-options');
    let selectedId = '', matches = [], active = -1;
    function dismiss() {
        active = -1;
        choices.hidden = true;
        field.removeAttribute('aria-activedescendant');
        field.setAttribute('aria-expanded','false');
    }
    function highlight(index) {
        if (!matches.length) return;
        active = (index + matches.length) % matches.length;
        choices.hidden = false;
        field.setAttribute('aria-expanded','true');
        Array.from(choices.children).forEach((node,i)=>node.setAttribute('aria-selected',String(i===active)));
        const currentOption = choices.children[active];
        field.setAttribute('aria-activedescendant',currentOption.id);
        currentOption.scrollIntoView({block:'nearest'});
    }
    function choose(index) {
        const match = matches[index];
        if (!match) return;
        field.value = match.item_name;
        selectedId = match._id;
        field.focus();
        load();
    }
    function suggest(result) {
        if (selectedId || document.activeElement !== field || !field.value.trim()) return;
        matches = result.list.slice(0,5);
        choices.replaceChildren(...matches.map((item,i)=>{
            const option = document.createElement('div');
            option.id = 'catalog-option-'+i;
            option.setAttribute('role','option');

            $('<span dir="auto">').text(item.item_name).appendTo(option);
            if (item.itemid) $('<small dir="ltr">').text(item.itemid).appendTo(option);
            $('<bdi>').text([catalogCurrency(),catalogPrice(item).toFixed(catalogMoney?.currencyDigits ?? 2)].join(' ')).appendTo(option);
            option.onpointermove = e=>{
                if (e.pointerType === 'mouse' && active !== i) highlight(i);
            };
            option.onmousedown = e=>e.preventDefault();
            option.onclick = ()=>choose(i);
            return option;
        }));
        if (matches.length) highlight(0);
    }
    $(document).on('pointerdown focusin',e=>{
        if (!document.getElementById('catalogue-search').contains(e.target)) dismiss();
    });

    function card(item) {
        const button = document.createElement('button');
        button.type = 'button';
        const image = document.createElement('img');
        image.alt = '';
        image.loading = 'lazy';
        image.onerror = () => { image.onerror = null; image.src = fallbackImage; };
        image.src = item.image && item.image !== 'item.svg' ? item.image : fallbackImage;
        button.append(image);
        if (item.category_name) $('<small>').text(item.category_name).appendTo(button);
        $('<strong dir="auto">').text(item.item_name).appendTo(button);
        const symbol = catalogCurrency();
        const money = value => (symbol ? symbol + ' ' : '') + Number(value).toFixed(catalogMoney?.currencyDigits ?? 2);
        const amount = catalogPrice(item);
        const price = document.createElement('bdi');
        if (amount < item.selling_price) $('<del>').text(money(item.selling_price)).appendTo(price);
        price.append(money(amount));
        button.append(price);
        button.onclick = () => {
            opener = button;
            PosnicPro.customersearch.viewCustomerViewItem(item._id,image.src,item);
        };
        return button;
    }
    $('#view_item_details').on('hidden.bs.modal', () => {
        $('#view_item_details').removeData('item-load branch-load');
        if (opener?.isConnected) opener.focus();
        else field.focus();
    });
    function load(page = 1, focusFirst = false) {
        clearTimeout(timer);
        dismiss(); matches = [];
        const id = ++generation;
        if (!form.reportValidity()) return;
        const data = {page,limit:52,display_prices:true,includeCurrency:!catalogMoney,search:field.value.trim(),item_id:selectedId,filter:$('#filter_customer_search').val(),
            starting_price:low.value,ending_price:high.value};
        $('#catalog-clear').prop('hidden',!(data.search || low.value || high.value || data.filter !== 'new'));
        $('#catalog-retry,.catalog-pager').prop('hidden',true);
        list.setAttribute('aria-busy','true');
        list.replaceChildren();
        $('#view_customersearch_total').text('');
        status.textContent = t('lang_loading_3','Loading…');
        const failed = error => {
            if (generation !== id) return;
            list.removeAttribute('aria-busy');
            if (error?.status === 403) {
                form.hidden = true;
                $('#catalog-clear').prop('hidden',true);
                status.textContent = t('lang_you_are_unauthorized','You are Unauthorized');
                return;
            }
            status.textContent = t('lang_something_went_wrong_please_try_again','Something went wrong. Please try again.');
            $('#catalog-retry').prop('hidden',false);
        };
        PosnicPro.get({url:'items/itemSearchTable',data}, response => {
            if (generation !== id) return;
            const result = response.data;
            if (response.type !== 'success' || !Array.isArray(result?.list)) return failed();
            if (result.money) catalogMoney = result.money;
            current = Number(result.current_page);
            const pages = Number(result.total_pages);
            list.replaceChildren(...result.list.map(card));
            list.removeAttribute('aria-busy');
            $('#view_customersearch_total').text(result.total);
            status.textContent = result.list.length ? '' : t('lang_no_matches','No matches.');
            $('.catalog-pager').prop('hidden',pages <= 1);
            $('#view_customersearch_page_total').text(current + ' / ' + pages);
            $('.previous').prop('disabled',current <= 1);
            $('.next').prop('disabled',current >= pages);
            if (!focusFirst) suggest(result);
            if (focusFirst) (list.firstElementChild || field).focus();
        },failed);
    }
    $('#price-toggle').on('click',function () {
        const range = document.getElementById('catalog-range');
        range.hidden = !range.hidden;
        this.setAttribute('aria-expanded',String(!range.hidden));
        if (!range.hidden) low.focus();
    });
    $(low).add(high).on('input',function () {
        high.min = low.value || '0';
    });
    $('#catalog-form').on('submit',e=>{e.preventDefault();load(1,true);});
    $(field).on('input',e=>{
        clearTimeout(timer);
        dismiss(); matches = []; selectedId = '';
        generation++;
        if (!e.originalEvent?.isComposing) timer = setTimeout(()=>load(),160);
    }).on('keydown',e=>{
        if (e.originalEvent?.isComposing) return;
        if (!choices.hidden && ['Enter','Escape','ArrowDown','ArrowUp'].includes(e.key)) {
            e.preventDefault();
            if (e.key === 'Enter') choose(active);
            else if (e.key === 'Escape') dismiss();
            else highlight(active + (e.key === 'ArrowDown' ? 1 : -1));
            return;
        }
        if (e.key === 'ArrowDown') {e.preventDefault();list.firstElementChild?.focus();}
    });
    $(list).on('keydown','button',function (e) {
        if (e.key === 'Escape') { field.focus(); return; }
        if (!['ArrowDown','ArrowUp','ArrowLeft','ArrowRight'].includes(e.key)) return;
        e.preventDefault();
        const columns = getComputedStyle(list).gridTemplateColumns.split(' ').length;
        const inline = getComputedStyle(list).direction === 'rtl' ? -1 : 1;
        const step = {ArrowDown:columns,ArrowUp:-columns,ArrowLeft:-inline,ArrowRight:inline}[e.key];
        const index = Array.from(list.children).indexOf(this) + step;
        if (index < 0) field.focus();
        else list.children[index]?.focus();
    });
    $('#filter_customer_search').on('change',()=>load());
    $('#catalog-retry').on('click',()=>load(1,true));
    $('#catalog-clear').on('click',()=>{form.reset();selectedId='';high.min='0';field.focus();load();});
    $('.next').on('click',()=>load(current+1,true));
    $('.previous').on('click',()=>load(current-1,true));
    // Preserve the cached restriction before loading. The API checks the current account too.
    Promise.resolve().then(()=>db.customerPlan.get('1')).catch(()=>null).then(plan=>{
        if (plan?.read === false) {
            form.hidden = true;
            status.textContent = t('lang_you_are_unauthorized','You are Unauthorized');
        } else load();
    });
});
