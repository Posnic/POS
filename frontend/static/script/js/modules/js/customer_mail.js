PosnicPro.customermail = {

    renderBarcode: function (saleId) {
        const canvas = document.getElementById('canvasTarget');
        if (!canvas) return;
        canvas.hidden = true;
        const value = String(saleId ?? '');
        if (!value || value.length > 256) return;
        try {
            // Leave room for Code 128 switches and quiet zones. The plugin draws
            // from the top left and doesn't resize the default 300 x 150 canvas.
            canvas.width = 200 + value.length * 44;
            canvas.height = 72;
            if (!PosnicPro.printBarcode(value)) return;
            const context = canvas.getContext('2d');
            // The painted white background includes both quiet zones. Trim only
            // transparent columns, retaining the encoded bars at native scale.
            const row = context.getImageData(0, 0, canvas.width, 1).data;
            let width = canvas.width;
            while (width && !row[width * 4 - 1]) width--;
            if (!width || width === canvas.width) return;
            const barcode = context.getImageData(0, 0, width, canvas.height);
            canvas.width = width;
            context.putImageData(barcode, 0, 0);
            // The legacy renderer calls jQuery.show() while hidden, leaving
            // an inline display override that prevents block auto margins.
            canvas.style.removeProperty('display');
            canvas.hidden = false;
        } catch {
            // The bill number remains available even when canvas is unavailable.
            canvas.hidden = true;
        }
    },

    customerMailPrint: function () {
        // Links are URL-encoded at creation. Decode once before the HTTP client encodes the query.
        const ids = new URLSearchParams(window.location.search).getAll('id');
        const id = ids.length === 1 && ids[0];
        function unavailable() {
            $('#receipt-progress').prop('hidden', true);
            $('#receipt-error').prop('hidden', false);
        }
        $('#receipt-error button').on('click', function () { window.location.reload(); });
        if (!id) return unavailable();
        let params = {
            url: 'sales/getCustomerPrint',
            data: {customer_id: id}
        };
        PosnicPro.get(params, function (response) {
            if (response.type === 'success' && Array.isArray(response.data?.items) && response.data.items.length) {

                let data = response.data;
                const digits = Number.isInteger(data.currencyDigits) && data.currencyDigits >= 0 &&
                    data.currencyDigits <= 4 ? data.currencyDigits : 2;
                const escape = value => $('<span>').text(value ?? '').html();
                let image_path = (data.branch_image !== "store.png") ? data.branch_image : 'static/images/default/' + data.branch_image;
                if (image_path) $('.branch_image').one('load', function () { this.hidden = false; }).attr('src', image_path);
                $("#getCustomerMailId").val(id);
                $(".branch-name").text(data.branch_name ?? '');
                $(".branch-email").text(data.branch_email ?? '');
                $(".branch-phone").text(data.branch_phone ?? '');
                $(".branch-address").text(data.branch_address ?? '');
                $('.sales_id').text(data.sales_id ?? '');
                $('.customer_date_view').text(data.date ?? '');
                $('.customer_time_view').text(data.time ?? '');
                $('.customer_payment_mode_view').text(data.payment_mode ?? '');
                $('.customer_name_view').text(data.customer_name ?? '');
                $('.customer_phone_view').text(data.customer_phone ?? '');
                $('.customer_email_view').text(data.customer_email ?? '');
                $('.customer_address_view').text(data.customer_address ?? '');
                PosnicPro.customermail.renderBarcode(data.sales_id);

                let discount = '--';
                if (data.discount > 0) {
                    discount = (data.discount).toFixed(digits);
                } else {
                    $('#customer_discount_view').hide();
                }
                $('.customer_discount_view').text([data.branch_currency, discount].join(' '));

                $('.customer_subtotal_view').html(escape(data.branch_currency) + '&nbsp;' + '' + data.sales_sub_total.toFixed(digits));
                $('.customer_total_view').html(escape(data.branch_currency) + '&nbsp;' + '' + data.total_amount.toFixed(digits));
                $('.customer_Credits_view').html(escape(data.branch_currency) + '&nbsp;' + '' + data.partial_balance.toFixed(digits));
                $('.customer_BalanceDue_view').html(escape(data.branch_currency) + '&nbsp;' + '' + data.payment_pending.toFixed(digits));
                $('.customer_PaymentStatus_view').text(data.payment_status ?? '');

                (typeof (data.payment_status) === "undefined" || data.payment_status === null || data.payment_status === 'Paid') ?
                        $('.customer_PaymentStatus_view').addClass('badge badge-success-inverse') :
                        $('.customer_PaymentStatus_view').addClass('badge badge-warning-inverse');
                (data.partial_check === "true") ? $('.partial-check-hide').show() : $('.partial-check-hide').hide();
                data.items = Array.isArray(data.items) ? data.items : [];
                let length = data.items.length;
                $('#customer_item_list tbody, #tax_details_customerprint').empty();
                var taxText = [];
                var taxCgstText = [];
                var qtyTotal = 0;
                var igst = 0;
                var cgst = 0;
                var itemTotalTax = 0;
                var itemPrintTaxDetails = [];
                for (var i = 0; i < length; i++) {
                    data.items[i].tax_fields = Array.isArray(data.items[i].tax_fields) ? data.items[i].tax_fields : [];
                    ['tax', 'igst_tax', 'cgst_tax', 'item_price', 'item_quantity', 'item_discount', 'item_discount_percentage'].forEach(function (key) {
                        data.items[i][key] = Number(data.items[i][key]) || 0;
                    });
                    if (data.items[i].tax !== 0) {
                        tax = data.items[i].tax;
                        taxText.push(tax + '% &nbsp;');
                        taxCgstText.push(tax / 2 + '% &nbsp;');
                    }
                    igst += data.items[i].igst_tax;
                    cgst += data.items[i].cgst_tax;
                    let tax_type = data.items[i].tax_type;
                    let price;
                    if (tax_type === 'exclusive') {
                        price = data.items[i].item_price;
                    } else {
                        price = data.items[i].item_price / ((data.items[i].tax / 100) + 1);
                    }
                    qtyTotal += parseFloat(data.items[i].item_quantity);
                    let rowHTMLLine = ' <tr> ' +
                            '<td class="text-left">' + escape(data.items[i].item_name) + '</td>' +
                            '<td class="text-center">' + data.items[i].item_quantity + '</td>' +
                            '<td class="text-right">' + escape(data.branch_currency) + '&nbsp;' + (price * data.items[i].item_quantity).toFixed(digits) + ' </td>' +
                            '</tr>';
                    $('#customer_item_list tbody').append(rowHTMLLine);

                    var discountVal = (data.items[i].item_discount > 0) ? data.items[i].item_discount : data.items[i].item_discount_percentage;
                    var discountSign = (data.items[i].item_discount > 0) ? data.branch_currency : '%';
                    if (discountSign === '%') {
                        var priceAmount = (((price.toFixed(digits)) * data.items[i].item_quantity) - (((price.toFixed(digits)) * data.items[i].item_quantity) * (discountVal / 100)));
                    } else {
                        var priceAmount = (((price.toFixed(digits)) * data.items[i].item_quantity) - (discountVal * data.items[i].item_quantity));
                    }

                    if (data.items[i].tax_fields.length > 0) {
                        var taxItemLength = data.items[i].tax_fields.length;
                        for (var z = 0; z < taxItemLength; z++) {
                            var taxItem = data.items[i].tax_fields[z];
                            var taxAmount = (priceAmount / 100) * taxItem.tax_value;
                            itemTotalTax += taxAmount;
                            itemPrintTaxDetails.push({
                                "tax_id": taxItem.tax_id && (taxItem.tax_id.$oid || taxItem.tax_id),
                                "tax_name": taxItem.tax_name,
                                "tax_value": taxAmount
                            });
                        }
                    } else if (data.items[i].tax_fields.length === 0 && data.items[i].tax > 0) {
                        var taxAmount = (priceAmount / 100) * data.items[i].tax;
                        itemTotalTax += taxAmount;
                        itemPrintTaxDetails.push({
                            "tax_id": data.items[i].tax,
                            "tax_name": data.items[i].tax,
                            "tax_value": taxAmount
                        });
                    }
                }

                var taxPrintItemData = PosnicPro.nestedTaxCalculation(itemPrintTaxDetails);
                $(taxPrintItemData).each(function (key, val) {
                    if (val.amount > 0) {
                        var rowHTMLTaxLine = '<p>' +
                                '<span class="lbl" style="display:none;">' + escape(val.tax_id) + '</span>' +
                                '<span class="lbl">' + escape(val.tax_name) + '</span>' +
                                '<span class="amt">' + escape(data.branch_currency) + '&nbsp;<span class="number">' + (val.amount).toFixed(digits) + '</span></span>' +
                                '</p>';
                        $('#tax_details_customerprint').append(rowHTMLTaxLine);
                    }
                });

                $('.customer_itemlength_view').html(length);
                $('.customer_itemqty_view').html(qtyTotal);

                $('.customer_tax_print_hide').hide();
                $('#customer_tax_print_hide').hide();

                /* Indian gst calculation */
                if (data.gst === 'enable') {
                    $('.heading-tax-name').hide();
                    $('.customer_indian-gstr').show();
                    if (parseFloat(igst) > 0) {
                        $('.customer_hide-show-igst').show();
                        $('.customer_hide-show-scgst').hide();
                        $('.customer_gst-text-value').html(PosnicPro.removeDuplicates(taxText));
                        $('.print_igst_tax_view').html(escape(data.branch_currency) + '&nbsp;<span class="number">' + igst.toFixed(digits) + '</span>');
                    } else if (parseFloat(cgst) > 0) {
                        $('.customer_hide-show-scgst').show();
                        $('.customer_hide-show-igst').hide();
                        $('.customer_cgst-text-value').html(PosnicPro.removeDuplicates(taxCgstText));
                        $('.print_csgst_tax_view').html(escape(data.branch_currency) + '&nbsp;<span class="number">' + cgst.toFixed(digits) + '</span>');
                    } else {
                        $('.customer_indian-gstr').hide();
                    }
                } else {
                    $('.customer_indian-gstr').hide();
                    $('#customer_tax_print_hide').show();
                    $('.customer_tax_print_hide').show();
                }
                var tax = '--';
                if (data.tax !== 0 && data.tax !== '') {
                    tax = (data.tax).toFixed(digits);
                } else {
                    $('.customer_indian-gstr,.customer_tax_print_hide,#customer_tax_value').hide();
                }
                $('.customer_tax_value').html(escape(data.branch_currency) + '&nbsp;' + '' + tax);

                let roundOffValue = data.round_off;
                let sign = roundOffValue >= 0 ? '+' : '-';
                $('#customer_roundoff_view').hide();
                if (roundOffValue !== 0) {
                    $('#customer_roundoff_view').show();
                    $('.customer_roundoff_view').html(escape(data.branch_currency) + '<span class="number">' + roundOffValue.toFixed(digits));
                }

                $('#receipt-progress').prop('hidden', true);
                $('.receipt').prop('hidden', false);
                $('#downloadPDF').prop('disabled', false);
            } else unavailable();
        }, unavailable);
        return false;
    }
};

