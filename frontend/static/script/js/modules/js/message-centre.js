/* One entry point for existing messaging workflows. No sample state or sends. */
PosnicPro.messageCentre = {
  mount: function () {
    if (!$("#messaging_body").length) return;
    // The legacy Connection pane can still be active after enabling Messaging.
    // Its controls move into the provider pane. Restore that pane on every entry.
    $("#msg-sub-providers")
      .addClass("show active")
      .siblings(".tab-pane")
      .removeClass("show active");
    $("#messagingmodule_subnav a").each(function () {
      var active = this.hash === "#msg-sub-providers";
      $(this).toggleClass("active", active).attr("aria-selected", String(active));
    });
    if ($("#message_centre").length) return;
    $("#messagingmodule_subnav").closest(".core-subnav-col").hide();
    $("#msg-sub-providers")
      .closest(".col-lg-9")
      .removeClass("col-lg-9")
      .addClass("col-12");
    $("#v-pills-messagingmodule").addClass("message-module");
    var body = $("#messaging_body"),
      cards = body.children(".card"),
      sms = cards.eq(0),
      wa = cards.eq(1);
    body.prepend(
      '<section id="message_centre"><p class="text-muted"><lang class="lang_receipts_reminders_and_customer_messages">Receipts, reminders and customer messages.</lang></p>' +
        '<div class="message-navigation mb-3" role="tablist" aria-label="Messaging sections" data-t-aria-label="lang_messaging_sections">' +
        [
          ["connection", "settings", "Connections"],
          ["campaigns", "send", "Send to customers"],
          ["automatic", "repeat", "Automatic messages"],
          ["reports", "bar-chart-2", "Reports"],
          ["history", "clock", "Message history"],
        ]
          .map(function (t) {
            return (
              '<button type="button" class="message-nav-item" role="tab" data-message-tab="' +
              t[0] +
              '" aria-pressed="false" aria-selected="false" aria-controls="message_' +
              t[0] +
              '" id="message_tab_' +
              t[0] +
              '"><i class="feather icon-' +
              t[1] +
              ' mr-2" aria-hidden="true"></i>' +
              t[2] +
              "</button>"
            );
          })
          .join("") +
        '</div><div id="message_connection"></div><div id="message_automatic" hidden></div><div id="message_campaigns" hidden></div><div id="message_history" hidden></div><div id="message_reports" hidden></div></section>',
    );
    $("#message_connection").html(
      '<h5><lang class="lang_choose_how_your_shop_sends_messages">Choose how your shop sends messages</lang></h5><p class="text-muted"><lang class="lang_set_up_each_service_once_then_choose_when">Set up each service once, then choose when to use it.</lang></p><div class="message-channel-nav" role="group" aria-label="Message services" data-t-aria-label="lang_message_services"><button type="button" data-message-channel="whatsapp" aria-pressed="true"><lang class="lang_whatsapp">WhatsApp</lang></button><button type="button" data-message-channel="sms" aria-pressed="false"><lang class="lang_sms">SMS</lang></button><button type="button" data-message-channel="email" aria-pressed="false"><lang class="lang_email_title">Email</lang></button></div><div id="message_whatsapp"></div><div id="message_sms" hidden></div><div id="message_email" hidden></div>',
    );
    wa.appendTo("#message_whatsapp");
    sms.appendTo("#message_sms");
    $("#email_smtp_host").closest(".card").appendTo("#message_email");
    $("#message_email").append(
      '<button type="button" class="btn btn-primary" id="message_email_save"><lang class="lang_save_email_settings">Save email settings</lang></button><p id="message_email_result" role="status"></p>',
    );
    $("#message_reports").html(
      '<div class="message-section-heading"><div><h5><lang class="lang_reports_delivered_to_you">Reports delivered to you</lang></h5><p class="text-muted"><lang class="lang_receive_reports_email_whatsapp_sms">Receive sales, profit or stock summaries by email, WhatsApp or SMS.</lang></p></div><button type="button" class="btn btn-primary" id="message_report_add"><lang class="lang_add_report">Add report</lang></button></div><div id="message_report_editor" hidden></div><div id="message_report_list"></div><details class="mt-4"><summary>Previous email report settings</summary><p class="text-muted">Your previous settings are kept here. Check these before enabling another report to avoid duplicate emails.</p><div id="message_previous_reports"></div></details>',
    );
    $("#msg-sub-email").children().appendTo("#message_previous_reports");
    $("#message_centre > div[id]").each(function () {
      $(this).attr({
        role: "tabpanel",
        "aria-labelledby": "message_tab_" + this.id.replace("message_", ""),
      });
    });
    $("#messaging_wa_save")
      .parent()
      .addClass("message-connection-actions")
      .before(
        '<p id="messaging_wa_readiness" class="message-readiness" role="status"></p>',
      )
      .after(
        '<p id="messaging_test_result" class="message-test-result" role="status"></p>',
      );
    $("#messaging_wa_test_phone")
      .attr("aria-label", "Test phone number with country code")
      .attr("type", "tel")
      .attr("placeholder", "+919008427482")
      .removeAttr("data-t-placeholder")
      .attr("aria-describedby", "messaging_wa_readiness");
    $("#messaging_wa_test_phone")
      .closest(".input-group")
      .addClass("message-test-group")
      .removeAttr("style");
    $("#messaging_wa_mode")
      .hide()
      .before(
        '<div class="message-choices">' +
          '<button type="button" class="btn btn-outline-primary" data-wa-mode="cloud" aria-pressed="false"><i class="feather icon-cloud mr-2" aria-hidden="true"></i>WhatsApp API</button>' +
          '<button type="button" class="btn btn-outline-primary" data-wa-mode="web" aria-pressed="false"><i class="feather icon-smartphone mr-2" aria-hidden="true"></i>Scan with your phone</button></div>',
      );
    $("#messaging_wa_mode").parent().removeClass("col-md-6").addClass("col-12");
    $("#messaging_wa_web > p").text(
      PosnicPro.i18n.t(
        "lang_keep_the_linked_whatsapp_account_available",
        "Keep the linked WhatsApp account available to send messages.",
      ),
    );
    $("#messaging_wa_host").closest(".col-md-6").hide();
    $("#messaging_wa_device").closest(".col-md-6").hide();
    $("#whatsapp-connection > .card").appendTo("#messaging_wa_web");
    $("#whatsapp_device_id").closest(".col-md-6").hide();
    $("#message_automatic").attr("aria-label", "Automatic message settings");
    $('a[href="#msg-sub-whatsapp"]').hide();
    $("#whatsapp_connect_btn").show();
    $("#messaging_wa_web").prepend(
      '<p class="small text-muted">Open WhatsApp → Linked devices → Link a device. The QR code appears below.</p>',
    );
    // Keep existing campaign IDs/handlers and data. Marketing remains a shortcut.
    $("#mkt-sub-campaigns > .card").appendTo("#message_campaigns");
    $("#mkt-sub-campaigns").append(
      '<button type="button" class="btn btn-primary" data-open-message-campaigns><i class="feather icon-send mr-2" aria-hidden="true"></i>Open campaigns</button>',
    );
    $("#message_automatic").html(
      '<div class="card"><div class="card-body"><h5><lang class="lang_messages_after_a_sale">Messages after a sale</lang></h5><div id="message_receipt_option"></div>' +
        '<hr><div class="d-flex flex-wrap align-items-center justify-content-between"><div><h6><lang class="lang_customer_credit_reminders">Customer credit reminders</lang></h6><p class="text-muted"><lang class="lang_manage_balances_reminder_text_and_sending">Manage balances, reminder text and sending.</lang></p></div><button type="button" class="btn btn-outline-primary" data-message-config="credit"><lang class="lang_set_up_reminders">Set up reminders</lang></button></div>' +
        '<hr><div class="d-flex flex-wrap align-items-center justify-content-between"><div><h6><lang class="lang_cashback_and_reward_codes">Cashback and reward codes</lang></h6><p class="text-muted"><lang class="lang_use_your_existing_cashback_rules_and_messa">Use your existing cashback rules and message settings.</lang></p></div><button type="button" class="btn btn-outline-primary" data-message-config="cashback"><lang class="lang_set_up_cashback">Set up cashback</lang></button></div>' +
        '<hr><div id="message_customer_options"></div></div></div>',
    );
    $("#whatsapp_receipt")
      .closest(".custom-control")
      .appendTo("#message_receipt_option");
    $("#message_receipt_option label").text(
      PosnicPro.i18n.t(
        "lang_offer_whatsapp_receipt_after_a_sale",
        "Offer WhatsApp receipt after a sale",
      ),
    );
    $("#message_receipt_option").prepend(
      '<div class="custom-control custom-switch mb-2"><input type="checkbox" class="custom-control-input" id="whatsapp_auto_receipt" disabled aria-describedby="wa_auto_help">' +
      '<label class="custom-control-label" for="whatsapp_auto_receipt"><lang class="lang_automatically_send_whatsapp_receipts_after">Automatically send WhatsApp receipts after payment</lang></label>' +
      '<small class="d-block text-muted" id="wa_auto_help">Select a customer with a phone number including + and country code. New paid sales only. Walk-ins and shared numbers are skipped. Linked phones send a PDF. WhatsApp API sends a bill link. Only enable for customers who agree to receive receipts.</small></div>',
    );
    $("#message_automatic").append(
      '<section id="message_templates" aria-label="WhatsApp Message Templates" data-t-aria-label="lang_whatsapp_message_templates"></section>',
    );
    $("#whatsapp-template > .card").appendTo("#message_templates");
    $("#message_templates").insertAfter("#message_automatic > .card:first");
    $("#message_receipt_option").append(
      '<p class="small text-muted">The default Sales Receipt message accompanies the PDF or download link. You can edit it for one sale before sending.</p>' +
      '<button type="button" class="btn btn-link p-0" id="manage_receipt_templates"><lang class="lang_manage_whatsapp_templates">Manage WhatsApp templates</lang></button>',
    );
    $("#manage_receipt_templates").on("click", function () {
      $("#message_templates button").first().trigger("focus");
    });
    var connection = $("#whatsapp_status_badge").closest(".card");
    connection.addClass("message-phone-status");
    connection.children(".card-header").hide();
    var statusBody = connection.children(".card-body");
    statusBody.prepend(
      '<div class="message-status-row"><div><h6><lang class="lang_linked_phone">Linked phone</lang></h6><div id="message_phone_badge"></div></div><div class="message-status-actions"></div></div>',
    );
    $("#whatsapp_status_badge").appendTo("#message_phone_badge");
    $(
      "#whatsapp_refresh_status, #whatsapp_connect_btn, #whatsapp_disconnect_btn",
    ).appendTo(".message-status-actions");
    statusBody.children(".row").first().hide();
    $("#whatsapp_disconnect_btn")
      .removeClass("btn-danger")
      .addClass("btn-outline-secondary");
    var first = [
      "connection",
      "campaigns",
      "automatic",
      "reports",
      "history",
    ].filter(function (tab) {
      var allowed = PosnicPro.messageCentre.canOpen(tab);
      $("[data-message-tab=" + tab + "]").toggle(allowed);
      return allowed;
    })[0];
    if (first) PosnicPro.messageCentre.show(first);
  },

  loadCustomerOptions: function () {
    if (!PosnicPro.messaging.can("manage_settings")) return;
    var box = $("#message_customer_options");
    if (box.children().length) return; // Do not overwrite unsaved edits on tab changes.
    PosnicPro.get("messaging/customer-options", function (response) {
      if (!response || response.type !== "success" || !response.data.birthday) return;
      var data = response.data, birthday = data.birthday || {};
      box.html('<h6><lang class="lang_birthday_whatsapp_greetings">Birthday WhatsApp greetings</lang></h6><p class="text-muted">Send once on the customer’s birthday, using the branch time zone. Customers who opted out are excluded. This sending server must be running and WhatsApp connected. Enable this on only one sending installation per branch. Review failures in Message history; uncertain attempts are not automatically retried. Missed days are not sent later; 29 February birthdays are sent on 29 February.</p><label for="birthday_enabled"><input type="checkbox" id="birthday_enabled" data-search-aliases="birthday|automatic WhatsApp greetings"> Enable birthday greetings</label><div class="row"><div class="col-md-4"><label for="birthday_time"><lang class="lang_send_after">Send after</lang></label><input type="time" id="birthday_time" class="form-control"><small id="birthday_timezone"></small></div><div class="col-md-8"><label for="birthday_message"><lang class="lang_message">Message</lang></label><textarea id="birthday_message" maxlength="1000" class="form-control" rows="3"></textarea><small>Use {name} for the customer’s name. WhatsApp API requires an approved template for business-initiated greetings.</small></div></div><button type="button" id="save_birthday_options" class="btn btn-primary mt-3" data-search-aliases="birthday|birthday greetings|automatic WhatsApp"><lang class="lang_save_birthday_settings">Save birthday settings</lang></button><p id="birthday_save_status" role="status" class="mt-2"></p>');
      $('#birthday_enabled').prop('checked', birthday.enabled === true);
      $('#birthday_time').val(birthday.time || '09:00');
      $('#birthday_message').val(birthday.message || 'Happy birthday, {name}! Best wishes from our team.');
      $('#birthday_timezone').text(data.timezone || 'Set the branch time zone first.');
      var history = $('<div class="mt-3"><h6><lang class="lang_recent_birthday_attempts">Recent birthday attempts</lang></h6><p class="text-muted">Accepted means submitted to WhatsApp, not confirmed delivery. Pending or needs review may have been sent; check WhatsApp before retrying manually.</p><ul></ul></div>');
      (data.birthday_recent || []).forEach(function (row) { $('<li>').text([row.birthday_day, row.customer_name, row.status].join(' · ')).appendTo(history.find('ul')); });
      if (!(data.birthday_recent || []).length) history.find('ul').text(PosnicPro.i18n.t('lang_no_birthday_attempts_yet', 'No birthday attempts yet.'));
      box.append(history);
    });
  },
  saveCustomerOptions: function () {
    var data = { birthday: { enabled: $('#birthday_enabled').prop('checked'), time: $('#birthday_time').val(), message: $('#birthday_message').val() } };
    var button = $('#save_birthday_options');
    button.prop('disabled', true);
    PosnicPro.put({url: 'messaging/customer-options', data: JSON.stringify(data)}, function (r) {
      button.prop('disabled', false);
      $('#birthday_save_status').text(r && r.type === 'success' ? 'Saved.' : (r && r.message) || 'Could not save.');
    }, function () { button.prop('disabled', false); $('#birthday_save_status').text(PosnicPro.i18n.t('lang_could_not_save_check_your_permissions_and', 'Could not save. Check your permissions and try again.')); });
  },

  canOpen: function (tab) {
    var action = {
      connection: "manage_settings",
      campaigns: "send_bulk",
      automatic: "manage_automation",
      reports: "manage_reports",
      history: "view_history",
    }[tab];
    return (
      !!action &&
      PosnicPro.messaging.can(action) &&
      (tab !== "campaigns" ||
        ["whatsapp", "sms", "email"].some(function (channel) {
          return PosnicPro.messaging.can("send_" + channel);
        }))
    );
  },

  show: function (tab) {
    if (!PosnicPro.messageCentre.canOpen(tab)) return;
    ["connection", "automatic", "campaigns", "history", "reports"].forEach(
      function (name) {
        $("#message_" + name).prop("hidden", name !== tab);
      },
    );
    $("[data-message-tab]").each(function () {
      var selected = $(this).data("message-tab") === tab;
      $(this).attr({
        "aria-pressed": String(selected),
        "aria-selected": String(selected),
        tabindex: selected ? 0 : -1,
      });
    });
    if (tab === "connection") PosnicPro.whatsapp.init();
    if (tab === "automatic") {
      PosnicPro.whatsapp.loadWhatsAppReceipt();
      PosnicPro.whatsapp.loadTemplates();
      PosnicPro.messageCentre.loadAutomatic();
    }
    if (tab === "campaigns") PosnicPro.campaigns.load();
    if (tab === "reports") PosnicPro.messageCentre.reports();
    if (tab === "history") PosnicPro.messageCentre.history();
  },

  loadAutomatic: function () {
    PosnicPro.messageCentre.loadCustomerOptions();
    ["credit", "cashback"].forEach(function (kind) {
      var button = $('[data-message-config="' + kind + '"]');
      if (!$("#message_toggle_" + kind).length)
        button.before(
          '<div class="custom-control custom-switch mr-3"><input type="checkbox" class="custom-control-input" id="message_toggle_' +
            kind +
            '" data-message-rule="' +
            kind +
            '" disabled><label class="custom-control-label" for="message_toggle_' +
            kind +
            '">WhatsApp messages</label></div>',
        );
      PosnicPro.get(kind + "/settings", function (res) {
        if (!res || res.type !== "success") return;
        var data = res.data || {};
        var enabled =
          kind === "credit"
            ? data.reminder_enabled && data.reminder_channel === "whatsapp"
            : data.enabled && data.deliver_channel === "whatsapp";
        $("#message_toggle_" + kind)
          .prop("checked", !!enabled)
          .prop("disabled", false)
          .data("settings", data);
      });
    });
  },

  history: function () {
    $("#message_history").html('<p role="status">Loading messages…</p>');
    PosnicPro.get(
      "messaging/history",
      function (res) {
        if (!res || res.type !== "success") {
          PosnicPro.messageCentre.historyError();
          return;
        }
        var esc = PosnicPro.messaging.esc,
          states = {
            queued: "Waiting to send",
            sending: "Sending",
            needs_review: "Check delivery",
            accepted: "Accepted by sender",
            failed: "Not sent",
          };
        $("#message_history").html(
          '<div class="card"><div class="card-body"><h5><lang class="lang_recent_messages">Recent messages</lang></h5><p class="text-muted">Your latest 100 SMS and WhatsApp attempts. Accepted means the sending service received the message; delivery is not yet confirmed.</p>' +
            ((res.data || [])
              .map(function (r) {
                return (
                  '<div class="message-history-row"><span><strong>' +
                  esc(r.purpose) +
                  '</strong><br><small class="text-muted">•••• ' +
                  esc(r.recipient_last4) +
                  " · " +
                  esc(new Date(r.created_date).toLocaleString()) +
                  "</small></span><span>" +
                  esc(states[r.status] || r.status) +
                  "</span></div>"
                );
              })
              .join("") ||
              '<p><lang class="lang_no_messages_yet">No messages yet.</lang></p>') +
            "</div></div>",
        );
      },
      function (xhr) {
        PosnicPro.messageCentre.historyError(xhr && xhr.status);
      },
    );
  },

  historyError: function (status) {
    var text =
      status === 404
        ? "Message history is unavailable on this version. Refresh the page to load the latest update, then try again."
        : "We could not load your messages. Check your connection and try again.";
    $("#message_history").html(
      '<div class="card card-body"><p role="alert">' +
        text +
        '</p><div><button type="button" class="btn btn-outline-primary" data-message-history-retry><lang class="lang_retry">Retry</lang></button></div></div>',
    );
  },
};
$(document).on("click", "[data-message-tab]", function () {
  PosnicPro.messageCentre.show($(this).data("message-tab"));
});
$(document).on("click", "[data-wa-mode]", function () {
  $("#messaging_wa_mode").val($(this).data("wa-mode")).trigger("change");
});
$(document).on("change", "[data-message-rule]", function () {
  var input = $(this),
    kind = input.data("message-rule"),
    enabled = input.is(":checked");
  var data = Object.assign({}, input.data("settings") || {});
  if (kind === "cashback" && enabled && !data.enabled) {
    input.prop("checked", false);
    PosnicPro.alert(
      "error",
      PosnicPro.i18n.t(
        "lang_set_up_and_enable_cashback_rules_first",
        "Set up and enable cashback rules first.",
      ),
    );
    return;
  }
  if (kind === "credit") {
    data.reviewed_outlet = data.current_outlet;
    data.reminder_enabled = enabled;
    if (enabled) data.reminder_channel = "whatsapp";
  } else data.deliver_channel = enabled ? "whatsapp" : "none";
  input.prop("disabled", true);
  PosnicPro.put(
    { url: kind + "/settings", data: JSON.stringify(data) },
    function (res) {
      input.prop("disabled", false);
      if (!res || res.type !== "success") input.prop("checked", !enabled);
      else input.data("settings", kind === "credit" && res.data ? res.data : data);
      PosnicPro.alert(
        (res && res.type) || "error",
        (res && res.message) || "Could not save.",
      );
    },
  );
});
$(document).on("click", "[data-open-message-campaigns]", function () {
  $("#v-pills-messagingmodule-tab").tab("show");
  PosnicPro.messaging.load();
  PosnicPro.messageCentre.show("campaigns");
});
$(document).on("click", "[data-message-config]", function () {
  if ($(this).data("message-config") === "credit") {
    $("#v-pills-credit-tab").tab("show");
    PosnicPro.credit.load();
  } else {
    $("#v-pills-marketingmodule-tab").tab("show");
    $('a[href="#mkt-sub-cashback"]').tab("show");
    PosnicPro.cashback.load();
  }
});

