const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const root = path.resolve(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
function setup() {
  const dom = new JSDOM(read("frontend/modules/settings_write.html"), {
    runScripts: "outside-only",
    url: "https://pos.test/",
  });
  const w = dom.window;
  w.eval(read("frontend/static/script/js/jquery.min.js"));
  const $ = w.$,
    requests = [],
    writes = [];
  $.fn.tab = function () {
    return this;
  };
  w.confirm = () => true;
  w.PosnicPro = { authority: require('./helpers/ui-authority'),
    local: { get: () => "super_admin" },
    i18n: { t: (k, t) => t },
    alert() {},
    get(url, cb, failure) {
      requests.push({ url, cb, failure });
    },
    put(payload, cb, failure) {
      writes.push({ payload, cb, failure });
    },
    post(payload, cb, failure) {
      writes.push({ payload, cb, failure });
    },
    whatsapp: { init() {}, loadWhatsAppReceipt() {}, loadTemplates() {} },
    credit: { load() {} },
    cashback: { load() {} },
  };
  for (const p of ["campaigns", "messaging", "message-centre"])
    w.eval(read("frontend/static/script/js/modules/js/" + p + ".js"));
  return { dom, w, $, requests, writes };
}
test("one centre, accessible receipt switch, API/scan buttons and existing campaign form", () => {
  const { dom, w, $ } = setup();
  w.PosnicPro.messageCentre.mount();
  w.PosnicPro.messageCentre.mount();
  assert.equal($("#message_centre").length, 1);
  assert.equal($("#message_connection [data-wa-mode]").length, 2);
  assert.equal($("#message_campaigns #campaign_name").length, 1);
  assert.equal($("#message_automatic #whatsapp_receipt").length, 1);
  assert.match($("#message_receipt_option label").text(), /Offer WhatsApp/);
  $("[data-wa-mode=cloud]").trigger("click");
  assert.equal($("#messaging_wa_mode").val(), "cloud");
  assert.equal($("[data-wa-mode=cloud]").attr("aria-pressed"), "true");
  assert.equal($("[data-wa-mode=web]").attr("aria-pressed"), "false");
  assert.notEqual($("#messaging_wa_cloud").css("display"), "none");
  assert.equal($("#messaging_wa_web").css("display"), "none");
  $("[data-wa-mode=web]").trigger("click");
  assert.equal($("[data-wa-mode=web]").attr("aria-pressed"), "true");
  assert.equal($("[data-wa-mode=cloud]").attr("aria-pressed"), "false");
  assert.equal($("#messaging_wa_cloud").css("display"), "none");
  assert.notEqual($("#messaging_wa_web").css("display"), "none");
  dom.window.close();
});
test("customer selections survive searches, can be removed, and serialize as IDs", () => {
  const { dom, w, $, requests } = setup();
  const c = w.PosnicPro.campaigns;
  c.fill({ segment: { type: "customers" } });
  const id = "64c111111111111111111111";
  requests
    .at(-1)
    .cb({
      type: "success",
      data: [{ _id: id, name: "<img src=x onerror=alert(1)>", phone: "1234" }],
    });
  assert.equal($("#campaign_matches img").length, 0);
  $("[data-recipient]").prop("checked", true).trigger("change");
  $("#campaign_search").val("other");
  c.searchAudience();
  requests.at(-1).cb({ type: "success", data: [] });
  assert.deepEqual(Array.from(c.collectSegment().customer_ids), [id]);
  assert.equal($("#campaign_selected button").length, 1);
  $("[data-remove-recipient]").trigger("click");
  assert.equal(c.collectSegment().customer_ids.length, 0);
  dom.window.close();
});
test("late search results do not overwrite current category search", () => {
  const { dom, w, $, requests } = setup();
  const c = w.PosnicPro.campaigns;
  c.fill({ segment: { type: "customers" } });
  const old = requests.at(-1);
  $("#campaign_seg_type").val("category").trigger("change");
  requests
    .at(-1)
    .cb({
      type: "success",
      data: [{ _id: "64c111111111111111111111", name: "Trade" }],
    });
  old.cb({
    type: "success",
    data: [{ _id: "64c222222222222222222222", name: "Stale customer" }],
  });
  assert.match($("#campaign_matches").text(), /Trade/);
  assert.doesNotMatch($("#campaign_matches").text(), /Stale/);
  dom.window.close();
});
test("failed settings save never sends a test", () => {
  const { dom, w, $, writes } = setup();
  $("#messaging_wa_test_phone").val("+919999999999");
  $("#messaging_wa_enabled").prop("checked", true);
  w.PosnicPro.messaging.waConnected = true;
  w.PosnicPro.messaging.test("whatsapp", "#messaging_wa_test_phone");
  assert.equal(writes.length, 1);
  writes[0].cb({ type: "error", message: "Save failed" });
  assert.equal(writes.length, 1);
  dom.window.close();
});
test("saving WhatsApp excludes stale SMS values and saving SMS excludes WhatsApp", () => {
  const { dom, w, $, writes } = setup();
  $("#messaging_sms_enabled").prop("checked", false);
  $("#messaging_wa_enabled").prop("checked", true);
  w.PosnicPro.messaging.save("whatsapp");
  const wa = JSON.parse(writes[0].payload.data);
  assert.equal(wa.whatsapp_enabled, true);
  assert.equal(
    Object.keys(wa).some((k) => k.startsWith("sms_")),
    false,
  );
  w.PosnicPro.messaging.save("sms");
  const sms = JSON.parse(writes[1].payload.data);
  assert.equal(sms.sms_enabled, false);
  assert.equal(
    Object.keys(sms).some((k) => k.startsWith("whatsapp_")),
    false,
  );
  dom.window.close();
});
test("provider setup help follows selection and offers safe official links", () => {
  const { dom, w, $ } = setup();
  const providers =
    require("../api/src/services/sms-providers").listProviders();
  w.PosnicPro.messaging.providers = providers;
  for (const p of providers) {
    w.PosnicPro.messaging.renderFields(p.id, {}, {});
    assert.match($("#messaging_provider_note summary").text(), /How to set up/);
    if (p.id !== "custom") assert.ok($("#messaging_provider_note a").length);
    $("#messaging_provider_note a").each(function () {
      assert.match($(this).attr("href"), /^https:\/\//);
      assert.equal($(this).attr("rel"), "noopener noreferrer");
    });
  }
  w.PosnicPro.messaging.renderFields("msg91", {}, {});
  assert.match($("#messaging_provider_note").text(), /name and url/);
  w.PosnicPro.messaging.renderFields("brevo", {}, {});
  assert.doesNotMatch($("#messaging_provider_note").text(), /MSG91/);
  assert.match($("#messaging_provider_note").text(), /SMTP key is for email/);
  w.PosnicPro.messaging.renderFields("", {}, {});
  assert.equal($("#messaging_provider_note").text(), "");
  assert.ok($('#messaging_wa_cloud a[href*="developers.facebook.com"]').length);
  assert.ok($('#messaging_email_help a[href*="help.brevo.com"]').length);
  dom.window.close();
});
test("credit review needs fresh amounts and a successful save before a bulk preview", (t) => {
  const { dom, w, $, requests, writes } = setup();
  t.after(() => dom.window.close());
  w.eval(read("frontend/static/script/js/modules/js/credit.js"));
  const settings = {
    current_outlet: { branch: "test", code: "KWD", digits: 3, revision: "1" },
    currencyCode: "INR", policy_review: true, default_credit_limit: 500,
    reminder_min_due: 100, reminder_enabled: true, reminder_channel: "sms",
  };
  w.PosnicPro.credit.load();
  w.PosnicPro.credit.load();
  const reads = requests.filter(r => r.url === "credit/settings");
  reads[1].cb({ type: "success", data: settings });
  reads[0].cb({ type: "success", data: { ...settings, policy_review: false } });
  assert.equal($("#credit_default_limit").val(), "");
  assert.equal($("#credit_reminder_min_due").val(), "");
  assert.match($("#credit_policy_notice").text(), /INR.*500.*100/);
  assert.equal($("#credit_default_limit").attr("step"), "0.001");
  $("#credit_remind_test,#credit_save").trigger("click");
  assert.equal(writes.length, 0);
  $("#credit_default_limit").val("9.999");
  $("#credit_reminder_min_due").val("1.001");
  $("#credit_save").trigger("click");
  const payload = JSON.parse(writes[0].payload.data);
  assert.equal(payload.replace_policy, true);
  assert.deepEqual(payload.reviewed_outlet, settings.current_outlet);
  assert.equal(payload.reminder_min_due, "1.001");
  writes[0].cb({ type: "error" });
  $("#credit_remind_test").trigger("click");
  assert.equal(writes.length, 1);
  $("#credit_save").trigger("click");
  writes[1].cb({ type: "success", data: { ...settings, ...payload, policy_review: false,
    currencyCode: "KWD", current_outlet: { ...settings.current_outlet, revision: "2" } } });
  $("#credit_remind_test").trigger("click");
  assert.equal(writes.length, 3);
  assert.equal(writes[2].payload.url, "credit/run-reminders");
  assert.deepEqual(JSON.parse(writes[2].payload.data), {
    dryRun: true, reviewed_outlet: { ...settings.current_outlet, revision: "2" },
  });
  $("#credit_default_limit").val("0");
  $("#credit_remind_all").trigger("click");
  assert.equal(writes.length, 3);
});

test("failed automatic preference save reverts switch and preserves other settings", () => {
  const { dom, w, $, requests, writes } = setup();
  w.PosnicPro.messageCentre.mount();
  w.PosnicPro.messageCentre.show("automatic");
  requests
    .find((r) => r.url === "credit/settings")
    .cb({
      type: "success",
      data: {
        default_credit_limit: 500,
        reminder_enabled: false,
        reminder_template: "Keep this",
        reminder_channel: "sms",
      },
    });
  $("#message_toggle_credit").prop("checked", true).trigger("change");
  const payload = JSON.parse(writes[0].payload.data);
  assert.equal(payload.default_credit_limit, 500);
  assert.equal(payload.reminder_channel, "whatsapp");
  writes[0].cb({ type: "error" });
  assert.equal($("#message_toggle_credit").is(":checked"), false);
  dom.window.close();
});

test("review checks audience without sending and invalidates when content changes", () => {
  const { dom, w, $, writes } = setup();
  const c = w.PosnicPro.campaigns;
  c.fill({
    name: "Greeting",
    message: "Hello {name}",
    segment: { type: "all" },
  });
  assert.equal($("#campaign_audience_buttons").length, 0);
  assert.equal($("#campaign_review").prop("hidden"), true);
  c.preview();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].payload.url, "campaigns/preview");
  writes[0].cb({
    type: "success",
    data: { reachable: 2, total: 3, sample: [] },
  });
  assert.equal($("#campaign_review").prop("hidden"), false);
  assert.equal($("#campaign_send_btn").prop("disabled"), false);
  assert.equal($(".campaign-compose-grid").prop("hidden"), true);
  assert.equal($(".campaign-footer").prop("hidden"), true);
  $("#campaign_edit_again").trigger("click");
  assert.equal($(".campaign-compose-grid").prop("hidden"), false);
  assert.equal($("#campaign_message").val(), "Hello {name}");
  assert.equal(w.document.activeElement.id, "campaign_message");
  $("#campaign_message").val("Updated").trigger("input");
  assert.equal($("#campaign_review").prop("hidden"), true);
  c.preview();
  $("#campaign_seg_type").val("customers").trigger("change");
  writes[1].cb({
    type: "success",
    data: { reachable: 2, total: 3, sample: [] },
  });
  assert.equal($("#campaign_review").prop("hidden"), true);
  dom.window.close();
});

