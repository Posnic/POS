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
