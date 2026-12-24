export function pickerLabels(t){
    return {
        choose_seller:t('lang_choose_seller','Choose salesperson'),
        seller_query:t('lang_seller_query','Name, code or badge'),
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
