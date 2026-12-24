let catalogMoney;
function catalogCurrency() {
    return catalogMoney?.currencySymbol || PosnicPro.local.get('currencySign') || '';
}
function catalogPrice(data) {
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
        price = data.selling_price;
    }
    return price;
}

PosnicPro.customersearch = {
    viewCustomerViewItem: function (id) {
        $('#view_item_details').modal('show');
        $('#item_view_discriptions,#item_view_discription').html('');
        var loader = $(".loader-customer-search-view");
        $("<div class='loadingSpinner'></div>").appendTo(loader);
        PosnicPro.get('items/' + id, function (response) {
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
                const price = catalogPrice(data);
                const sellingPrice = Number(data.selling_price);
                $('.hide-total-customer-search').show();
                if (sellingPrice.toFixed(catalogMoney?.currencyDigits ?? 2) === price.toFixed(catalogMoney?.currencyDigits ?? 2)) {
                    $('.hide-total-customer-search').hide();
                }
                const currency = catalogCurrency();
                $('.current-currency').text(currency);
                $('#item_view_sellingprice').number(sellingPrice, catalogMoney?.currencyDigits ?? 2);
                $('#item_view_sellingprice_discount').number(price, catalogMoney?.currencyDigits ?? 2);
                if (data.available_quantity !== 0) {
                    $('#available_stock_display').show();
                    $('#no_stock_display').hide();
                } else {
                    $('#no_stock_display').show();
                    $('#available_stock_display').hide();
                }
                var image_path = (data.image !== "item.svg") ? data.image : 'static/images/default/item.svg';
                $('.customer_image_view').attr('src', image_path);
                $('#item_view_category').text(data.category_name);
                $('#item_view_discription').text(data.description);
                var htmlView = $('#item_view_discription').text();
                $('#item_view_discriptions').text(htmlView);

                //preview for image
                var myobjFor = document.getElementById("item_display_preview_for");
                myobjFor.remove();
                var newDivFor = document.createElement("div");
                newDivFor.id = "item_display_preview_for";
                newDivFor.className = 'product-slider-box product-box-for';
                var elementFor = document.getElementById("item_display_preview_for_parent");
                elementFor.appendChild(newDivFor);

                //preview for image
                var myobjNav = document.getElementById("item_display_preview_nav");
                myobjNav.remove();
                var newDivNav = document.createElement("div");
                newDivNav.id = "item_display_preview_nav";
                newDivNav.className = 'product-slider-box product-box-nav';
                var elementNav = document.getElementById("item_display_preview_nav_parent");
                elementNav.appendChild(newDivNav);

                $('#item_display_preview_for,#item_display_preview_nav').html('');
                const images = data.multi_image?.length ? data.multi_image : [{name: image_path}];
                for (const image of images) {
                    for (const target of ['for','nav']) {
                        const preview = $('<div class="product-preview">').appendTo('#item_display_preview_' + target);
                        $('<img alt="" class="img-fluid">').attr('src',image.name || 'static/images/default/item.svg')
                            .css({height:target === 'for' ? 270 : 40, objectFit:'contain'}).appendTo(preview);
                    }
                }
                $('.product-box-for').slick({
                    slidesToShow: 1,
                    slidesToScroll: 1,
                    arrows: false,
                    fade: true,
                    centerMode: true,
                    draggable: false,
                    asNavFor: '.product-box-nav',
                    focusOnChange: true,
                    autoplay: false,
                });
                $('.product-box-nav').slick({
                    slidesToShow: 4,
                    slidesToScroll: 1,
                    asNavFor: '.product-box-for',
                    dots: false,
                    arrows: false,
                    centerMode: true,
                    draggable: false,
                    focusOnSelect: true,
                    autoplay: false,
                    autoplaySpeed: 3000,
                    responsive: [
                        {
                            breakpoint: 768,
                            settings: {
                                slidesToShow: 3
                            }
                        },
                        {
                            breakpoint: 480,
                            settings: {
                                slidesToShow: 2
                            }
                        }
                    ]
                });
            } else {
                PosnicPro.alert(response.type, response.message);
            }
        }, function (xhr) {
            var response = jQuery.parseJSON(xhr.responseText);
            PosnicPro.alert(response.type, response.message);
        });
    },
    getBranchDetails: function (id) {
        var loader = $(".loader-branch-search-view");
        $("<div class='loadingSpinner'></div>").appendTo(loader);
        PosnicPro.get('branches/' + id, function (response) {
            if (response.type === 'success') {
                var data = response.data;
                $('.search-branch-no').html(data.branch_no);
                $('.search-branch-name').html(data.branch_name);
                $('.search-branch-address').text(data.store_address);
                $('.search-branch-mobile').text(data.store_telephone);
                $('.search-branch-email').text(data.store_email);
                loader.find(".loadingSpinner:first").remove();
            } else {
                PosnicPro.alert(response.type, response.message);
            }
        }, function (xhr) {
            var response = jQuery.parseJSON(xhr.responseText);
            PosnicPro.alert(response.type, response.message);
        });
    },
};
$(document).ready(function () {
    db.customerPlan.get('1').then(function (data) {
        if(data.read ===  false) {
            swal({
                title: PosnicPro.i18n.t('lang_you_are_unauthorized', 'You are Unauthorized'),
                showCancelButton: true,
                confirmButtonClass: 'btn btn-outline-primary',
                cancelButtonClass: 'btn btn-outline-danger m-l-10',
                confirmButtonText: 'Yes',
                cancelButtonText: 'No'
            }).then(function () {
          }, function () {});
        }
    }).catch(function () {
    });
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
    const field = document.getElementById('sales_new_item_name');
    const low = document.getElementById('catalog-low');
    const high = document.getElementById('catalog-high');
    const list = document.getElementById('list-item');
    const status = document.getElementById('catalog-status');
    const t = (key, fallback) => PosnicPro.i18n.t(key, fallback);
    let timer, generation = 0, current = 1, opener;
    const fallbackImage = 'static/images/default/item.svg';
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
            PosnicPro.customersearch.viewCustomerViewItem(item._id);
        };
        return button;
    }
    $('#view_item_details').on('hidden.bs.modal', () => {
        if (opener?.isConnected) opener.focus();
        else field.focus();
    });
    function load(page = 1, focusFirst = false) {
        clearTimeout(timer);
        const id = ++generation;
        if (!form.reportValidity()) return;
        const data = {page,limit:52,includeCurrency:!catalogMoney,query:field.value.trim(),filter:$('#filter_customer_search').val(),
            starting_price:low.value,ending_price:high.value};
        $('#catalog-clear').prop('hidden',!(data.query || low.value || high.value || data.filter !== 'new'));
        $('#catalog-retry,.catalog-pager').prop('hidden',true);
        list.setAttribute('aria-busy','true');
        list.replaceChildren();
        $('#view_customersearch_total').text('');
        status.textContent = t('lang_loading_3','Loading…');
        const failed = () => {
            if (generation !== id) return;
            list.removeAttribute('aria-busy');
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
        generation++;
        if (!e.originalEvent?.isComposing) timer = setTimeout(()=>load(),160);
    }).on('keydown',e=>{
        if (e.isComposing) return;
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
    $('#catalog-clear').on('click',()=>{form.reset();high.min='0';field.focus();load();});
    $('.next').on('click',()=>load(current+1,true));
    $('.previous').on('click',()=>load(current-1,true));
    load();
});