$(document).on("keydown", "[data-message-tab]", function (event) {
  var tabs = $("[data-message-tab]"),
    index = tabs.index(this);
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  event.preventDefault();
  index =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? tabs.length - 1
        : (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) %
          tabs.length;
  tabs.eq(index).trigger("click").trigger("focus");
});

$(document).on("click", "[data-message-channel]", function () {
  var channel = $(this).data("message-channel");
  ["whatsapp", "sms", "email"].forEach(function (name) {
    $("#message_" + name).prop("hidden", name !== channel);
  });
  $("[data-message-channel]").attr("aria-pressed", "false");
  $(this).attr("aria-pressed", "true");
});
$(document).on("click", "#message_email_save", function () {
  var button = $(this),
    data = {};
  ["host", "port", "username", "password", "from"].forEach(function (key) {
    data["email_smtp_" + key] = $("#email_smtp_" + key).val() || "";
  });
  data.email_smtp_secure = $("#email_smtp_secure").is(":checked");
  if (PosnicPro.emailProviders)
    Object.assign(data, PosnicPro.emailProviders.values());
  button.prop("disabled", true);
  PosnicPro.put(
    {
      url: PosnicPro.emailProviders
        ? "messaging/email"
        : "setting/updateCommonSettings",
      data: JSON.stringify(data),
    },
    function (res) {
      if (res && res.type === "success" && PosnicPro.emailProviders)
        PosnicPro.emailProviders.load(res.data || {});
      button.prop("disabled", false);
      $("#message_email_result").text(
        res && res.type === "success"
          ? PosnicPro.i18n.t(
              "lang_email_settings_saved",
              "Email settings saved.",
            )
          : (res && res.message) ||
              PosnicPro.i18n.t(
                "lang_could_not_save_email_settings",
                "Could not save email settings.",
              ),
      );
    },
    function (xhr) {
      button.prop("disabled", false);
      $("#message_email_result").text(
        (xhr && xhr.responseJSON && xhr.responseJSON.message) ||
          PosnicPro.i18n.t(
            "lang_desktop_save_failed",
            "Could not save. Please try again.",
          ),
      );
    },
  );
});
PosnicPro.messageCentre.reports = function () {
  $("#message_report_list").html('<p role="status">Loading reports…</p>');
  PosnicPro.get(
    "messaging/reports",
    function (res) {
      if (!res || res.type !== "success") {
        PosnicPro.messageCentre.reportError(res && res.message);
        return;
      }
      PosnicPro.messageCentre.reportRows = res.data || [];
      var esc = PosnicPro.messaging.esc,
        labels = {
          sales: "Sales summary",
          profit: "Profit summary",
          low_stock: "Low stock",
        },
        frequency = {
          daily: "Every day",
          weekly: "Every week",
          monthly: "Every month",
        },
        states = {
          sent: "Accepted by sender; delivery not confirmed",
          failed: "Could not send",
          queued: "Waiting to send",
          needs_review: "Check delivery before restarting",
        };
      $("#message_report_list").html(
        PosnicPro.messageCentre.reportRows
          .map(function (row, i) {
            return (
              '<div class="message-report-row"><div><strong>' +
              esc(labels[row.report]) +
              "</strong><p>" +
              esc(frequency[row.frequency]) +
              " at " +
              esc(String(row.hour).padStart(2, "0")) +
              ":00 (" +
              esc(row.timezone) +
              ") · " +
              esc(
                row.channel === "email"
                  ? PosnicPro.i18n.t("lang_email_title", "Email")
                  : row.channel === "sms"
                    ? PosnicPro.i18n.t("lang_sms", "SMS")
                    : PosnicPro.i18n.t("lang_whatsapp", "WhatsApp"),
              ) +
              " · " +
              esc(row.destination) +
              '</p><small class="text-muted">' +
              (row.enabled
                ? "Next: " + esc(new Date(row.next_run_at).toLocaleString())
                : "Delivery is off") +
              (row.last_status
                ? " · Last result: " +
                  esc(states[row.last_status] || "Check delivery")
                : "") +
              '</small></div><div class="message-status-actions"><button type="button" class="btn btn-outline-secondary" data-report-test="' +
              esc(row._id) +
              '" data-report-index="' +
              i +
              '">Send test</button><button type="button" class="btn btn-outline-primary" data-report-edit="' +
              i +
              '">Edit</button></div></div>'
            );
          })
          .join("") ||
          '<div class="message-empty"><h6><lang class="lang_no_reports_scheduled">No reports scheduled</lang></h6><p><lang class="lang_add_a_report_choose_who_receives_it_and_tu">Add a report, choose who receives it and turn delivery on when you are ready.</lang></p></div>',
      );
    },
    function (xhr) {
      PosnicPro.messageCentre.reportError(
        xhr && xhr.responseJSON && xhr.responseJSON.message,
      );
    },
  );
};
PosnicPro.messageCentre.reportError = function (message) {
  $("#message_report_list").html(
    '<div class="card card-body"><p role="alert"></p><div><button type="button" class="btn btn-outline-primary" data-message-reports-retry><lang class="lang_retry">Retry</lang></button></div></div>',
  );
  $('#message_report_list [role="alert"]').text(
    message || "Could not load reports.",
  );
};
$(document).on("click", "[data-message-reports-retry]", function () {
  PosnicPro.messageCentre.reports();
});
PosnicPro.messageCentre.editReport = function (row) {
  row = row || {};
  var esc = PosnicPro.messaging.esc;
  $("#message_report_editor")
    .prop("hidden", false)
    .html(
      '<form id="message_report_form" class="card card-body"><h5>' +
        (row._id
          ? PosnicPro.i18n.t("lang_edit_report", "Edit report")
          : PosnicPro.i18n.t("lang_add_a_report", "Add a report")) +
        '</h5><div class="message-report-fields"><label>Report<select name="report" class="form-control"><option value="sales" data-t="lang_sales_summary_2">Sales summary</option><option value="profit" data-t="lang_profit_summary">Profit summary</option><option value="low_stock" data-t="lang_low_stock">Low stock</option></select></label><label>How often<select name="frequency" class="form-control"><option value="daily" data-t="lang_daily_day_end">Daily / day-end</option><option value="weekly" data-t="lang_weekly">Weekly</option><option value="monthly" data-t="lang_monthly">Monthly</option></select></label><label>Send by<select name="channel" class="form-control"><option value="email" data-t="lang_email_title">Email</option><option value="whatsapp" data-t="lang_whatsapp">WhatsApp</option><option value="sms" data-t="lang_sms">SMS</option></select></label><label>Send to<input name="destination" class="form-control" required maxlength="254" placeholder="Email address or +country code and phone number"></label><label>Send at<select name="hour" class="form-control">' +
        Array.from({ length: 24 }, function (_, h) {
          return (
            '<option value="' +
            h +
            '">' +
            String(h).padStart(2, "0") +
            ":00</option>"
          );
        }).join("") +
        '</select></label><label>Time zone<input name="timezone" class="form-control" required></label><label id="message_report_weekday">Day of week<select name="weekday" class="form-control">' +
        [
          "Sunday",
          "Monday",
          "Tuesday",
          "Wednesday",
          "Thursday",
          "Friday",
          "Saturday",
        ]
          .map(function (d, i) {
            return '<option value="' + i + '">' + d + "</option>";
          })
          .join("") +
        '</select></label></div><p class="text-muted">Daily sales and profit cover the previous completed day; weekly covers the previous seven days. Monthly reports arrive on the 1st and cover the previous month. Low stock shows current stock. This is not a register-closing report.</p><div class="custom-control custom-switch message-report-enable"><input name="enabled" type="checkbox" class="custom-control-input" id="message_report_enabled"><label class="custom-control-label" for="message_report_enabled"><lang class="lang_send_this_report_automatically">Send this report automatically</lang></label></div><p class="small text-muted"><lang class="lang_whatsapp_must_be_enabled_and_connected_ema">WhatsApp must be enabled and connected. Email uses your saved email settings.</lang></p><p class="small text-muted"><lang class="lang_reports_pdf_delivery">SMS sends a summary with a PDF report link. WhatsApp includes the PDF link; email includes the PDF attachment. Longer SMS messages may cost more. Your provider must allow the message or have an approved template.</lang></p><p id="message_report_result" role="status"></p><div class="message-status-actions"><button type="submit" class="btn btn-primary"><lang class="lang_save_report">Save report</lang></button><button type="button" class="btn btn-outline-secondary" id="message_report_cancel"><lang class="lang_cancel_title">Cancel</lang></button></div></form>',
    );
  var form = $("#message_report_form");
  form.data("id", row._id || "");
  [
    "report",
    "frequency",
    "channel",
    "destination",
    "hour",
    "timezone",
    "weekday",
  ].forEach(function (key) {
    var defaults = {
      report: "sales",
      frequency: "daily",
      channel: "email",
      destination: "",
      hour: 8,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
      weekday: 1,
    };
    form
      .find('[name="' + key + '"]')
      .val(row[key] === undefined ? defaults[key] : row[key]);
  });
  form.find('[name="enabled"]').prop("checked", row.enabled === true);
  form.find('[name="frequency"]').trigger("change");
  $("#message_report_form [name=channel] option").each(function () {
    $(this).prop("disabled", !PosnicPro.messaging.can("send_" + this.value));
  });
  if ($("#message_report_form [name=channel] option:selected").prop("disabled"))
    $("#message_report_form [name=channel]").val(
      $("#message_report_form [name=channel] option:not(:disabled)")
        .first()
        .val(),
    );
};
$(document).on("click", "#message_report_add", function () {
  PosnicPro.messageCentre.editReport();
});
$(document).on("click", "[data-report-edit]", function () {
  PosnicPro.messageCentre.editReport(
    PosnicPro.messageCentre.reportRows[$(this).data("report-edit")],
  );
});
$(document).on("click", "#message_report_cancel", function () {
  $("#message_report_editor").prop("hidden", true);
});
$(document).on(
  "change",
  '#message_report_form [name="frequency"]',
  function () {
    $("#message_report_weekday").prop("hidden", $(this).val() !== "weekly");
  },
);
$(document).on("submit", "#message_report_form", function (event) {
  event.preventDefault();
  var form = $(this),
    data = { id: form.data("id") };
  form.serializeArray().forEach(function (field) {
    data[field.name] = field.value;
  });
  data.enabled = form.find('[name="enabled"]').is(":checked");
  form.find('[type="submit"]').prop("disabled", true);
  PosnicPro.post(
    { url: "messaging/reports", data: JSON.stringify(data) },
    function (res) {
      form.find('[type="submit"]').prop("disabled", false);
      if (res && res.type === "success") {
        $("#message_report_editor").prop("hidden", true);
        PosnicPro.messageCentre.reports();
      } else
        $("#message_report_result").text(
          (res && res.message) || "Could not save report.",
        );
    },
    function () {
      form.find('[type="submit"]').prop("disabled", false);
      $("#message_report_result").text(
        PosnicPro.i18n.t(
          "lang_could_not_save_report_please_try_again",
          "Could not save report. Please try again.",
        ),
      );
    },
  );
});

