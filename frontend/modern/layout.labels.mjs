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