$(document).ready(function () {
    PosnicPro.customermail.customerMailPrint();
});

$("#downloadPDF").click(async function () {
    if (this.disabled || document.querySelector('.receipt').hidden) return;
    this.disabled = true;
    $('#pdf-error').prop('hidden', true);
    try {
        const {jsPDF} = window.jspdf;

        const receiptElement = document.getElementById("receipt");

        // Higher render scale = sharper output. Factor in the device pixel ratio so
        // it stays crisp on hi-dpi screens; floor at 3 and cap at 4 to keep memory
        // and file size reasonable.
        const scale = Math.min(4, Math.max(3, (window.devicePixelRatio || 1) * 2));

        // Use the full paper layout in the cloned document, without resizing
        // the cashier's preview. Split long rolls between whole item rows
        // before allocating a bitmap. Only the last page carries totals.
        const pageWidth = 80;
        const margin = 4;
        const contentWidth = pageWidth - 2 * margin;
        const maxHeight = 2360;
        const itemCount = receiptElement.querySelectorAll('tbody tr').length;
        let start = 0;
        let pdf;
        do {
            let next = itemCount;
            const canvas = await html2canvas(receiptElement, {
                scale,
                useCORS: true,
                backgroundColor: "#ffffff",
                windowWidth: 1024,
                logging: false,
                onclone(doc, copy) {
                    const table = copy.querySelector('#customer_item_list');
                    const rows = [...table.querySelectorAll('tbody tr')];
                    if (rows.length !== itemCount) throw Error('Receipt changed');
                    if (start) {
                        copy.querySelector('.header').remove();
                        copy.querySelector('hr').remove();
                        for (const row of rows.slice(0, start)) row.remove();
                    }
                    if (copy.getBoundingClientRect().height <= maxHeight) return;

                    // Keep the bill number and column headings on every page.
                    // Leave at least one item with the payment summary.
                    while (table.nextElementSibling) table.nextElementSibling.remove();
                    const limit = copy.getBoundingClientRect().top + maxHeight - 16;
                    next = start;
                    while (next < itemCount - 1 && rows[next].getBoundingClientRect().bottom <= limit) next++;
                    if (next === start) throw Error('Receipt item exceeds page capacity');
                    for (const row of rows.slice(next)) row.remove();
                    if (copy.getBoundingClientRect().height > maxHeight) throw Error('Receipt page too tall');
                }
            });
            const contentHeight = canvas.height * contentWidth / canvas.width;
            const footerHeight = start || next < itemCount ? 5 : 0;
            const pageHeight = contentHeight + 2 * margin + footerHeight;
            const orientation = pageHeight < pageWidth ? "landscape" : "portrait";
            const format = [pageWidth, pageHeight];
            if (!pdf) pdf = new jsPDF({unit: "mm", orientation, format, compress: true});
            else pdf.addPage(format, orientation);
            pdf.addImage(canvas, "PNG", margin, margin, contentWidth, contentHeight, undefined, "FAST");
            canvas.width = canvas.height = 0;
            start = next;
        } while (start < itemCount);
        const pages = pdf.getNumberOfPages();
        if (pages > 1) {
            pdf.setFontSize(9);
            pdf.setTextColor(55);
            for (let page = 1; page <= pages; page++) {
                pdf.setPage(page);
                pdf.text(page + ' / ' + pages, pageWidth / 2, pdf.internal.pageSize.getHeight() - margin,
                    { align: 'center' });
            }
        }
        let saleId = $('.sales_id').text();
        await pdf.save(saleId + ".pdf", {returnPromise: true});
    } catch {
        $('#pdf-error').prop('hidden', false);
    } finally {
        this.disabled = false;
    }
});