test("review with no reachable customers cannot send or schedule", () => {
  const { dom, w, $, writes } = setup();
  const c = w.PosnicPro.campaigns;
  c.fill({ name: "Greeting", message: "Hello", segment: { type: "all" } });
  c.preview();
  writes[0].cb({
    type: "success",
    data: { reachable: 0, total: 2, sample: [] },
  });
  assert.equal($("#campaign_send_btn").prop("disabled"), true);
  assert.equal($("#campaign_schedule_btn").prop("disabled"), true);
  dom.window.close();
});
test("service settings stay together while report delivery has its own tab", () => {
  const { dom, w, $, writes } = setup();
  w.PosnicPro.messageCentre.mount();
  assert.equal($("#message_email #email_smtp_host").length, 1);
  assert.equal($("#message_previous_reports #email_add").length, 1);
  $("[data-message-channel=email]").trigger("click");
  assert.equal($("#message_email").prop("hidden"), false);
  assert.equal($("#message_whatsapp").prop("hidden"), true);
  w.PosnicPro.messageCentre.show("reports");
  assert.equal($("#message_reports").prop("hidden"), false);
  assert.equal($("#message_connection").prop("hidden"), true);
  w.PosnicPro.messageCentre.editReport();
  assert.equal($("#message_report_form [name=enabled]").prop("checked"), false);
  $("#message_report_form [name=destination]").val("owner@example.com");
  $("#message_report_form [name=frequency]").val("monthly").trigger("change");
  assert.equal($("#message_report_weekday").prop("hidden"), true);
  $("#message_report_form").trigger("submit");
  assert.equal(JSON.parse(writes[0].payload.data).enabled, false);
  assert.equal(JSON.parse(writes[0].payload.data).frequency, "monthly");
  dom.window.close();
});
test("linked phone with sending disabled cannot send or save a test", () => {
  const { dom, w, $, writes } = setup();
  w.PosnicPro.messageCentre.mount();
  w.PosnicPro.messaging.waConnected = true;
  w.PosnicPro.messaging.render({ whatsapp_enabled: false });
  assert.equal($("#messaging_wa_test_btn").prop("disabled"), true);
  assert.match($("#messaging_wa_readiness").text(), /Sending is off/);
  $("#messaging_wa_test_phone").val("+919008427482");
  w.PosnicPro.messaging.test("whatsapp", "#messaging_wa_test_phone");
  assert.equal(writes.length, 0);
  dom.window.close();
});
test("invalid number and disconnected scan session are blocked before save", () => {
  const { dom, w, $, writes } = setup();
  w.PosnicPro.messaging.render({ whatsapp_enabled: true });
  $("#messaging_wa_test_phone").val("9008427482");
  w.PosnicPro.messaging.test("whatsapp", "#messaging_wa_test_phone");
  assert.equal(writes.length, 0);
  $("#messaging_wa_test_phone").val("+919008427482");
  w.PosnicPro.messaging.test("whatsapp", "#messaging_wa_test_phone");
  assert.equal(writes.length, 0);
  dom.window.close();
});
test("test sends once, uses country code, and unlocks after provider failure", () => {
  const { dom, w, $, writes } = setup();
  w.PosnicPro.messageCentre.mount();
  w.PosnicPro.messaging.waConnected = true;
  w.PosnicPro.messaging.render({ whatsapp_enabled: true });
  $("#messaging_wa_test_phone").val("+91 90084 27482");
  w.PosnicPro.messaging.test("whatsapp", "#messaging_wa_test_phone");
  w.PosnicPro.messaging.test("whatsapp", "#messaging_wa_test_phone");
  assert.equal(writes.length, 1);
  writes[0].cb({ type: "success" });
  assert.equal(writes.length, 2);
  assert.equal(JSON.parse(writes[1].payload.data).phone, "+919008427482");
  writes[1].cb({ type: "error", message: "Sender offline" });
  assert.equal(w.PosnicPro.messaging.testPending, false);
  assert.match($("#messaging_test_result").text(), /Sender offline/);
  assert.equal($("#messaging_wa_test_btn").prop("disabled"), false);
  dom.window.close();
});
test("HTTP errors release the test button and preserve the server explanation", () => {
  const { dom, w, $, writes } = setup();
  w.PosnicPro.messageCentre.mount();
  w.PosnicPro.messaging.waConnected = true;
  w.PosnicPro.messaging.render({ whatsapp_enabled: true });
  $("#messaging_wa_test_phone").val("+919008427482");
  w.PosnicPro.messaging.test("whatsapp", "#messaging_wa_test_phone");
  writes[0].cb({ type: "success" });
  writes[1].failure({
    status: 400,
    responseJSON: { message: "Phone disconnected" },
  });
  assert.equal(w.PosnicPro.messaging.testPending, false);
  assert.match($("#messaging_test_result").text(), /Phone disconnected/);
  dom.window.close();
});

