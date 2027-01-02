'use strict';

/*
 * Which settings group each key belongs to.
 *
 * This file is the whole point of SETTINGS_AND_BRANCH_SCOPE_DESIGN: today one
 * document and one endpoint carry feature toggles, printing preferences, SMTP
 * passwords and document defaults together, and that single fact produced
 * three separate production bugs on 2026-08-20 (5c84111 twice, 69bc0cd).
 * Splitting them by lifetime and blast radius is what makes those bugs
 * inexpressible rather than merely fixed.
 *
 * Nothing here writes or reads a database. It is a map, deliberately, so the
 * grouping can be reviewed and tested on its own before any data moves.
 *
 * SECRETS is the group that matters most for safety: an SMTP password
 * currently sits in the same document as roundOff and goes out to any client
 * that reads settings. Once it lives apart it can be write-only over the API.
 */

const FEATURES = [
  // module on/off - the list setting.model calls TOGGLES
  'staff_shifts_enable',
  'sales_team_enable',
  'staff_tips_enable',
  'staff_roster_enable',
  'cash_register_enable',
  'till_lock_enable',
  'module_tax_enable',
  'module_credit_enable',
  'module_marketing_enable',
  /* AI assistance. The switch a shopkeeper sees in the Features list; the
     provider, key and spending limit live on the AI page. offOnly like its
     neighbours, so a shop that never touched it is not switched off by our
     silence. See services/ai.service.js. */
  'ai_enabled',
  // AI Assist is opt-in, independent of AI used by other modules.
  'ask_posnic_enabled',
  'module_messaging_enable',
  /* The parent: whether this shop sells anywhere but the counter at all. */
  'module_channels_enable',
  /* One per channel the shop actually uses. A shopkeeper wants a kiosk, or a
     QR code on the table, or the captain app - not "a sales channel", which is
     our word for how a sale is reported and no customer of ours has ever said
     out loud. Aggregators and webshops stay DATA behind their own switch, so
     adding Zomato is a row rather than a release. */
  'module_online_ordering_enable',
  'module_kiosk_enable',
  'module_ai_assist_enable',
  'module_captain_enable',
  'module_mobile_pos_enable',
  'module_billing_outlets_enable',
  'module_delivery_partners_enable',
  'module_webshop_enable',
  'module_recyclebin_enable',
  'module_themes_enable',
  'module_cashbook_enable',
  'module_demo_data_enable',
  'quick_sale_enable',
  /* Not a feature: a record that the welcome screen has been shown. Lives
     with the switches because it is written at the same moment. */
  'first_run_done',
  /* The DECISION flag, and the only one the welcome's gate reads now.
     first_run_done was written by a build that counted ANY close as an
     answer - Esc, a stray click - so for every shop touched in that window
     the flag says "asked" about a person who never was. The value cannot be
     trusted and cannot be un-written per shop, so the gate moved to a key
     that only the two decision paths (Save, and the explicit "Not now")
     have ever written. first_run_done is still written for compatibility;
     nothing reads it to decide. */
  'first_run_decided',
  'quotes_enable',
  'invoices_enable',
  'pl_include_cashbook',
  // sale-screen capabilities that behave the same way
  'custom_charges_enable',
  'sale_quick_edit_enable',
  'table_options',
  /* How many open orders one table may have. Lives with the feature it
     belongs to rather than in PREFERENCES, because it decides what the
     floor is allowed to do, not how a receipt looks. */
  'table_order_limit',
  'hardware_weight_machine_enable',
  'enable_multi_payment',
  'till_lock_idle_minutes',
];

