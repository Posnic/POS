// Translate when the display or picker opens, using the signed-in shop's wording.
export function displayLabels(t){
    return [t('lang_display_basket','Your basket'),t('lang_item','Item'),t('lang_qty','Qty'),
        t('lang_price_title','Price'),t('lang_amount','Amount'),t('lang_display_due','Total due'),
        t('lang_sale_empty','Sale order empty'),t('lang_loading_3','Loading…'),
        t('lang_submission_saved','Order saved'),t('lang_display_offline','Display disconnected'),
        t('lang_display_wait','Please check the total with your cashier.'),
        t('lang_lines','Lines'),t('lang_display_latest','Last change'),t('lang_total','Total')];
}

export function pickerLabels(t){
    return {
        move:t('lang_move','Move'),
        seller_unassign:t('lang_seller_unassign','Leave unassigned'),
        seller_me:t('lang_seller_me','Me'),
        seller_scheduled:t('lang_seller_scheduled','Scheduled'),
        seller_required:t('lang_seller_required','Seller required · Cashier stays signed in.'),
        seller_optional:t('lang_seller_optional','Cashier stays signed in.'),
        seller_short_query:t('lang_seller_short_query','Name, code or badge')
    };
}

export function badgeLabels(t){
    return {
        scan_badge_barcode:t('lang_scan_badge_barcode','Scan a barcode or seller badge'),
        scan_badge_item:t('lang_scan_badge_item','Scan an item or seller badge, or type an item name')
    };
}

export function holdLabels(t){
    return {
        empty:t('lang_hold_empty','No parked sales.'),
        load_failed:t('lang_hold_load_failed','Unable to load parked sales. Try Refresh.'),
        reserve:t('lang_hold_reserve','Reserve stock now. No payment will be taken. Resume from Parked.'),
        saved:t('lang_hold_saved','Sale held'),
        unpaid:t('lang_hold_unpaid','No payment taken'),
        retry:t('lang_hold_retry','Retry same hold'),
        unknown:t('lang_hold_unknown','Hold status unknown. Retry this hold before starting another sale.')
    };
}