$(document).on("click", "[data-message-history-retry]", function () {
  PosnicPro.messageCentre.history();
});

$(document).on("click", "[data-report-test]", function () {
  var button = $(this);
  if (button.prop("disabled")) return;
  var row = button.parent().parent(),
    result = row.find(".report-test-result");
  if (!result.length)
    result = $(
      '<p class="report-test-result small" role="status"></p>',
    ).appendTo(row);
  function stale() {
    button.removeAttr("data-report-test").attr("data-message-reports-retry", "")
      .prop("disabled", false).text("Refresh reports");
    row.find("[data-report-edit]").prop("disabled", true);
    result.text("Test not sent. Refresh reports and check the recipient before sending.");
    button.trigger("focus");
  }
  var shown = (PosnicPro.messageCentre.reportRows || [])[button.attr("data-report-index")];
  if (!shown || !shown.updated_at || String(shown._id) !== button.attr("data-report-test"))
    return stale();
  result.text("Sending test…");
  button.prop("disabled", true).text("Sending test…");
  function done(message, type) {
    button
      .prop("disabled", false)
      .text(PosnicPro.i18n.t("lang_send_test", "Send test"));
    result.text(message);
    PosnicPro.alert(type, message);
  }
  PosnicPro.post(
    {
      url:
        "messaging/reports/" +
        encodeURIComponent(button.attr("data-report-test")) +
        "/test",
      data: JSON.stringify({
        revision: shown.updated_at,
        destination: shown.destination,
        channel: shown.channel,
        report: shown.report,
      }),
    },
    function (res) {
      done(
        (res && res.message) || "Check the recipient for the report.",
        (res && res.type) || "warning",
      );
    },
    function (xhr) {
      if (xhr && (xhr.status === 409 || xhr.status === 404)) return stale();
      done(
        "Could not confirm sending. Check the recipient and message history before retrying.",
        "warning",
      );
    },
  );
});

$(document).on('click', '#save_birthday_options', function () { PosnicPro.messageCentre.saveCustomerOptions(); });