const PREFERENCES = [
  'allow_sale_hard_delete',
  'allow_payment_correction',
  // printing and receipts - shop- and device-shaped, rarely copied
  'print_type',
  'printing_size',
  'print_width',
  'print_character',
  'header_print',
  'footer_print',
  'footer_image',
  'footer_qr_url',
  'footer_image_caption',
  'receipt_designs',
  'printall',
  'print_url',
  'print_logoimg',
  'print_sale_notes',
  'print_savings',
  'receipt_barcode',
  'customer_print',
  'roundOff',
  'keyboard_view',
  'whatsapp_receipt',
  'sales_sms',
  'auto_sms',
  'sales_mail',
  'balance_view',
  'customer_checkbox',
  'supplier_checkbox',
  'tax_checkbox',
  'sale_inline_editor',
  // business defaults
  'default_customer',
  'default_supplier',
  'default_tax',
  'sales_prefix',
  'sales_customer_fields',
  'sales_search_fields',
  'sales_exact_numeric_codes',
  'sales_ask_quantity',
  'sales_save_quick_items',
  'quick_sale_name',
  'quick_sale_method',
  'sales_search_display_fields',
  /* When the bill number starts again at one, and whether the year is printed
     on it. CGST Rule 46(b) makes the financial year the unit of uniqueness in
     India; the EU asks only for a sequential number, so it is a choice rather
     than a constant. See utils/bill-number.js. */
  'bill_number_reset',
  'bill_number_fy_start_month',
  'receiving_prefix',
  /* Invoices (INVOICING_MODULE_DESIGN): the document number prefix and the
     credit days a new invoice's due date is counted from. invoice_terms, the
     document's wording, sits with the other document text below. */
  'invoice_prefix',
  'invoice_due_days',
  'notification_range',
  'discount_percentage',
  'discount_amount',
  'indian_gst',
  'branch_gstin_number',
  /* Google Analytics, the shop's own (owner: "make it as feature. on / off
     with entering GA value"). Off by default; the CSP only opens the Google
     domains while this is on - see services/analytics-config.js. */
  'analytics_enable',
  'analytics_ga_id',
  // reminders
  'enable_notification_reminders',
  'enable_email_reminders',
  'enable_sms_reminders',
  'enable_sms_auto_send',
  'sms_auto_send_time',
  'sms_retry_period',
  'sms_max_retries',
  /* Voice ordering (captain app). Which transcriber the shop uses - 'device'
     for the handset's own recogniser, 'openai' or 'google' for a paid one,
     'off' to hide the mic. A preference and not a secret: a screen has to be
     able to show which one is chosen, and the NAME of a provider is not a
     credential. Its key is in SECRETS, where it can never be read back. */
  'voice_provider',
  /* The language a recogniser is told to expect. One told the wrong locale
     mishears NUMBERS before it mishears anything else, and a number is half of
     every order. See utils/voice-settings.js. */
  'voice_language',
  /* The model a shop has an account with, and which one to use. Preferences
     and not secrets for the same reason as the voice pair: the NAME of a
     provider is not a credential, and a screen has to be able to show which
     one is in force. Off by default - a shop that configured nothing gets
     nothing and pays nobody. See services/ai.service.js. */
  'ai_provider',
  'ai_model',
  'ai_workflow_model',
  /* A monthly ceiling on what AI may spend, in the shop's own currency,
     enforced before each call. The money is the shop's - we charge nothing
     for AI and the key is theirs - so this is a promise to them rather than
     a control on us. Empty means uncapped, which is their decision to make.
     See services/ai-budget.js. */
  'ai_monthly_cap',
  /* Whether the ordering page shows the assistant to customers. A second
     switch on purpose: the page is public and anonymous, and a door onto
     the shop's bill is opened by the shop, never by our default. Off until
     said otherwise. See services/ordering-assistant.service.js. */
  'ai_ordering_assistant',
  /* What the shop tells its assistant: house notes the model follows
     (today's special, tone, house rules) and the greeting a customer sees
     first. Preferences, not secrets: a screen shows them back. */
  'ai_assistant_instructions',
  'ai_assistant_greeting',
  /* Whether customers may TALK to the assistant on a live line, billed per
     minute of audio by the shop's provider. Its own switch: audio minutes
     cost more than typed questions. See services/voice-session.service.js. */
  'ai_live_voice',
];

const DOCUMENTS = [
  'printable_menu_design',
  // what a printed or emailed document says - usually IS copied to a new branch
  'quote_default_payment_method',
  'quote_default_bank_details',
  'quote_default_terms',
  'quote_default_signature',
  'quote_pricing_mode',
  'quote_show_markup',
  'invoice_terms',
];