test("history HTTP failures stop loading and allow a successful retry", () => {
  const { dom, w, $, requests } = setup();
  w.PosnicPro.messageCentre.mount();
  w.PosnicPro.messageCentre.show("history");
  requests.find((r) => r.url === "messaging/history").failure({ status: 404 });
  assert.doesNotMatch($("#message_history").text(), /Loading/);
  assert.match($("#message_history").text(), /Refresh the page/);
  $("[data-message-history-retry]").trigger("click");
  const calls = requests.filter((r) => r.url === "messaging/history");
  assert.equal(calls.length, 2);
  calls[1].cb({ type: "success", data: [] });
  assert.match($("#message_history").text(), /No messages yet/);
  dom.window.close();
});
test("WhatsApp providers show only their fields, setup guide and isolated credentials", () => {
  const { dom, w, $ } = setup();
  w.PosnicPro.messageCentre.mount();
  const providers = require("../api/src/services/whatsapp-providers").list();
  const settings = {
    whatsapp_enabled: true,
    whatsapp_mode: "cloud",
    whatsapp_providers: providers,
    whatsapp_cloud: { provider: "brevo", sender_number: "919008427482" },
    whatsapp_secrets_set: { api_key: true },
  };
  w.PosnicPro.messaging.render(settings);
  assert.equal($("#messaging_wa_provider option").length, 7);
  assert.equal($("#messaging_wa_meta_fields").css("display"), "none");
  assert.match($("#messaging_wa_provider_fields").text(), /Set up Brevo/);
  assert.match($("#messaging_wa_field_api_key").attr("placeholder"), /Saved/);
  $("#messaging_wa_field_api_key").val("unsaved-brevo-secret");
  $("#messaging_wa_provider").val("twilio").trigger("change");
  assert.equal($("#messaging_wa_field_api_key").length, 0);
  assert.equal($("#messaging_wa_field_auth_token").val(), "");
  const data = w.PosnicPro.messaging.collect("whatsapp");
  assert.equal(data.whatsapp_cloud.provider, "twilio");
  assert.equal(data.whatsapp_cloud.api_key, undefined);
  assert.equal(data.sms_config, undefined);
  assert.match(
    $("#messaging_wa_provider_fields a").attr("href"),
    /^https:\/\/www\.twilio\.com\//,
  );
  $("#messaging_wa_provider").val("meta").trigger("change");
  assert.notEqual($("#messaging_wa_meta_fields").css("display"), "none");
  dom.window.close();
});

