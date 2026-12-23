// Stable preference IDs stay independent of the translated display name.
export function layoutLabels(t) {
    return {
        name:t('lang_sale_layout','Sale layout'),
        choices:[
            ['grid',t('lang_touch_layout','Touch')],
            ['keyboard',t('lang_keyboard_sales','Keyboard sales')],
            ['modern',t('lang_modern_layout','Modern')]
        ],
        lastChange:t('lang_last_change','Last change')
    };
}

export function cartLabels(t) {
    return {
        title:t('lang_modern_cart', 'Cart'),
        view:t('lang_modern_view_cart', 'View cart')
    };
}

export function cashLabels(t) {
    return {
        payment:t('lang_modern_cash_payment', 'Cash payment'),
        due:t('lang_modern_cash_due', 'Cash due'),
        confirm:t('lang_modern_confirm_cash', 'Confirm cash'),
        denominations:t('lang_denominations', 'Count denominations')
    };
}
