/*
 * Credit & Reminders (khata) - admin screen (a tab in Settings).
 *
 * Sets the shop's credit rules (a default credit limit, credit terms) and how it
 * reminds customers to pay. Reminders go out through the shop's own messaging
 * providers (SMS or WhatsApp). Unverified currencies require review.
 */
PosnicPro.credit = {
  esc: function (s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (m) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m];
    });
  },
  num: function (v, d) {
    var n = parseFloat(v);
    return isFinite(n) ? n : d;
  },
  sign: function () {
    return PosnicPro.local.get('currencySign') || '';
  },

  load: function () {
    var request = {};
    PosnicPro.credit.request = request;
    PosnicPro.credit.outlet = null;
    PosnicPro.credit.saved = null;
    $('#credit_default_limit,#credit_reminder_min_due').val('').prop('disabled', true);
    $('#credit_policy_notice').empty().prop('hidden', true);
    $('#credit_save').prop('disabled', true);
    PosnicPro.get('credit/settings', function (res) {
      if (PosnicPro.credit.request !== request) return;
      if (res && res.type === 'success') PosnicPro.credit.render(res.data || {});
    });
    PosnicPro.credit.loadOutstanding();
  },

  render: function (c) {
    c = c || {};
    $('#credit_default_limit').val(c.default_credit_limit != null ? c.default_credit_limit : 0);
    $('#credit_terms_days').val(c.credit_terms_days != null ? c.credit_terms_days : 0);
    $('#credit_reminder_enabled').prop('checked', c.reminder_enabled === true || c.reminder_enabled === 'true');
    $('#credit_reminder_channel').val(c.reminder_channel || 'sms');
    $('#credit_reminder_template').val(c.reminder_template || '');
    $('#credit_reminder_min_due').val(c.reminder_min_due != null ? c.reminder_min_due : 0);
    var outlet = c.current_outlet;
    var review = !!c.policy_review;
    this.outlet = outlet;
    this.review = review;
    var amounts = $('#credit_default_limit,#credit_reminder_min_due');
    amounts.prop('required', true).prop('disabled', !outlet).attr('step', outlet ? Math.pow(10, -outlet.digits).toFixed(outlet.digits) : 'any');
    $('.credit-currency-label').text(outlet ? outlet.code : '—');
    $('#credit_save').prop('disabled', !outlet);
    var notice = $('#credit_policy_notice').empty().prop('hidden', !review && !!outlet);
    if (review || !outlet) {
      var t = PosnicPro.i18n.t.bind(PosnicPro.i18n);
      notice.text(outlet ? t('lang_credit_rules_replace', 'Enter both amounts in the current currency. Previous amounts have not been converted.') :
        t('lang_credit_policy_review', 'Credit paused. Ask the owner to review the outlet currency in Credit rules.'));
      if (review) {
        $('<div>').text((c.currencyCode || t('lang_unavailable', 'Unavailable')) + ' · ' +
          t('lang_credit_default_limit', 'Credit default limit') + ' ' + c.default_credit_limit + ' · ' +
          t('lang_credit_reminder_min_due', 'Credit reminder min due') + ' ' + c.reminder_min_due).appendTo(notice);
        amounts.val('');
      }
    }
    this.saved = review || !outlet ? null : JSON.stringify(this.collect());
  },

  collect: function () {
    return {
      reviewed_outlet: this.outlet,
      replace_policy: this.review,
      default_credit_limit: $('#credit_default_limit').val(),
      credit_terms_days: PosnicPro.credit.num($('#credit_terms_days').val(), 0),
      reminder_enabled: $('#credit_reminder_enabled').is(':checked'),
      reminder_channel: $('#credit_reminder_channel').val() || 'sms',
      reminder_template: $('#credit_reminder_template').val() || '',
      reminder_min_due: $('#credit_reminder_min_due').val(),
    };
  },

  save: function () {
    if (!this.outlet) return;
    for (var input of $('#credit_default_limit,#credit_reminder_min_due').get()) {
      if (!input.reportValidity()) return;
    }
    var request = this.request;
    var payload = JSON.stringify(this.collect());
    PosnicPro.put({ url: 'credit/settings', data: payload }, function (res) {
      if (request !== PosnicPro.credit.request) return;
      PosnicPro.alert((res && res.type) || 'error', (res && res.message) || 'Could not save');
      if (res && res.type === 'success' && payload === JSON.stringify(PosnicPro.credit.collect())) PosnicPro.credit.render(res.data || {});
    });
  },

  loadOutstanding: function () {
    var bulk = $('#credit_remind_all,#credit_remind_test').prop('hidden', true);
    $('#credit_outstanding_body').empty();
    $('#credit_outstanding_total').text('—');
    var request = {};
    PosnicPro.credit.outstandingRequest = request;
    PosnicPro.get('credit/outstanding', function (res) {
      if (request !== PosnicPro.credit.outstandingRequest) return;
      if (!res || !Array.isArray(res.data)) {
        $('#credit_outstanding_total').text(PosnicPro.i18n.t('lang_unavailable', 'Unavailable'));
        return;
      }
      var rows = res.data;
      if (rows.some(function (row) { return !row.currencyReview && row.due != null && row.canRemind === true; })) bulk.prop('hidden', false);
      var sign = PosnicPro.credit.sign();
      var body = $('#credit_outstanding_body').empty();
      if (!rows.length) {
        body.append('<tr><td colspan="4" class="text-center text-muted py-3"><lang class="lang_no_outstanding_customers">No outstanding customers.</lang></td></tr>');
        $('#credit_outstanding_total').text('0');
        return;
      }
      var total = 0;
      var esc = PosnicPro.credit.esc;
      var remind = esc(PosnicPro.i18n.t('lang_payment_reminder', 'Payment Reminder'));
      var readOnly = esc(PosnicPro.i18n.t('lang_read_only', 'Read only'));
      var review = esc(PosnicPro.i18n.t('lang_check_debt_currency', 'Check currency'));
      var incomplete = false;
      var digits = 2;
      var html = rows.map(function (r) {
        var amount = review;
        if (r.currencyReview || r.due == null) incomplete = true;
        else {
          digits = r.currencyDigits == null ? 2 : r.currencyDigits;
          sign = r.currencyCode || sign;
          total += Number(r.due);
          amount = '<bdi>' + esc(sign) + ' ' + Number(r.due).toFixed(digits) + '</bdi>';
        }
        return '<tr>' +
          '<td><bdi>' + esc(r.name) + '</bdi></td>' +
          '<td><bdi dir="ltr">' + esc(r.phone || '') + '</bdi></td>' +
          '<td class="text-right text-danger">' + amount + '</td>' +
          '<td class="text-center">' + (!r.currencyReview && r.due != null && r.canRemind === true
            ? '<button type="button" class="btn btn-sm btn-outline-primary credit-remind-one" data-id="' + esc(r.customer_id) + '">' + remind + '</button>'
            : readOnly) + '</td>' +
          '</tr>';
      });
      body.append(html.join(''));
      $('#credit_outstanding_total').text(incomplete ? review : sign + ' ' + total.toFixed(digits));
    });
  },

  remindOne: function (customerId) {
    PosnicPro.post({ url: 'credit/reminder/' + customerId, data: JSON.stringify({}) }, function (res) {
      PosnicPro.alert((res && res.type) || 'error', (res && res.message) || 'Could not remind');
    });
  },

  remindAll: function (dryRun) {
    if (!this.saved || this.saved !== JSON.stringify(this.collect())) {
      PosnicPro.alert('error', PosnicPro.i18n.t('lang_credit_rules_save_first', 'Save credit rules before running reminders.'));
      $('#credit_save').trigger('focus');
      return;
    }
    if (!dryRun && !window.confirm('Send a payment reminder to every outstanding customer now?')) return;
    PosnicPro.post({ url: 'credit/run-reminders', data: JSON.stringify({ dryRun: !!dryRun, reviewed_outlet: this.outlet }) }, function (res) {
      if (!res || res.type !== 'success') {
        PosnicPro.alert((res && res.type) || 'error', (res && res.message) || 'Run failed');
        return;
      }
      var d = res.data || {};
      PosnicPro.alert(
        'success',
        (dryRun ? PosnicPro.i18n.t('lang_dry_run', 'Dry run: ') : PosnicPro.i18n.t('lang_reminders', 'Reminders: ')) + (d.sent || 0) + ' sent, ' + (d.failed || 0) + ' failed, ' + (d.skipped || 0) + ' skipped'
      );
    });
  },
};

$(document).on('click', '#credit_save', function () {
  PosnicPro.credit.save();
});
$(document).on('click', '.credit-remind-one', function () {
  PosnicPro.credit.remindOne($(this).data('id'));
});
$(document).on('click', '#credit_remind_all', function () {
  PosnicPro.credit.remindAll(false);
});
$(document).on('click', '#credit_remind_test', function () {
  PosnicPro.credit.remindAll(true);
});