test("review is the send confirmation, double clicks send once and network failure requires review again", () => {
  const { dom, w, $, writes } = setup();
  const c = w.PosnicPro.campaigns;
  w.confirm = () => {
    throw Error("Native dialog must not open");
  };
  c.fill({ name: "Test", message: "Hello", segment: { type: "all" } });
  c.sendNow(false);
  assert.equal(writes.length, 0);
  c.preview();
  writes[0].cb({
    type: "success",
    data: { reachable: 1, total: 1, sample: [] },
  });
  c.sendNow(false);
  c.sendNow(false);
  assert.equal(writes.length, 2);
  writes[1].cb({ type: "success", data: { _id: "campaign-id" } });
  assert.equal(writes.length, 3);
  assert.equal(writes[2].payload.url, "campaigns/campaign-id/send");
  assert.equal(JSON.parse(writes[2].payload.data).dryRun, false);
  writes[2].failure({ status: 503 });
  assert.equal(c._sending, false);
  assert.equal($("#campaign_review").prop("hidden"), true);
  c.sendNow(false);
  assert.equal(writes.length, 3);
  dom.window.close();
});

test("send failures stay visible with the provider reason instead of success", () => {
  const { dom, w, $, writes } = setup();
  const c = w.PosnicPro.campaigns;
  c.fill({ name: "Test", message: "Hello", segment: { type: "all" } });
  c.preview();
  writes[0].cb({
    type: "success",
    data: { reachable: 1, total: 1, sample: [] },
  });
  c.sendNow(false);
  assert.match($("#campaign_send_result").text(), /Sending/);
  writes[1].cb({ type: "success", data: { _id: "campaign-id" } });
  writes[2].cb({
    type: "success",
    data: {
      sent: 0,
      failed: 1,
      skipped: 0,
      errors: ["Phone is reconnecting. No message was sent."],
    },
  });
  assert.equal($("#campaign_send_result").prop("hidden"), false);
  assert.equal($("#campaign_send_result").attr("role"), "alert");
  assert.match($("#campaign_send_result").text(), /0 sent, 1 failed/);
  assert.match($("#campaign_send_result").text(), /Phone is reconnecting/);
  dom.window.close();
});