const SECRETS = [
  // different ACL, never copied between branches, never sent to a client
  'email_smtp_host',
  'email_smtp_port',
  'email_smtp_secure',
  'email_smtp_username',
  'email_smtp_password',
  'email_smtp_from',
  /* The transcription key, for a shop that picked a paid provider. It is here
     rather than in the handset on purpose: a key shipped to phones cannot be
     rotated without reinstalling every one of them, and a leaked one is billed
     to the shop until somebody reads the invoice. See
     services/transcribe.service.js. */
  'voice_api_key',
  /* The model key. Here rather than in a page or a handset for the same
     reason as every other key in this list: one shipped to clients cannot be
     rotated without reinstalling all of them, and a leak is billed to the shop
     until somebody reads the invoice. */
  'ai_api_key',
];

/* Now that an empty value means "leave the saved credential alone", clearing
   one has to be sayable. This sentinel is that word - deliberate, and
   impossible to send by accident from an empty input. */
const CLEAR_SECRET = '__posnic_clear__';

/*
 * 'false' is not false, and the day that mattered it switched a shop ON.
 *
 * The legacy save path always parsed its toggles ('true'/'false' arrive as
 * strings from a checkbox map), but the group endpoint stored what it was
 * sent, verbatim. So the first-run welcome - which sends strings - wrote
 * quotes_enable:"false" style values into BOTH stores, and every reader that
 * gates with `value !== false` read the string as enabled. The owner saved
 * "everything off" and watched every feature light up.
 *
 * One rule, used by the write path (so it cannot recur), the resolver and
 * the branch read (so rows already poisoned still read true): a literal
 * 'true'/'false' string on a features key IS the boolean. Only the two
 * literals convert - numbers, names and real booleans pass untouched, which
 * is what keeps this safe for till_lock_idle_minutes and friends.
 */
const coerceFeatureToggle = (value) => {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
};

/* The doc-level sweep: the features keys of `doc` that are string booleans,
   as a ready-to-$set repair object. Empty means the doc is clean. */
const featureToggleRepairs = (doc) => {
  const fix = {};
  if (!doc || typeof doc !== 'object') return fix;
  for (const key of FEATURES) {
    if (doc[key] === 'true' || doc[key] === 'false') fix[key] = doc[key] === 'true';
  }
  return fix;
};

/*
 * S4. Every credential that lives on the legacy `branches` document.
 *
 * SECRETS above is the new per-group store; this is the older reality the
 * shop is running on right now. GET /branches/getOneStore returns the whole
 * branch document, and the settings screen reads its email and SMS cards
 * from it - so today an SMTP password, an SMS gateway password and two API
 * keys are handed to the browser of anyone who can open Settings, and sit in
 * that response's cache. They are write-only from here on.
 *
 * Usernames, hosts, ports and sender IDs deliberately stay visible: they are
 * not credentials, and blanking them would leave the card unreadable.
 */
const BRANCH_CREDENTIALS = [
  'email_smtp_password',
  'smtp_password',
  'way2sms_password',
  'way2sms_api',
  'textlocal_api',
];

/* A branch document with its credentials removed, plus a map saying which
   ones exist. The UI needs to show "configured" without ever holding the
   value, and an empty string must read as absent, not as a set password. */
const redactBranchSecrets = (doc) => {
  if (!doc || typeof doc !== 'object') return doc;
  const isPlain = doc.toObject ? doc.toObject() : doc;
  const out = { ...isPlain };
  const configured = {};
  for (const key of BRANCH_CREDENTIALS) {
    const v = out[key];
    configured[key] = v !== undefined && v !== null && String(v) !== '';
    delete out[key];
  }
  out.secrets_configured = configured;
  return out;
};

/* The same removal without the configured map, for the endpoints that return
   branch documents for other reasons - the branch LIST, and the echo after a
   create or update. The list is the worse of the two: unstripped it hands out
   every branch's credentials in a single response. Accepts a document or an
   array of them. */
