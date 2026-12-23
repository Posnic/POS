// Selected suggestions, ordinary searches and paging share the same branch-scoped list.
function catalogueCurrency() {
    return String(PosnicPro.local.get('currencySign') || '').trim();
}
function catalogueText(value) {
    return $('<span>').text(value == null ? '' : String(value)).html();
}
// Keep the existing catalogue tax/discount conventions in one place.
function cataloguePrice(item) {
    const selling = Number(item.selling_price) || 0;
    const rate = Number(item.tax) || 0;
    const amount = Number(item.discount_amount) || 0;
    const percent = Number(item.discount_percentage) || 0;
    const included = rate > 0 && item.tax_type !== 'exclusive';
    if (included && amount <= 0 && percent <= 0) return selling;
    const base = included ? selling - Number((selling * rate / (100 + rate)).toFixed(2)) : selling;
    const cut = amount > 0 ? amount : percent > 0 ? base * percent / 100 : 0;
    const discounted = base - cut;
    return rate > 0 ? discounted + rate / 100 * discounted : discounted;
}
PosnicPro.customersearch = {
    selectedItem: '',
    revision: 0,
    productListFunction: function () {
        var version = ++PosnicPro.customersearch.revision;
        var loader = $(".loader-customer-search");
        $("<div class='loadingSpinner'></div>").appendTo(loader);
        var range = $('#range-slider').val();
        var fields = range.split(';');
        var perpage = $('#view_customersearch_page_total').html();
        var filter_value = $('#filter_customer_search').val();

        var data = {
            item_id: this.selectedItem,
            search: $('#sales_new_item_name').val().trim(),
            page: perpage,
            limit: "52",
            filter: filter_value,
            starting_price: (typeof fields[0] === 'undefined' || fields[0] === '') ? 0 : fields[0],
            ending_price: (typeof fields[1] === 'undefined' || fields[1] === '') ? 500000 : fields[1]
        };
        var params = {
            url: 'items/itemSearchTable',
            data: data
        };
        PosnicPro.get(params, function (response) {
            loader.find(".loadingSpinner:first").remove();
            if (version !== PosnicPro.customersearch.revision) return;
            if (response.type === 'success') {
                var currencySign = catalogueText(catalogueCurrency());
                $('.previous').prop('disabled', response.data.current_page <= 1);
                $('.next').prop('disabled', response.data.current_page >= response.data.total_pages);
                var getItemdata = response.data.list;
                $('#view_customersearch_total').html(response.data.total);
                $('#view_customersearch_total_pages').val(response.data.total_pages);
                $('#view_customersearch_page_total').html(response.data.current_page);
                $('#view_customersearch_page_perpage_total').html(response.data.per_page);

                if (getItemdata && getItemdata.length > 0) {
                    var app = '';

                    for (var i = 0; i < getItemdata.length; i++) {

                        var list_item_name = catalogueText(getItemdata[i]['item_name']);
                        var image_path = (getItemdata[i]['image'] !== "item.svg") ? getItemdata[i]['image'] : 'static/images/default/item.svg';

                        const sellingPrice = Number(getItemdata[i].selling_price) || 0;
                        const price = cataloguePrice(getItemdata[i]);
                        var sellingPriceList = '<strike class="text_light_cl"><sub><span class="text_light_cl">' + currencySign + '&nbsp;</span><span class="number text_light_cl">' + sellingPrice.toFixed(2) + '</span></sub></strike></span>';
                        if (sellingPrice.toFixed(2) === price.toFixed(2)) {
                            sellingPriceList = '<span style="display:none;"></span>';
                        }

                        app = app + '<div class="col-lg-6 col-xl-3">' +
                                '<div class="product-bar m-b-30">' +
                                '<div class="product-head">' +
                                '<a href="javascript:void(0);" id="' + getItemdata[i]['_id'] + '" onclick="return PosnicPro.customersearch.viewCustomerViewItem(this.id);"><img loading="lazy" decoding="async" src="' + image_path + '" class="img-fluid" alt="product"></a>' +
                                '</div>' +
                                '<div class="product-body py-3">' +
                                '<div class="row align-items-center">' +
                                '<div class="col-12">' +
                                '<div class="d-inline-block">' +
                                '<span class="text-uppercase font-12 f-w-6">' + catalogueText(getItemdata[i]['category_name']) + '</span>' +
                                '</div>' +
                                '</div>' +
                                '</div>' +
                                '<div class="row align-items-center">' +
                                '<div class="col-12">' +
                                '<h6 class="mt-1 mb-3">' + list_item_name + '</h6>' +
                                '</div>' +
                                '</div>' +
                                '<div class="row align-items-center">' +
                                '<div class="col-6">' +
                                '<div class="text-left">' +
                                '<h5 class="f-w-7 mb-0">' + sellingPriceList + '<h5 class="f-w-7 mb-0"><sup class="font-14 text_dark_cl">' + currencySign + '</sup><span class="discount_total text_dark_cl number">' + price.toFixed(2) + '</span></h5>' +
                                '</div>' +
                                '</div>' +
                                '<div class="col-6">' +
                                '<div class="text-right">' +
                                '<button type="button" class="btn btn-primary-rgba font-18" id="' + getItemdata[i]['_id'] + '" onclick="return PosnicPro.customersearch.viewCustomerViewItem(this.id);" aria-label="View details" data-t-aria-label="lang_view_details"><i class="fa fa-eye"></i></button>' +
                                '</div>' +
                                '</div>' +
                                '</div>' +
                                '</div>' +
                                '</div>' +
                                '</div>';

                    }
                    $('#list-item').html(app);
                } else {
                    app = "<div class='row'></div><div class='row'></div><div class='col-lg-12 col-xl-12 text-center text-dark'><p><lang class='lang_there_are_no_items_available'>There are no items available ...!!!</lang></p></div>";
                    $('#list-item').html(app);
                }
                $('span.number').number(true, 2);
            } else {
                PosnicPro.alert(response.type, response.message);
            }
            return false;
        }, function (xhr) {
            loader.find(".loadingSpinner:first").remove();
            if (version !== PosnicPro.customersearch.revision) return;
            var response = jQuery.parseJSON(xhr.responseText);
            PosnicPro.alert(response.type, response.message);
        });
    },
    viewCustomerViewItem: function (id) {
        $('#view_item_details').modal('show');
        $('#item_view_discriptions,#item_view_discription').html('');
        var loader = $(".loader-customer-search-view");
        $("<div class='loadingSpinner'></div>").appendTo(loader);
        PosnicPro.get('items/' + id, function (response) {
            if (response.type === 'success') {
                loader.find(".loadingSpinner:first").remove();
                data = response.data;
                $('.show-branch-list').html('');
                $.each(data.branch_access, function (key, val) {
                    var html = '<a href="javascript:void(0)" id="' + val.branch_id.$oid + '" class="btn btn-primary-rgba font-17" onclick="PosnicPro.customersearch.getBranchDetails(this.id);">' + val.branch_name + '</a>';
                    $('.show-branch-list').append(html);
                });
                $('#customer_item_name').text(data.name);
                const sellingPrice = Number(data.selling_price) || 0;
                const price = cataloguePrice(data);
                $('.hide-total-customer-search').show();
                if (sellingPrice.toFixed(2) === price.toFixed(2)) {
                    $('.hide-total-customer-search').hide();
                }
                $('.current-currency').text(catalogueCurrency());
                $('#item_view_sellingprice').number(sellingPrice, 2);
                $('#item_view_sellingprice_discount').number(price, 2);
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
                $.each(data.multi_image, function (key, val) {

                    var image_path = val.name;
                    var image_effect_for = '<div class="product-preview">' +
                            '<img loading="lazy" decoding="async" src="' + image_path + '" class="img-fluid" style="height:270px" alt="Product">' +
                            '</div>';
                    $('#item_display_preview_for').append(image_effect_for);
                    var image_effect_nav = '<div class="product-preview">' +
                            '<img loading="lazy" decoding="async" src="' + image_path + '" class="img-fluid" style="height:30px;width:75px" alt="Product">' +
                            '</div>';
                    $('#item_display_preview_nav').append(image_effect_nav);

                });
                if (data.multi_image.length === 0) {
                    var image_path = 'static/images/default/item.svg';
                    var image_effect_for = '<div class="product-preview">' +
                            '<img loading="lazy" decoding="async" src="' + image_path + '" class="img-fluid" style="height:270px" alt="Product">' +
                            '</div>';
                    $('#item_display_preview_for').append(image_effect_for);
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
                $('.search-branch-address').html(data.store_address);
                $('.search-branch-mobile').text(data.store_telephone);
                $('.search-branch-email').html(data.store_email);
                loader.find(".loadingSpinner:first").remove();
            } else {
                PosnicPro.alert(response.type, response.message);
            }
        }, function (xhr) {
            var response = jQuery.parseJSON(xhr.responseText);
            PosnicPro.alert(response.type, response.message);
        });
    },
    nextPage: function () {
        var page = Number($('#view_customersearch_page_total').text());
        if (page >= Number($('#view_customersearch_total_pages').val())) return;
        $('#view_customersearch_page_total').text(page + 1);
        this.productListFunction();
    },
    previousPage: function () {
        var page = Number($('#view_customersearch_page_total').text());
        if (page <= 1) return;
        $('#view_customersearch_page_total').text(page - 1);
        this.productListFunction();
    }
};
$(function () {
    const field = $('#sales_new_item_name');
    const catalogue = PosnicPro.customersearch;
    let timer;
    function refresh() {
        clearTimeout(timer);
        $('#view_customersearch_page_total').text('1');
        catalogue.productListFunction();
    }
    field.closest('form').on('submit', function (event) {
        event.preventDefault();
        refresh();
    });
    field.on('input', function () {
        catalogue.selectedItem = '';
        catalogue.revision++;
        clearTimeout(timer);
        timer = setTimeout(refresh, field.val() ? 250 : 0);
    });
    $('#clear-catalogue').on('click', function () {
        field.val('').trigger('input').focus();
    });
    $('#sales_new_item_name').autocomplete({
        deferRequestBy: 120,
        lookup: function (query, done) {
            var result = {};
            var suggestions = [];
            let params = {
                url: 'items/getCustomerSearchItemsAjaxList',
                data: { query: query }
            };
            PosnicPro.get(params, function (response) {
                if (field.val() !== query) return;
                $.each(response.suggestions, function (_, dataItem) {
                    suggestions.push({"value": dataItem.item_name, "data": dataItem});
                });
                result["suggestions"] = suggestions;
                done(result);
            }, function (xhr) {
                var response = jQuery.parseJSON(xhr.responseText);
                PosnicPro.alert(response.type, response.message);
            });
        },
        onSelect: function (suggestion) {
            catalogue.selectedItem = suggestion.data.item_id;
            field.val(suggestion.value).focus();
            refresh();
        },
        autoSelectFirst: true,
        formatResult: function (suggestion, currentValue) {
            var data = suggestion.data.image;
            const currency = catalogueText(catalogueCurrency());
            const sellingPrice = Number(suggestion.data.selling_price) || 0;
            const price = cataloguePrice(suggestion.data);
            var final_price = '<span class="suggestion-price pull-right">' + currency + '&nbsp;' + price.toFixed(2) + '</span>';
            var del_price = '<div class="pull-right font-12" style="margin-top:-20px;"><del>' + currency + '&nbsp;' + sellingPrice.toFixed(2) + '</del></div>';

            if (sellingPrice.toFixed(2) === price.toFixed(2)) {
                del_price = '<span style="display:none;"></span>';
            }

            var action = '' + final_price + '' +
                    '' + del_price + '';
            var image_path = (data !== "item.svg") ? data : 'static/images/default/item.svg';
            return '<img loading="lazy" decoding="async" src="' + image_path + '" height="40" width="40" style="border-radius: 25%;" /> ' +
                    '<div class="suggestion-name">' +
                    $.Autocomplete.formatResult(suggestion, currentValue) +
                    '</div><span>' + action + '</span>';
        }
    });
});

$('#filter_customer_search').change(function () {
    $('#view_customersearch_page_total').html('1');
    PosnicPro.customersearch.productListFunction();
});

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
    $("#range-slider").ionRangeSlider({
        type: "double",
        skin: "flat",
        grid: true,
        min: 0,
        max: 1000000,
        from: 0,
        to: 500000,
        prefix: catalogueText(catalogueCurrency()),
        onStart: function () {
            $('#view_customersearch_page_total').html('1');
            PosnicPro.customersearch.productListFunction();
        },
        onFinish: function () {
            $('#view_customersearch_page_total').html('1');
            PosnicPro.customersearch.productListFunction();
        }
    });
});