test("message starter cancellation preserves the draft and confirmation replaces it without a native popup", () => {
  const { dom, w, $ } = setup();
  w.PosnicPro.campaigns.mountAudience();
  let accept, cancel;
  w.confirm = () => {
    throw new Error("Native dialog is forbidden");
  };
  w.swal = () => ({
    then(ok, no) {
      accept = ok;
      cancel = no;
    },
  });
  $("#campaign_message").val("My existing draft");
  $('[data-message-preset="christmas"]').trigger("click");
  cancel();
  assert.equal($("#campaign_message").val(), "My existing draft");
  $('[data-message-preset="christmas"]').trigger("click");
  accept();
  assert.match($("#campaign_message").val(), /Merry Christmas/);
  dom.window.close();
});

test("campaign deletion waits for the in-app confirmation and cancellation does nothing", () => {
  const { dom, w, $ } = setup();
  let accept, cancel, removed;
  w.confirm = () => {
    throw new Error("Native dialog is forbidden");
  };
  w.swal = () => ({
    then(ok, no) {
      accept = ok;
      cancel = no;
    },
  });
  w.PosnicPro.campaigns.remove = (id) => {
    removed = id;
  };
  $("body").append(
    '<button class="campaign-del" data-id="draft123">Delete</button>',
  );
  $(".campaign-del").trigger("click");
  cancel();
  assert.equal(removed, undefined);
  $(".campaign-del").trigger("click");
  accept();
  assert.equal(removed, "draft123");
  dom.window.close();
});