const stripBranchSecrets = (docOrList) => {
  if (Array.isArray(docOrList)) return docOrList.map(stripBranchSecrets);
  if (!docOrList || typeof docOrList !== 'object') return docOrList;
  const plain = docOrList.toObject ? docOrList.toObject() : docOrList;
  const out = { ...plain };
  for (const key of BRANCH_CREDENTIALS) delete out[key];
  return out;
};

/*
 * The partial $set for one credential the caller sent.
 *
 * Absent or empty means LEAVE IT ALONE. That rule is the other half of the
 * redaction above: once a password stops being sent to the browser, the form
 * loads with the field empty, and writing that emptiness through would blank
 * the shop's mail the first time anyone saved an unrelated setting. Clearing
 * is still possible, but it has to be said out loud with CLEAR_SECRET.
 *
 * The value itself is never trimmed - a password may legitimately begin or
 * end with a space, and silently trimming one produces a login that fails
 * with no visible reason.
 */
const secretUpdate = (key, raw) => {
  if (raw === undefined || raw === null) return {};
  const v = String(raw);
  if (v === '') return {};
  return { [key]: v === CLEAR_SECRET ? '' : v };
};

/*
 * Who sees whose records (owner ask #85).
 *
 * Its own group rather than a preference, because it is the only group where a
 * wrong value changes what data a person can READ. Separating it means an ACL
 * can be put on the switch itself without also gating printer settings.
 */
const SHARING = ['share_customers', 'share_suppliers'];

/*
 * The tax regime and its per-country decisions (PURCHASE_TAX_PLAN G6).
 * Written by the installer from the shop's country, edited on the Tax
 * Configuration page, read at read-time by every tax surface.
 */
const TAX = [
  /* Presentation and structure stay in the tax-profile registry (T0);
     this group stores only what a SHOP decides inside its regime. */
  'tax_regime', // override only: vat_credit | sales_tax | none
  'india_gst_type', // regular | composition | unregistered
  'india_turnover_above_5cr', // >=5cr: 6-digit HSN + e-invoice readiness
  'india_qrmp', // quarterly filing scheme below 5cr
  'us_resale_certificate', // the shop's own resale certificate number
];

/*
 * Which ways this shop sells, and who it sells through.
 *
 * Its own group rather than a handful of FEATURES toggles, because the
 * partner list is not a switch: it carries a commission rate that money
 * reports read. A 500 rupee order through an aggregator at 25% is 375 to the
 * shop, and a report with nowhere to learn that overstates earnings by more
 * the more the shop grows on aggregators.
 *
 * See utils/sales-channels.js for the vocabulary these values come from.
 */
