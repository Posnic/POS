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

export function splitLabels(t) {
    return {
        title:t('lang_payment_details_2', 'Payment details'),
        other:t('lang_modern_other_methods', 'Other payment methods'),
        cash:t('lang_modern_cash_instead', 'Use cash instead'),
        invalid:t('lang_modern_invalid_method', 'Check the amount for {method}.'),
        excess:t('lang_modern_reduce_payments', 'Reduce payments by {amount}.'),
        note:t('lang_modern_record_only', 'Enter payments already taken. This screen won’t charge a card.'),
        confirm:t('lang_modern_confirm_payments', 'Confirm payments')
    };
}

export function customerLabels(t) {
    return {
        save:t('lang_save_title','Save'),
        saving:t('lang_saving','Saving…'),
        shared:t('lang_allow_shared_phone_number','Allow shared phone number'),
        find:t('lang_find_an_existing_customer','Find an existing customer'),
        uncertain:t('lang_modern_customer_unconfirmed','Save not confirmed. Look up the customer before trying again.'),
        now:t('lang_modern_customer_saved_now','The customer is saved immediately and stays on file even if you cancel the sale.')
    };
}