test("report editor offers SMS and keeps new schedules off", () => {
  const { dom, w, $ } = setup();
  w.PosnicPro.messageCentre.mount();
  w.PosnicPro.messageCentre.editReport({});
  assert.equal(
    $('#message_report_form [name="channel"] option[value="sms"]').length,
    1,
  );
  assert.equal(
    $('#message_report_form [name="enabled"]').prop("checked"),
    false,
  );
  assert.match(
    $("#message_report_form").text(),
    /SMS sends a summary with a PDF report link/,
  );
  dom.window.close();
});

test("report submission keeps its result visible and blocks duplicate clicks", () => {
  const { dom, w, $, writes, requests } = setup();
  w.PosnicPro.messageCentre.mount();
  w.PosnicPro.messageCentre.reports();
  const saved = {
    _id: "one", report: "sales", channel: "email", frequency: "daily",
    destination: "old@example.invalid", updated_at: new Date(100).toISOString(),
    timezone: "UTC", hour: 8,
  };
  requests.at(-1).cb({ type: "success", data: [saved] });
  $("[data-report-test]").trigger("click").trigger("click");
  assert.equal(writes.length, 1);
  assert.deepEqual(JSON.parse(writes[0].payload.data), {
    revision: saved.updated_at, report: "sales", channel: "email",
    destination: "old@example.invalid",
  });
  writes[0].cb({
    type: "error",
    message: "SMS is not configured for this branch",
  });
  assert.equal(
    $(".report-test-result").text(),
    "SMS is not configured for this branch",
  );
  assert.equal($("[data-report-test]").prop("disabled"), false);
  $("[data-report-test]").trigger("click");
  writes[1].failure({ status: 409 });
  assert.match($(".report-test-result").text(), /not sent/i);
  assert.equal($("[data-report-test]").length, 0);
  $("[data-message-reports-retry]").trigger("click");
  assert.equal(requests.at(-1).url, "messaging/reports");
  requests.at(-1).cb({ type: "success", data: [
    { ...saved, updated_at: new Date(200).toISOString(), destination: "new@example.invalid" },
  ] });
  assert.equal(writes.length, 2);
  assert.match($("#message_report_list").text(), /new@example.invalid/);
  $("[data-report-test]").trigger("click");
  assert.equal(JSON.parse(writes[2].payload.data).destination, "new@example.invalid");
  writes[2].failure({ status: 503 });
  assert.match($(".report-test-result").text(), /Could not confirm sending/);
  dom.window.close();
});

test("report history distinguishes provider acceptance from recipient delivery", () => {
  const { dom, w, $, requests } = setup();
  w.PosnicPro.messageCentre.mount();
  w.PosnicPro.messageCentre.reports();
  requests
    .at(-1)
    .cb({
      type: "success",
      data: [
        {
          _id: "report-one",
          report: "sales",
          frequency: "daily",
          hour: 8,
          timezone: "Asia/Kolkata",
          channel: "email",
          destination: "owner@example.com",
          enabled: false,
          last_status: "sent",
        },
      ],
    });
  assert.match(
    $("#message_report_list").text(),
    /Last result: Accepted by sender; delivery not confirmed/,
  );
  assert.doesNotMatch($("#message_report_list").text(), /Last result: Sent/);
  dom.window.close();
});