const CHANNELS = [
  'parcel_cartons',
  /* The channel ids this shop uses: pos, kiosk, tableside, online, phone,
     whatsapp, marketplace, ecommerce. A list rather than one toggle per
     channel, so adding a channel is not a new settings key. */
  'sales_channels_enabled',
  /* [{ id, label, channel, commission_percent, enabled }] - the outside
     businesses orders arrive through. Data, deliberately: a new aggregator
     must never be a release. */
  'sales_channel_partners',
  /* The store address `/order` means when the URL names no branch. Only a
     shop with several branches needs it: with one, there is nothing to
     resolve. */
  'online_ordering_default_store',
  /* Serving periods - breakfast, lunch, dinner - as
     [{ id, name, hours }]. Items point at these by id rather than carrying
     hours of their own: two hundred dishes times seven days is data entry no
     shop will do, and moving breakfast half an hour would mean editing every
     one of them. */
  'menu_dayparts',
  'restaurant_playful_feedback',
  /* 'auto' or 'manual': does an incoming online order go straight to the
     kitchen, or wait for somebody to accept it. Anything unreadable means
     auto - see utils/order-approval for why that is the survivable
     direction. */
  'online_order_approval',
  /* How long after placing a customer may still change or cancel their own
     order, in seconds. Every delivery app in the world has one of these,
     and its length is the shop's business: thirty seconds is right for a
     kitchen that starts at once and wrong for one that batches. 0 switches
     it off; after it, cancelling becomes a request the shop decides on. */
  'online_order_change_seconds',
  /*
   * WHAT HAPPENS WHEN NOBODY ANSWERS AT ALL, and after how long.
   *
   * Owner: "let restaurent owner decide that. give option auto cancel or auto
   * accept. based ont time he defines it. by default dont accpept or reject."
   *
   * '' | 'accept' | 'cancel', and a number of minutes. BOTH or neither: a
   * choice with no time fires immediately and a time with no choice fires
   * nothing, so either half alone is a half-written rule. Absent means nothing
   * happens, on purpose - a product that cancels a customer's order because a
   * shop never opened a settings page has made a decision that was not its to
   * make. services/unanswered-orders.js is what acts on it.
   */
  'online_order_on_silence',
  'online_order_decide_after_minutes',
  /*
   * WHETHER A CUSTOMER IS TOLD THE KITCHEN IS BUSY.
   *
   * Owner: "have configuraiton option."
   *
   * Absent means ON, and that is the whole point of the default: the notice
   * already shows on every restaurant that runs table service, so a key that
   * defaulted off would switch a shipped behaviour off for every shop on the
   * day it merged. Only an explicit false hides it.
   *
   * A shop turning it off is not hiding a problem from customers. Some floors
   * genuinely run at capacity all evening by design, and a warning that is
   * always on is a warning nobody reads - worse than none, because it also
   * teaches them to ignore the one that means something.
   *
   * repositories/item.repository.js is what acts on it, and only a branch with
   * table service and tables can raise the notice at all.
   */
  'online_kitchen_notice',
  /* An aggregator rejects on its own timer and counts it against the shop, so
     a decision of ours landing after theirs is worse than none: the order is
     already gone and we have recorded the opposite. 0 means no such window. */
  'online_order_partner_window_minutes',
  /* [{ code, name, unit_label, address, delivery_note, ask_floor,
     price_adjust_percent, commission_percent, enabled }] - hotels, offices and
     anywhere else that is not the shop's own floor. The code is what a printed
     QR carries (/order/AZ100/venue/RC/123), so it has to outlive a rename of
     the building. See utils/partner-venues.js. */
  'partner_venues',
  /* Delivery, packing and service fees, keyed by FULFILMENT rather than by
     channel: what a shop charges depends on whether somebody drives the food
     somewhere, not on which app the order came through. */
  'channel_charges',
];

const GROUPS = {
  features: FEATURES,
  preferences: PREFERENCES,
  documents: DOCUMENTS,
  secrets: SECRETS,
  sharing: SHARING,
  tax: TAX,
  channels: CHANNELS,
};

/* key -> group, built once so lookups are not a scan per key */
const GROUP_OF = new Map();
for (const [group, keys] of Object.entries(GROUPS)) {
  for (const key of keys) {
    GROUP_OF.set(key, group);
  }
}

const groupOf = (key) => GROUP_OF.get(String(key)) || null;

/* Split an incoming payload into per-group objects. Keys we do not recognise
   are returned under `unknown` rather than dropped, so a caller can decide -
   silently discarding a setting is how a save appears to work and does not. */
const splitByGroup = (payload = {}) => {
  const out = {
    features: {},
    preferences: {},
    documents: {},
    secrets: {},
    sharing: {},
    tax: {},
    channels: {},
    unknown: {},
  };
  for (const [key, value] of Object.entries(payload || {})) {
    const group = groupOf(key);
    out[group || 'unknown'][key] = value;
  }
  return out;
};

module.exports = {
  GROUPS,
  groupOf,
  splitByGroup,
  FEATURES,
  PREFERENCES,
  DOCUMENTS,
  SECRETS,
  SHARING,
  CHANNELS,
  BRANCH_CREDENTIALS,
  CLEAR_SECRET,
  coerceFeatureToggle,
  featureToggleRepairs,
  secretUpdate,
  redactBranchSecrets,
  stripBranchSecrets,
};