test("report loading failures stop the spinner and retry without sending", () => {
  const { dom, w, $, requests, writes } = setup();
  w.PosnicPro.messageCentre.mount();
  w.PosnicPro.messageCentre.reports();
  requests
    .at(-1)
    .failure({
      status: 503,
      responseJSON: {
        message: "<img src=x onerror=alert(1)> Service unavailable",
      },
    });
  assert.equal($("#message_report_list img").length, 0);
  assert.match(
    $("#message_report_list [role=alert]").text(),
    /Service unavailable/,
  );
  assert.doesNotMatch($("#message_report_list").text(), /Loading reports/);
  $("[data-message-reports-retry]").trigger("click");
  assert.equal(requests.at(-1).url, "messaging/reports");
  requests.at(-1).cb({ type: "error" });
  assert.equal(
    $("#message_report_list [role=alert]").text(),
    "Could not load reports.",
  );
  $("[data-message-reports-retry]").trigger("click");
  requests.at(-1).cb({ type: "success", data: [] });
  assert.equal($("[data-message-reports-retry]").length, 0);
  assert.match($("#message_report_list").text(), /No reports scheduled/);
  assert.equal(writes.length, 0);
  dom.window.close();
});

test("staff without messaging grants cannot open messaging sections", () => {
  const { dom, w, $, requests } = setup();
  w.PosnicPro.local.get = () => "cashier";
  w.PosnicPro.userACL = { messaging: {} };
  w.PosnicPro.messaging.load();
  assert.equal(requests.length, 0);
  assert.equal($("#messaging_body").css("display"), "none");
  dom.window.close();
});

test("history-only staff load history without requesting provider credentials", () => {
  const { dom, w, $, requests } = setup();
  w.PosnicPro.local.get = () => "cashier";
  w.PosnicPro.userACL = { messaging: { read: true, view_history: true } };
  w.PosnicPro.messaging.load();
  assert.equal($("#message_history").prop("hidden"), false);
  assert.equal($("#message_connection").prop("hidden"), true);
  assert.ok(
    !requests.some((r) => /messaging\/(settings|providers)/.test(r.url)),
  );
  dom.window.close();
});

test("bulk SMS staff cannot select WhatsApp or read campaign history", () => {
  const { dom, w, $, requests } = setup();
  w.PosnicPro.local.get = () => "cashier";
  w.PosnicPro.userACL = {
    messaging: { read: true, send_bulk: true, send_sms: true },
  };
  w.PosnicPro.messageCentre.mount();
  assert.equal(
    $("#campaign_channel option[value=whatsapp]").prop("disabled"),
    true,
  );
  assert.equal(
    $("#campaign_channel option[value=sms]").prop("disabled"),
    false,
  );
  assert.ok(!requests.some((r) => r.url === "campaigns"));
  dom.window.close();
});


test("birthday settings and quick sale fields save separately without enabling messages on load", () => {
 const {dom,w,$,requests,writes}=setup();
 try {
  w.PosnicPro.messageCentre.mount();w.PosnicPro.messageCentre.show('automatic');
  const request=requests.find(r=>r.url==='messaging/customer-options');assert.ok(request);
  request.cb({type:'success',data:{sale_customer_fields:['phone','date_of_birth'],timezone:'Asia/Calcutta',birthday:{enabled:false,time:'09:00',message:'Happy birthday, {name}!'}}});
  assert.equal($('#birthday_enabled').prop('checked'),false);assert.equal(writes.length,0);
  assert.equal($('#sale_customer_field_choices').length,0);
  $('#birthday_enabled').prop('checked',true);w.PosnicPro.messageCentre.saveCustomerOptions();
  assert.deepEqual(JSON.parse(writes[0].payload.data),{birthday:{enabled:true,time:'09:00',message:'Happy birthday, {name}!'}});
  writes[0].failure();assert.equal($('#save_birthday_options').prop('disabled'),false);assert.match($('#birthday_save_status').text(),/Could not save/);
  w.PosnicPro.messageCentre.show('connection');w.PosnicPro.messageCentre.show('automatic');assert.equal($('#birthday_enabled').prop('checked'),true);
 } finally {dom.window.close();}
});

test("fresh shop direct link opens Features guidance and never initializes WhatsApp until enabled", () => {
  const { dom, w, $, requests, writes } = setup();
  try {
    let enabled = false;
    w.PosnicPro.local.get = key => key === "general_settings"
      ? JSON.stringify({ module_messaging_enable: enabled }) : "super_admin";
    const source = read("frontend/static/script/js/modules/js/settings.js");
    w.PosnicPro.settings = { showDataTablePage() {} };
    w.eval("PosnicPro.settings.openSection = " + source.slice(
      source.indexOf("openSection: function") + "openSection: ".length,
      source.indexOf(",\n    /*", source.indexOf("openSection: function"))
    ));
    $("#v-pills-messagingmodule-tab").hide().on("click", () => w.PosnicPro.messaging.load());
    w.PosnicPro.settings.openSection("messagingmodule");
    assert.equal($("#messaging_feature_off").prop("hidden"), false);
    assert.equal($("#messaging_feature_off a").attr("href"), "#/settings/modules");
    assert.equal($("#whatsapp_status_badge").closest("#messaging_content[hidden]").length, 1);
    assert.equal(requests.length, 0);
    enabled = true;
    $("#v-pills-messagingmodule-tab").show();
    w.PosnicPro.settings.openSection("messagingmodule");
    assert.equal($("#messaging_feature_off").prop("hidden"), true);
    assert.equal($("#messaging_content").prop("hidden"), false);
    assert.equal($("#message_centre").length, 1);
    assert.equal(requests.filter(r => r.url === "messaging/providers").length, 1);
    assert.equal(writes.length, 0);
  } finally { dom.window.close(); }
});

test("legacy shop can retry provider and settings failures, then show phone status without writes", () => {
  const { dom, w, $, requests, writes } = setup();
  try {
    const load = () => w.PosnicPro.messaging.load();
    const last = url => requests.filter(r => r.url === url).at(-1);
    load();
    const stale = last("messaging/providers");
    stale.failure();
    assert.equal($("#messaging_load_error").prop("hidden"), false);
    load();
    last("messaging/providers").cb({ type: "success", data: [] });
    last("messaging/settings").cb({ type: "error" });
    assert.equal($("#messaging_content").prop("hidden"), true);
    load();
    last("messaging/providers").cb({ type: "success", data: [] });
    w.eval(read("frontend/static/script/js/modules/js/whatsapp.js"));
    last("messaging/settings").cb({ type: "success", data: {} });
    requests.find(r => r.url.url === "whatsapp/getStatus").cb({
      type: "success", data: { status: "not_initialized", connected: false }
    });
    stale.failure();
    assert.equal($("#messaging_load_error").prop("hidden"), true);
    assert.equal($("#messaging_content").prop("hidden"), false);
    assert.equal($("#whatsapp_status_badge").text().trim(), "Not linked");
    assert.notEqual($("#whatsapp_connect_btn").css("display"), "none");
    assert.equal(writes.length, 0);
  } finally { dom.window.close(); }
});

test("opening Messaging restores the centre after a legacy subtab was selected", () => {
  const { dom, w, $, writes } = setup();
  try {
    for (const legacy of ["whatsapp", "email", "sms"]) {
      $("#msg-sub-providers").removeClass("show active");
      $("#msg-sub-" + legacy).addClass("show active");
      w.PosnicPro.messaging.load();
      assert.equal($("#msg-sub-providers.show.active #message_centre").length, 1);
      assert.equal($("#msg-sub-" + legacy + ".active").length, 0);
      assert.equal($("#message_centre").length, 1);
      assert.equal($("#message_whatsapp #whatsapp_connect_btn").length, 1);
    }
    assert.equal(writes.length, 0);
  } finally { dom.window.close(); }
});

test("receipt template shortcut focuses Add New Template", () => {
  const { dom, w, $ } = setup();
  w.PosnicPro.messageCentre.mount();
  $('[data-message-tab="automatic"]').trigger("click");
  $("#manage_receipt_templates").trigger("click");
  assert.match(w.document.activeElement.textContent, /Add New Template/);
  dom.window.close();
});
