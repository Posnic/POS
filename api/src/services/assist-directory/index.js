'use strict';

const inventory = require('./inventory.json');
const { privateCredentialQuestion } = require('../ask-posnic-retrieval');
const { visibleExtensions } = require('../extension-directory');

const workflows = require('./workflows.json');
const words = (value) =>
  String(value)
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const ignore = new Set(
  'how can i do we what which where are is a an the for of to in pos posnic my all available registered list show me forms form fields field data structure filters filter page pages routes route screen screens find open reach access about use using there does have need on report reports please options supported'.split(
    ' '
  )
);
const tokens = (value) =>
  words(value)
    .split(' ')
    .filter((w) => !ignore.has(w))
    .map((w) => w.replace(/s$/, ''));
const title = (view) =>
  (view.form || view.source.split('/').pop().replace('.html', ''))
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ');
const supportGuide =
  'Open Help & feedback at the bottom of POS, enter your reply email and describe the issue. You can also email info@posnic.com.';
function rank(rows, terms, names) {
  return rows
    .map((row) => {
      const text = words(names(row));
      const parts = text.split(' ').map((w) => w.replace(/s$/, ''));
      return { row, score: terms.filter((t) => parts.includes(t)).length };
    })
    .filter((r) => !terms.length || r.score === terms.length)
    .map((r) => r.row);
}
const stockVerbPattern =
  /^((?:how|where) (?:(?:do|can) (?:i|we)|to) )([a-z]{3,6})(?= (?:the |my )?low ?[a-z]{4,6}\b)/;
// Normalize short navigation questions only when the whole destination is
// the current outlet's stock page. Keep item names and date filters intact.
function stockNavigation(text) {
  const destination = text
    .replace(/^hw /, 'how ')
    .replace(/^wher /, 'where ')
    .replace(/\blo (?=stock\b)/, 'low ')
    .replace(/\blow ([a-z]{4,6})\b/, stockPageSpelling)
    .replace(stockVerbPattern, stockNavigationVerb)
    .replace(/^(low stock(?: list| report| page)?) where$/, 'where is $1')
    .replace(/ (?:in|for|at) (?:my|our|this|the current) (?:shop|store|branch|outlet)$/, '')
    .replace(
      /^low ?stock (where|how) (?:can|do) (?:i|we) (see|find|check|view|open) (?:it|this)$/,
      '$1 can i $2 low stock'
    )
    .replace(/^(how|where) (i|we) (can|do) /, '$1 $3 $2 ')
    .replace(/^how (find|see|check|view|open) /, 'how to $1 ')
    .replace(/ (?:wats|whats) running low$/, ' what is running low');
  return (
    /^(?:(?:how|where) (?:to|(?:can|do) (?:i|we)) (?:find|see|check|view|open)|where is) (?:(?:the |my )?low ?stock(?: items| products| list| report| page)?|what is running low)$/.test(
      destination
    ) ||
    /^(?:how|where) (?:to|(?:do|can) (?:i|we)) (?:know|find out|find|see|check|view) (?:which|what) (?:items|products) (?:to (?:reorder|restock)|need (?:reordering|restocking|to be (?:reordered|restocked))|are (?:about|going) to run out)$/.test(
      destination
    ) ||
    /^how (?:to|(?:do|can) (?:i|we)) (?:check|know|find out) (?:if|whether) (?:i|we) need to (?:order|buy) more stock$/.test(
      destination
    )
  );
}

function directionQuestion(question) {
  // Strip courtesy phrases only around a question. "Show me low stock" still
  // asks for live data, and a branch or product name remains part of the query.
  // Keep product and outlet qualifiers in every script. Directory indexing
  // folds to ASCII, which would turn "low stock 茶" into a page request.
  const request = String(question)
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim()
    .replace(/^please /, '');
  if (stockNavigation(request.replace(/ please$/, ''))) return 'how to find low stock';
  return (
    request
      .replace(/^(?:(?:can|could|would) you (?:please )?)?(?:tell|show) me (?=where |how )/, '')
      // At the counter people often name the page before asking how to open it.
      // Only invert an explicit navigation question, never a plain data request.
      .replace(/^(.+?) (where to|how to) (find|check|see|view|open|access)$/, '$2 $3 $1')
      .replace(/^where s /, 'where is ')
      .replace(
        /^(?:which|what) (?:menu|screen|page|tab) (?:shows|lists|has|displays) /,
        'where can i see '
      )
      .replace(/^what (?:s|is) the way to (?:see|find|check) /, 'how to see ')
      .replace(/^where (?:do (?:i|we) go )?to /, 'where can i ')
      .replace(/ please$/, '')
      .replace(/ (?:in|on) posnic$/, '')
      .replace(/^(?:can (?:i|we) see )?where (.+) (is|are)$/, 'where $2 $1')
  );
}
const pageAccess = new Map(inventory.pageAccess);
const pageLabels = new Map(inventory.pages);
function canNavigate(user, route) {
  if (!user) return true;
  // The command palette folds the old register shortcut into the settings tab.
  const rule = pageAccess.get(route === 'settings/cashregister' ? 'registers' : route);
  if (!rule) return true;
  const { moduleAccessAllowed } = require('../../utils/access-resolver');
  return rule[1].split('||').some((verb) => moduleAccessAllowed(user, rule[0], verb));
}
const switches = new Map(
  require('../search-providers')
    .providers.filter((p) => p.feature)
    .map((p) => [p.route, p.feature])
);
switches.set('cashregister', 'cash_register_enable');
function permittedDirections(user, route, text, workflow, features) {
  if (!user) return text;
  const { moduleAccessAllowed } = require('../../utils/access-resolver');
  if (!canNavigate(user, route))
    return 'Ask your shop admin for access to ' + pageLabels.get(route) + '.';
  const key = switches.get(route.replace(/^settings\//, '').replace(/\/new$/, ''));
  if (
    key &&
    features?.[key] != null &&
    !/^(?:true|1|enable|enabled|yes|on)$/i.test(String(features[key]).trim())
  ) {
    const label = pageLabels.get(route);
    const next =
      canNavigate(user, 'settings/modules') && moduleAccessAllowed(user, 'setting', 'write')
        ? 'Open Settings → Features to turn it on.'
        : 'Ask your shop admin to turn it on.';
    return 'This outlet has ' + label + ' turned off.\n' + next;
  }
  if (
    workflow?.readOnlyGuide &&
    (!workflow.actionAccess.some((permission) => moduleAccessAllowed(user, ...permission)) ||
      (workflow.reportIntent &&
        !require('../ai-assist-product-ranking').canRead(user, workflow.reportIntent)) ||
      (workflow.posPermission &&
        user.access?.pos?.[workflow.posPermission] === false &&
        !require('../../utils/account-authority').moduleAdminType(user.usertype || user.role)))
  )
    return workflow.readOnlyGuide;
  return text;
}
function expiryDirections(question) {
  return /^(?:how (?:to|(?:do|can|should) (?:i|we))|where (?:do|can) (?:i|we)) (?:record|log|report|enter|write off|remove|mark) (?:an? |the |some )?(?:expired (?:items?|products?|stock|inventory)|(?:items?|products?|stock) (?:as expired|that (?:has|have) (?:expired|passed (?:its |their |the )?(?:expiry|expiration) dates?)))$/.test(
    directionQuestion(question)
  );
}
// Only route requests for directions. An instruction to edit a branch or
// a question about a customer's address must stay in its own workflow.
function branchDirections(topic) {
  const action = topic.replace(
    /^(?:where (?:do|can|should) (?:i|we)|how (?:to|(?:do|can|should) (?:i|we))|(?:can|could) you (?:tell|show) (?:me|us) (?:the steps|how) to) /,
    ''
  );
  if (action === topic) return;
  if (
    /^(?:add|create|open|set up) (?:(?:a|an|my|our|the) )?(?:(?:new|second|another|additional) )?(?:branch|outlet)(?: location)?$/.test(
      action
    )
  )
    return 'branch creation guide';
  const field = action
    .replace(/^(?:configure|set up|set|edit|update|change|find) /, '')
    .replace(/^(?:my|our|the|this) /, '')
    .replace(/ (?:for|in|at|of) (?:my|our|the|this) (?:shop|store|branch|outlet|system)$/, '')
    .replace(/ settings?$/, '');
  if (/^(?:(?:shop|store|branch|outlet|business) )?(?:currency|time ?zone)$/.test(field))
    return field.endsWith('currency') ? 'branch currency guide' : 'branch timezone guide';
  if (/^(?:shop|store|business|branch|outlet|printing) address$/.test(field))
    return 'branch address guide';
}

// General checkout instructions only. Keep identified bills, vendor payments
// and commands in their own lookup, payment and printing workflows.
// Match a whole request for retail instructions. Keep real baskets, named
// invoices, amounts and mixed instructions with their transaction handlers.
function retailCheckoutDirections(topic) {
  const request =
    /^(?:how (?:to|(?:do|can|should) (?:i|we))|where (?:do|can) (?:i|we)|steps to) (.+)$/.exec(
      topic
    )?.[1];
  if (!request) return;
  if (
    /^(?:check|find|view|see|open) (?:the )?(?:sale |sales )?payment (?:history|transactions|report)$/.test(
      request
    )
  )
    return 'sale payment history';
  if (
    /^(?:do (?:the )?billing|bill (?:a |the )?customer)$/.test(request) ||
    (topic.startsWith('where ') &&
      /^(?:make|create|add|start|record|enter) (?:a )?(?:new )?(?:sale|bill|sales invoice)$/.test(
        request
      ))
  )
    return 'retail sale entry';
  if (
    /^(?:park|hold|pause|resume|retrieve) (?:a |the )?(?:parked |held )?(?:sale|bill|cart|transaction)$/.test(
      request
    )
  )
    return 'park and resume checkout';
  if (
    /^(?:sell|(?:record|create|make|complete) (?:a )?(?:sale|bill)) without (?:taking |collecting )?payment$/.test(
      request
    )
  )
    return 'unpaid checkout options';
  if (
    /^(?:sell on credit|(?:make|create|record|enter) (?:a )?(?:credit sale|sale on credit))$/.test(
      request
    )
  )
    return 'credit checkout directions';
  if (
    /^(?:sell|(?:record|make|create) (?:a )?sale) (?:when|if|with) (?:stock is zero|no stock|zero stock|an? (?:item|product) is out of stock)$/.test(
      request
    )
  )
    return 'empty stock checkout';
  if (
    /^(?:split(?: (?:the |a )?(?:payment|tender)|(?= between ))|(?:do|take|accept|record|process|make) (?:a )?split (?:payment|sale))(?: (?:by|between|using|with) (?:cash|card|upi)(?: and (?:cash|card|upi)){1,2})?$/.test(
      request
    )
  )
    return 'split checkout directions';
  const tender =
    /^(?:pay (?:via|by|with|in)|accept|take) (cash|card|upi)$/.exec(request) ||
    /^(?:take|accept|record|process|enter) (?:a |the )?(?:(cash|card|upi) payment|payment (?:via|by|with|in) (cash|card|upi))$/.exec(
      request
    ) ||
    /^(?:make|record|create|complete|enter|process) (?:a |an )?(?:(card|upi) sale|(?:sale|bill) (?:by|via|with|using) (card|upi))$/.exec(
      request
    );
  const method = tender?.[1] || tender?.[2];
  return method && method + ' checkout directions';
}

function checkoutDirections(topic) {
  if (
    /\d/.test(topic) ||
    !/^(?:how|where|can i|could i|is it possible|i received)\b/.test(topic) ||
    /\b(?:purchase|supplier|vendor|number|named|reference|id|email|send|discount|tax|printer offline|refund|return|previous|last|yesterday|today|online|wallet|report|split|credit note)\b/.test(
      topic
    )
  )
    return null;
  if (/\b(?:bill|invoice|receipt|sale)\b/.test(topic)) {
    if (
      /\b(?:paper size|size of (?:the )?(?:(?:invoice|receipt) )?paper|paper width)\b/.test(
        topic
      ) &&
      /\b(?:change|set|adjust|choose|select|configure)\b/.test(topic)
    )
      return 'receipt paper format';
    if (
      /\b(?:printout|print|reprint|printed copy)\b/.test(topic) &&
      !/\b(?:cannot|not|failed|unable|twice|blank|faded|issue|problem)\b/.test(topic)
    ) {
      if (/\b(?:parked|held|on hold)\b/.test(topic)) return 'parked receipt guidance';
      if (/\b(?:settled|paid|completed)\b/.test(topic)) return 'paid receipt guidance';
    }
    if (
      /\b(?:create|make|issue|save|complete)\b/.test(topic) &&
      /\b(?:without (?:selecting |choosing |adding )?(?:a )?customer|no customer (?:is )?(?:chosen|selected))\b/.test(
        topic
      )
    )
      return 'walk in billing';
  }
  if (
    /\b(?:where|how)\b/.test(topic) &&
    /\bchange\b/.test(topic) &&
    /\b(?:more cash|cash back|change due|cash change|overpaid in cash)\b/.test(topic)
  )
    return 'cash change directions';
  if (
    /^how (?:to|(?:do|can|should) (?:i|we)) (?:take|accept|process|record|enter) (?:a )?partial payments?(?: (?:on|for) (?:a |an )?(?:sale|bill|invoice))?$/.test(
      topic
    )
  )
    return 'partial sale payment';
  return null;
}
// Match complete concepts, not a single keyword. If two guides qualify,
// leave the question for the ordinary multi-step or clarification path.
const helpWorkflows = workflows.filter((w) => w.helpTerms);
const settingsGuides = helpWorkflows.filter(
  (w) => w.contextWords && w.page.startsWith('settings/')
);
const approvalGuides = helpWorkflows.filter((w) => w.contextWords && w.page === 'onlineorders');
function approvalGuide(question) {
  return matchedGuide(directionQuestion(question), false, approvalGuides);
}
// Fully scoped guides may mention reports or transactions excluded from general navigation.
const scopedGuides = helpWorkflows.filter(
  (w) => w.contextWords && (['users', 'quickreport'].includes(w.page) || w.reportIntent)
);
const invoiceGuides = helpWorkflows.filter((w) => w.page === 'invoices' && w.contextWords);
function workflowDirections(topic) {
  const invoiceGuide = matchedGuide(
    topic.replace(/^(?:can|could) (i|we) /, 'how can $1 '),
    false,
    invoiceGuides
  );
  if (invoiceGuide) return invoiceGuide;
  const scopedGuide = matchedGuide(topic, false, scopedGuides);
  if (scopedGuide) return scopedGuide;
  if (
    !/^(?:how|where|can (?:i|we)|could (?:i|we)|is there a way)\b/.test(topic) ||
    /\d|\b(?:not|cannot|failed|missing|error|broken|offline|supplier|purchase|receipt|refund|yesterday|today|profit|cost|costs|online|report|orders|sales history|shipping|parcel|delivery|discount|tax|fails|without)\b/.test(
      topic
    )
  )
    return null;
  return matchedGuide(topic, false);
}
// Some instructions concern access changes. Require the full task to fit
// the guide so a reference to payroll or another record cannot redirect it.
const guideVocabulary = new Map(
  helpWorkflows
    .filter((w) => w.contextWords)
    .map((w) => [w, new Set([...w.contextWords, ...w.helpTerms.flat().join(' ').split(' ')])])
);
function guideTask(w, topic) {
  const vocabulary = guideVocabulary.get(w);
  if (!vocabulary) return topic;
  const task = topic.replace(
    /^(?:(?:how|where) (?:(?:do|can|should) (?:i|we)|to)|is there a way to) /,
    ''
  );
  if (
    task === topic ||
    !task.split(' ').every((word) => /^(?:an?|the)$/.test(word) || vocabulary.has(word))
  )
    return null;
  return task;
}
function matchedGuide(topic, purchases, candidates = helpWorkflows) {
  const matches = candidates.filter((w) => {
    if ((w.page === 'purchaseorders') !== purchases) return false;
    const task = guideTask(w, topic);
    if (!task) return false;
    const padded = ' ' + task + ' ';
    const contains = (term) => padded.includes(' ' + term + ' ');
    return !w.excludeTerms?.some(contains) && w.helpTerms.every((group) => group.some(contains));
  });
  return matches.length === 1 ? matches[0].aliases[0] : null;
}
function alternateSupplier(topic) {
  return (
    /^(?:(?:where|how) (?:do|can|should) (?:i|we)|how to|can (?:i|we)) (?:add|use|link|assign|select|choose) (?:another|a second|a different|an alternate|an alternative|multiple|two) (?:supplier|vendor)s? (?:for|to|on) [a-z0-9 ]+$/.test(
      topic
    ) &&
    !/\b(?:and|then|invoice|bill|return|order|payment|price|cost|compare|contact|email|send|delete|customer|report)\b/.test(
      topic
    )
  );
}
// Recognize a receiving error stated before the question. Keep the quantity
// context so an unrelated receipt or an instruction to change data cannot match.
const receivingGuides = helpWorkflows.filter((w) => w.page === 'purchaseorders' && w.contextWords);
function receivingCorrection(topic) {
  // Move a short first-person problem statement after the question so
  // the same workflow vocabulary checks both clauses in full.
  const normalized = topic.replace(
    /^(?:i|we) (.{1,100}?) ((?:how|where) (?:do|can|should) (?:i|we) .+)$/,
    '$2 $1'
  );
  return matchedGuide(normalized, true, receivingGuides);
}
// Handle general supplier instructions before sales returns or customer names
// can absorb the words "return" and "purchase history".
function purchaseDirections(req, question) {
  if (privateCredentialQuestion(question)) return null;
  const topic = directionQuestion(question);
  const correction = receivingCorrection(topic);
  if (correction) return pageDirections(question, req.user, req.assistFeatureValues, correction);
  if (
    !/^(?:how|where|can (?:i|we)|could (?:i|we)|is it possible|what can i do)\b/.test(topic) ||
    /\d|\b(?:customer|sales|sold|latest|last|today|yesterday|this week|number|ref|send to|email|delete|cancel|refund|pay|payment|paid|unpaid|amount|total|match|compare|edit|change)\b/.test(
      topic
    )
  )
    return null;
  const destination = alternateSupplier(topic)
    ? 'alternate item supplier'
    : matchedGuide(topic, true);
  return destination
    ? pageDirections(question, req.user, req.assistFeatureValues, destination)
    : null;
}

// One missed, repeated or transposed keystroke in a stock page request.
// Never apply spelling changes to a product name, SKU or write action.
function navigationSpelling(word, target) {
  if (word === target) return true;
  for (let i = 0; i < target.length; i++) {
    const before = target.slice(0, i);
    const after = target.slice(i + 1);
    if (
      (i > 0 && word === before + after) ||
      word === before + target[i] + target.slice(i) ||
      (after && word === before + after[0] + target[i] + after.slice(1))
    )
      return true;
  }
  return false;
}

function stockNavigationVerb(_, prefix, verb) {
  return (
    prefix + (['check', 'find', 'open', 'view'].find((v) => navigationSpelling(verb, v)) || verb)
  );
}

function stockPageSpelling(original, word) {
  return word !== 'sock' && navigationSpelling(word, 'stock') ? 'low stock' : original;
}

function directionDestination(question) {
  if (expiryDirections(question)) return 'expired stock entry';
  const topic = directionQuestion(question);
  if (alternateSupplier(topic)) return 'alternate item supplier';
  const guideTopic = checkoutDirections(topic) || workflowDirections(topic);
  if (guideTopic) return guideTopic;
  const task = topic.replace(
    /^(?:where (?:do|can|should) (?:i|we)|how (?:to|(?:do|can|should) (?:i|we))|(?:in )?which (?:section|page|screen) (?:do|can) (?:i|we)) /,
    ''
  );
  if (
    task !== topic &&
    /^(?:edit|change|update|correct) (?:the |a |my )?(?:(?:customer|client)(?: s)? (?:phone|mobile)(?: number)?|(?:phone|mobile)(?: number)? (?:of|for) (?:a |the )?(?:customer|client))$/.test(
      task
    )
  )
    return 'customer phone editing';
  if (
    (task !== topic &&
      /^(?:export|download) (?:my |our |the |all )?(?:customers|clients|(?:customer|client) (?:list|directory))(?: (?:as |to )?(?:a )?csv)?$/.test(
        task
      )) ||
    /^can (?:i|we) get (?:my |our |the )?(?:customer|client) (?:list|directory) exported(?: for (?:me|us))?$/.test(
      topic
    )
  )
    return 'customer list export';
  if (
    task !== topic &&
    /^(?:set|set up|configure|change|edit|update|enable|choose|select) (?:(?:a|my|our|the) )?default tax(?: rate)?(?: for new (?:items|products))?$/.test(
      task
    )
  )
    return 'new item tax defaults';
  const branch = branchDirections(topic);
  if (branch) return branch;
  if (
    /^(?:where (?:do|can|should) (?:i|we)|how (?:to|(?:do|can) (?:i|we))|(?:in )?which (?:page|section|screen) (?:do|can) (?:i|we)) (?:configure|set up|enable|add|enter|change|update) (?:my |our |the |branch )*upi(?: id| payments?)?$/.test(
      topic
    )
  )
    return 'branch upi setup';
  const serviceSetup = topic.replace(
    /^(?:how (?:to|(?:do|can|should) (?:i|we))|can (?:i|we)|(?:i|we) (?:need|want) to) /,
    ''
  );
  if (
    serviceSetup !== topic &&
    /^(?:configure|add|create|set up|sell) (?:a |a new )?service(?: item)?(?: here)?(?: (?:without (?:tracking|monitoring)|(?:that|which) (?:does not|doesn t|won t|will not) (?:track|monitor)) (?:inventory|stock)(?: levels| quantities)?)?$/.test(
      serviceSetup
    )
  )
    return 'service item setup';
  if (
    /^how (?:to|(?:do|can) (?:i|we)) (?:record|add|enter|log|post) (?:an? )?(?:(?!purchase |supplier |item |product )[a-z]+ )?expense$/.test(
      topic
    )
  )
    return 'expense entry';
  if (
    /^(?:what (?:happens|will happen) if (?:i|we) (?:close|shut|dismiss) (?:the |my )?restock basket|if (?:i|we) (?:close|shut|dismiss) (?:the |my )?restock basket what (?:happens|will (?:happen|occur)))$/.test(
      topic
    )
  )
    return 'close restock basket';
  if (
    /^how (?:to|(?:do|can) (?:i|we)) (?:restock|replenish|add (?:more )?stock to) (?:an? (?:item|product)|items|products)$/.test(
      topic
    )
  )
    return 'low stock';
  if (
    /^(?:how (?:to|(?:do|can) (?:i|we))|where (?:do|can) (?:i|we)) (?:set(?: up)?|configure) (?:a |the |my )?low stock alerts?(?: for (?:an item|a product))?$/.test(
      topic
    ) ||
    /^(?:how (?:to|(?:do|can) (?:i|we))|where (?:do|can) (?:i|we)) (?:set|change|edit|adjust|update) (?:the |an? (?:item|product) s )?(?:(?:low )?stock alert level|reorder point)(?: for (?:an item|a product))?$/.test(
      topic
    )
  )
    return 'item reorder point';
  // Match the whole destination. Keep product names, dates and other qualifiers
  // intact so requests for business data cannot silently become page directions.
  const destination = topic
    .replace(/^(how (?:to|(?:do|can) (?:i|we))) tell (?=(?:if|whether) stock is low$)/, '$1 check ')
    .replace(/^where (?:do|can) (?:i|we) go for /, 'where can i find ')
    .replace(stockVerbPattern, stockNavigationVerb)
    .replace(
      /^((?:how|where) (?:(?:do|can) (?:i|we)|to)) (?:look for|pull up|get a list of) /,
      '$1 find '
    )
    .match(
      /^(?:how (?:to|(?:do|can) (?:i|we)) (?:find|check|see|view|reach|open|access|get to)|where (?:(?:do|can) (?:i|we) (?:find|check|see|view|open|access)|is|are)) (?:the |my |an? )?(.+?)(?: page| screen)?$/
    )?.[1];
  // Informal questions can name a stock condition instead of the page.
  // Only accept an unqualified condition after a request for directions.
  const condition =
    destination || topic.match(/^how (?:to|(?:do|can) (?:i|we)) (?:know|get) (.+)$/)?.[1];
  if (/^(?:no stock (?:items|products)|(?:items|products) with no stock)$/.test(destination))
    return 'out of stock items';
  if (!condition) return null;
  const subject = condition
    .replace(/^lowstock\b/, 'low stock')
    // Limit typo correction to the stock page, never product names or SKUs.
    .replace(
      /^low ([a-z]{4,6})(?= (?:list|report|alerts?|option|items|products)$|$)/,
      stockPageSpelling
    )
    .replace(/^low stock (?:option|menu|button|tab)$/, 'low stock')
    .replace(/ (?:in (?:my|our) (?:shop|store|branch|outlet)|on mobile|in (?:the )?pos)$/, '')
    .replace(/ (?:page|screen)$/, '');
  // Strip the list prefix only for stock navigation. The whole condition
  // still needs to match, including any remaining outlet or date qualifier.
  const stock = require('../ai-assist-stock-snapshot').stockCondition(
    subject.replace(/^list of /, '')
  );
  if (stock?.below) return 'items below minimum stock';
  if (stock?.exact) return 'items at minimum stock';
  if (
    (destination &&
      /^(?:stock alerts?|(?:all (?:the )?)?low stock (?:products|items|skus))$/.test(subject)) ||
    /^(?:what to (?:refill|replenish|restock|reorder)|(?:less|low) stock (?:items|products)|(?:what )?stock (?:is )?(?:getting over|running out))$/.test(
      subject
    ) ||
    /^(?:low stocks?|(?:if |whether )?stock is low)$/.test(subject) ||
    /^(?:what(?: ?s| is)|(?:(?:which|what) )?(?:items|products)(?: (?:are|that are))?) (?:running low(?: on stock)?|low (?:in|on) stock)$/.test(
      subject
    ) ||
    stock
  )
    return 'low stock';
  return destination ? subject : null;
}
function mobileReport(question, user, destination = directionDestination(question)) {
  if (!destination) return null;
  const guide = workflows.find((w) => w.aliases.includes(destination));
  const access = pageAccess.get(guide?.page);
  if (!user || !access || !guide?.mobileReport) return null;
  return canNavigate(user, guide.page) ? guide.mobileReport : null;
}
function paymentDirections(user, features, day, payment) {
  const { method, basis, modes } = payment;
  const dates = ['today', 'yesterday'].includes(day)
    ? day
    : day.startsWith('last_')
      ? day.replace('_', ' ')
      : 'this ' + day;
  const name = method === 'upi' ? 'UPI' : method;
  const only = basis === 'receipts';
  const salesReport = only && !method;
  const detail = only
    ? !method
      ? payment.count
        ? 'Count each recorded bill once, even if the payment was split.'
        : 'Check the total after returns for this branch.'
      : payment.count
        ? 'Count paid ' + name + '-only bills. Skip split payments.'
        : 'Total paid ' + name + '-only bills after returns. Skip split payments.'
    : modes
      ? 'Add the ' + modes.join(' and ') + ' portions once, including split payments.'
      : 'Include the ' +
        name +
        ' portion of split payments ' +
        (basis === 'gross' ? 'before refunds.' : 'after returns.');
  return permittedDirections(
    user,
    salesReport ? 'salereport' : 'paymentreport',
    'Open ' + (salesReport ? 'Sales Report' : 'Payment Report') + ' for ' + dates + '.\n' + detail,
    null,
    features
  );
}

function groupingDirections(user, features, day, group) {
  if (!/^(?:today|yesterday|(?:last_)?(?:week|month|year))$/.test(day)) return null;
  if (group === 'employee_performance') return counterDirections(user, features, day, true);
  const dates = /^(week|month|year)$/.test(day) ? 'this ' + day : day.replace('_', ' ');
  if (group === 'payment_mix')
    return permittedDirections(
      user,
      'paymentreport',
      'Open Payment Report for ' + dates + '.\nCompare the amounts by payment method.',
      null,
      features
    );
  if (group === 'hourly_sales')
    return permittedDirections(
      user,
      'salereport',
      'Open Sales Report for ' + dates + '.\nGroup the bills by hour and add the sales amounts.',
      null,
      features
    );
  const text = {
    customer_breakdown:
      'Open Sales Report for ' + dates + '.\nUse Choose customer to filter the receipt list.',
    outlet_comparison:
      'Open Sales Report for ' +
      dates +
      ' in each assigned branch.\nCompare totals in the same currency.',
    category_performance:
      'Open Category Reports for ' + dates + '.\nCompare sales by category for the same branch.',
  }[group];
  return text && permittedDirections(user, 'salereport', text, null, features);
}

function counterDirections(user, features, day, byEmployee, request) {
  if (!/^(?:today|yesterday|(?:last_)?(?:week|month|year))$/.test(day)) return null;
  if (request?.units || request?.bestSelling) {
    const step = request.units
      ? 'Add the quantities on all receipt lines. A line with three units counts as three.'
      : 'Total the quantities for each product across receipts. The highest total is the bestseller.';
    return permittedDirections(
      user,
      'salereport',
      'Open Sales Report for ' + day + ' at this branch.\n' + step,
      null,
      features
    );
  }
  const page = byEmployee
    ? 'Open Employee Reports → Sales by employee.'
    : 'Open Sales Report and select Filter.';
  let next;
  if (day === 'today' || day === 'yesterday') {
    const label = day === 'today' ? 'Today' : 'Yesterday';
    next =
      'Choose ' +
      label +
      (byEmployee ? ' for the same branch.' : ' for this branch, then select Apply.');
  } else {
    const dates = day.startsWith('last_') ? day.replace('_', ' ') : 'this ' + day;
    next = 'Set the dates for ' + dates + ', then select Apply.';
  }
  return permittedDirections(
    user,
    byEmployee ? 'userreport' : 'salereport',
    page + '\n' + next,
    null,
    features
  );
}

function pageDirections(question, user, features, destination = directionDestination(question)) {
  if (destination) {
    const guide = workflows.find((w) => w.aliases.includes(destination));
    if (guide)
      return permittedDirections(
        user,
        guide.page,
        guide.directions || guide.guide,
        guide,
        features
      );
    const lookup = {
      client: 'customers',
      vendor: 'suppliers',
      product: 'items',
      sale: 'sales history',
      bill: 'sales history',
    };
    // Menu labels can be reused under Settings. An explicit list or
    // settings qualifier selects the section. Never guess a create form.
    const setting = destination.match(/^(.+?) (?:in settings|settings)$/)?.[1];
    if (setting) {
      const settings = inventory.pages.filter(
        ([route, name]) =>
          route.startsWith('settings/') && [setting, setting + 's'].includes(words(name))
      );
      if (settings.length === 1) {
        const [route, name] = settings[0];
        return permittedDirections(
          user,
          route,
          'Open Settings → ' + name + '.',
          undefined,
          features
        );
      }
    }
    const noun = destination.replace(/ list$/, '').replace(/s$/, '');
    const labels = Object.hasOwn(lookup, noun)
      ? [lookup[noun]]
      : [destination, destination.replace(/ list$/, ''), noun + 's'];
    const pages = inventory.pages.filter(([, name]) => labels.includes(words(name)));
    const describe = ([route, name]) =>
      permittedDirections(
        user,
        route,
        route.startsWith('settings/')
          ? 'Open Settings → ' + name + '.'
          : 'Open ' + name + ' from the POS menu.',
        undefined,
        features
      );
    if (pages.length === 1) return describe(pages[0]);
    if (pages.length > 1) {
      const main = pages.filter(([route]) => !route.includes('/'));
      if (main.length === 1) {
        const settingsPage = pages.find(([path]) => path.startsWith('settings/'));
        if (settingsPage?.[0] === 'settings/cashregister') return describe(settingsPage);
        if (settingsPage && !destination.endsWith(' list')) {
          const visible = [main[0], settingsPage].filter(([route]) => canNavigate(user, route));
          if (visible.length) return [...new Set(visible.map(describe))].join('\n');
        }
        return describe(main[0]);
      }
      return 'Which page do you need? Include the section name as well as the page label.';
    }
  }
  return null;
}
// The header lists assigned outlets even for staff without branch administration.
// Never infer the active register, expose branch names or switch on the user's behalf.
function branchSwitcher(question, mobile) {
  const text = directionQuestion(question);
  const missing =
    /^why (?:is (?:my |the )?(?:branch|outlet) (?:switcher|selector|picker) (?:missing|hidden)|(?:can t|cant|cannot) (?:i|we) (?:change|switch) (?:branches|outlets))$/.test(
      text
    );
  if (missing)
    return 'You need at least two assigned outlets.\nCheck for a fixed billing window or an open register.';
  const action = text.replace(
    /^(?:(?:how|where) (?:(?:can|do|should) (?:i|we)|to)|can (?:i|we)|where is) /,
    ''
  );
  if (action === text) return;
  const task = action.replace(
    / (?:with (?:an? |my |the )?open (?:cash )?(?:register|till)|while (?:my |the )?(?:register|till) is open)$/,
    ''
  );
  if (
    !/^(?:(?:switch|change|select|choose) (?:to |between )?(?:(?:my|our|the|a|an) )?(?:(?:active|current|different|another) )?(?:branch|branches|outlets?)|(?:the |my )?(?:outlet|branch) (?:switcher|selector|picker))$/.test(
      task
    )
  )
    return;
  if (task !== action)
    return 'An open register blocks switching.\nFinish your shift and close your own till before you switch.';
  return (
    (mobile
      ? 'In web POS, select the outlet name in the top bar.'
      : 'Select the outlet name in the top bar.') +
    '\nSearch for your assigned outlet and select it.'
  );
}

// The About dialog reads the client version. A paired desktop and its
// server can run different releases, so never substitute the server build.
function productGuide(req, question, env = process.env) {
  const topic = words(question)
    .replace(
      /^(?:(?:can|could) you (?:please )?(?:tell|show) me |i (?:need|want) to know |please )/,
      ''
    )
    .replace(
      /^(?:(?:how|where) (?:(?:can|do|should) (?:i|we)|to) |where (?:is|are) |where to )/,
      ''
    )
    .replace(/^(?:find|view|see|open|check|show|display|access|locate) (?:me )?/, '')
    .replace(/^(?:my|our|the|this|current) /, '');
  const mobile = req.body?.client?.surface === 'mobile';
  const switchHelp = branchSwitcher(question, mobile);
  if (switchHelp) return { answer: switchHelp };
  if (
    /^(?:(?:what|which) (?:is )?(?:the |my |our )?)?(?:(?:posnic |pos )?(?:app |desktop |server |software )?version|version of (?:the |my )?(?:app|posnic|pos|software))(?: (?:am i|are we|i m|i am|we re) (?:running|using))?$/.test(
      topic
    )
  ) {
    if (mobile)
      return {
        answer:
          'Open your device settings and find Posnic in the list of apps.\nCheck the installed version in the app details.',
      };
    return {
      tool: 'about',
      answer: 'Open About Posnic in the footer.\nCheck the server version or desktop version.',
    };
  }
  if (
    !/^(?:posnic )?(?:cloud (?:plan|account|subscription)|subscription plan|subscription)(?: details| status| information)?$/.test(
      topic
    )
  )
    return;
  if (!require('../../utils/account-authority').installationOwner(req.user))
    return { answer: 'Ask the installation owner to check the Cloud plan.' };
  const runtime = require('../../utils/runtime-info');
  if (!runtime.hasAccount(env, runtime.resolveMode(env)))
    return {
      answer: 'Cloud account details are unavailable here.\nCheck your Cloud shop’s profile menu.',
    };
  return {
    answer:
      (mobile ? 'In web POS, open' : 'Open') +
      ' your profile menu.\nSelect Cloud Account to view your plan.',
    ...(!mobile && { tool: 'cloud_account' }),
  };
}

async function trackingDirections(req, workflow) {
  const { branchId, licenseId } = req.tenantContext;
  const branch = await req.db
    .collection('branches')
    .findOne(
      { _id: branchId, license: licenseId },
      { projection: { stock_management: 1, stock_management_log: 1 } }
    );
  if (!branch) return 'Check your current outlet before opening stock records.';
  if (branch.stock_management === false) {
    const { moduleAccessAllowed } = require('../../utils/access-resolver');
    return (
      'Stock tracking is off at this outlet.\n' +
      (['read', 'write'].every((verb) => moduleAccessAllowed(req.user, 'setting', verb))
        ? 'Open Core Settings → Inventory and turn on Track Inventory.'
        : 'Ask your shop admin to turn on Track Inventory.')
    );
  }
  if (workflow.page === 'stocklogs' && branch.stock_management_log === false)
    return 'Stock logging is off at this outlet.\nInventory logs may be missing recent adjustments.';
  return workflow.guide;
}

// Attendance is a personal header action. A register close or a manager's
// timecard correction must not be interpreted as a request for these steps.
const attendanceControls = inventory.operations.filter(
  ([method, path]) => method === 'post' && /^\/shifts\/clock-(?:in|out)$/.test(path)
);
function attendanceControl(question) {
  const topic = directionQuestion(question);
  const task = topic.replace(
    /^(?:(?:how|where) (?:to|(?:do|can|should) (?:i|we))|can (?:i|we)) /,
    ''
  );
  if (task === topic) return;
  const action = task.replace(
    / without (?:closing|affecting) (?:(?:my|the|another|any|a different|someone else s) )?(?:cash )?(?:registers?|drawers?|tills?)$/,
    ''
  );
  const direction = /^(?:clock in|punch in|(?:start|begin) (?:my |the |a )?shift)$/.test(action)
    ? 'in'
    : /^(?:clock out|punch out|(?:finish|end) (?:my |the |a )?shift)$/.test(action)
      ? 'out'
      : null;
  if (direction)
    return attendanceControls.find(([, path]) => path === '/shifts/clock-' + direction);
}
async function attendanceDirections(req, control) {
  const { branchId, licenseId } = req.tenantContext;
  const outlet = await req.db
    .collection('branches')
    .findOne({ _id: branchId, license: licenseId }, { projection: { staff_shifts_enable: 1 } });
  if (!outlet) return 'Check your current outlet before using the time clock.';
  if (outlet.staff_shifts_enable === false)
    return 'Workforce is off at this outlet.\nAsk your shop admin about recording your shift.';
  const button = control[1].endsWith('-out') ? 'Clock Out' : 'Clock In';
  const location =
    req.body?.client?.surface === 'mobile'
      ? 'In desktop POS, use the clock icon'
      : 'Select the clock icon in the top bar';
  const result = button === 'Clock Out' ? 'ends' : 'starts';
  return (
    location + ' → ' + button + '.\nThis ' + result + ' your shift without changing any registers.'
  );
}

// The audit records selected events, not successive versions of a saved sale.
// Leave live queries, identifiers and requests to change a bill to their tools.
function saleHistoryGuide(question, req, insights) {
  const topic = directionQuestion(question);
  const start =
    /^(?:(?:how|where) (?:(?:can|do|could) (?:i|we)|to)|(?:can|could) (?:i|we)) (?:see|view|check|track|review|find(?: out)?) |^does (?:posnic|pos) (?:track|keep|record) /;
  if (!start.test(topic)) return;
  const request = topic.replace(start, '');
  const period = request.match(/ (today|yesterday|(?:this|last) (?:week|month))$/);
  const subject = period ? request.slice(0, period.index) : request;
  const history =
    /^(?:(?:all |every |the )?(?:edits?|changes?) (?:made )?to|(?:a |the )?(?:complete |full )?(?:edit history|change history|audit trail|history of (?:changes|edits)) (?:of|for|to)|who (?:edited|changed|updated)) (?:a |the |my )?(?:sales?|bills?|receipts?)$/;
  if (!history.test(subject)) return;
  const scope = 'Posnic records events like refunds and price overrides, but not every sale edit.';
  if (!req.assistAccess.cloud || !insights || !require('../ai-assist-staff-activity').allowed(req))
    return scope + '\nAsk your shop admin to check the recorded events for that sale.';
  return (
    scope +
    '\nAsk “Show the operational audit for ' +
    (period?.[1] || 'today') +
    '” to review outlet activity.'
  );
}

// A register session, not the active till, identifies where an older sale was made.
function saleRegisterGuide(question) {
  const topic = directionQuestion(question);
  const start =
    /^(?:how|where) (?:(?:can|do|could) (?:i|we)|to) (?:see|find(?: out)?|check|tell|identify) (?:which |what |the )?(?:cash )?(?:register|till) /;
  if (!start.test(topic)) return false;
  const relation = topic.replace(start, '');
  return (
    /^(?:a|the|my) (?:sale|bill|receipt|transaction) was (?:made|issued|processed|recorded|rung up) (?:on|at)$/.test(
      relation
    ) ||
    /^(?:was used for|processed|recorded|issued) (?:a|the|my) (?:sale|bill|receipt|transaction)$/.test(
      relation
    )
  );
}

function arabicLowStockHelp(question) {
  const text = String(question)
    .normalize('NFKC')
    .replace(/[\u0640\p{M}]/gu, '')
    .replace(/[أإآ]/gu, 'ا')
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/[؟?!.]+$/u, '')
    .trim();
  return /^(?:من فضلك )?(?:(?:اين|وين) (?:يمكنني ان |اقدر )?(?:اجد|الاقي|اشوف|ارى|افتح)|كيف (?:يمكنني |اقدر )?(?:اعرف|اتحقق من|اراجع|اشوف|اجد|ارى|افتح)) (?:صفحة |قائمة |تقرير )?(?:المخزون (?:المنخفض|القليل)|الاصناف (?:التي اوشكت على النفاد|منخفضة المخزون)|المنتجات منخفضة المخزون|low stock)$/iu.test(
    text
  );
}

async function answer(req, question, extensions = visibleExtensions) {
  if (privateCredentialQuestion(question)) return null;
  if (arabicLowStockHelp(question)) {
    const workflow = workflows.find((w) => w.aliases.includes('low stock'));
    if (!workflow) return null;
    const readOnlyGuide = 'افتح المخزون المنخفض (Low Stock) للفرع الحالي.';
    return permittedDirections(
      req.user,
      workflow.page,
      readOnlyGuide + '\nللطلب، اختر Restock بجانب الصنف.',
      { ...workflow, readOnlyGuide },
      req.assistFeatureValues
    );
  }
  // Match configuration instructions only when the entire task is covered.
  // A request to print a specific bill still belongs to the receipt workflow.
  const settings = matchedGuide(
    directionQuestion(question).replace(/^(?:can|could) (?:i|we) /, 'how to '),
    false,
    settingsGuides
  );
  if (settings) return pageDirections(question, req.user, req.assistFeatureValues, settings);
  if (saleRegisterGuide(question)) {
    const prefix = req.body?.client?.surface === 'mobile' ? 'In web POS, open ' : 'Open ';
    return permittedDirections(
      req.user,
      'registerreport',
      prefix +
        'Register Report for the closing date (opening date if still open).\nChoose a register name and match the sale ID in the Sale column.',
      null,
      req.assistFeatureValues
    );
  }
  const attendance = attendanceControl(question);
  if (attendance) return attendanceDirections(req, attendance);
  const helpTopic = directionQuestion(question);
  if (!req.assistAccess?.restaurant && req.body?.client?.surface !== 'mobile') {
    const retail = retailCheckoutDirections(helpTopic);
    if (retail) return pageDirections(question, req.user, req.assistFeatureValues, retail);
  }
  const destination = workflowDirections(helpTopic);
  const trackingGuide =
    destination && helpWorkflows.find((w) => w.requiresTracking && w.aliases.includes(destination));
  if (trackingGuide) {
    const guide = pageDirections(question, req.user, req.assistFeatureValues, destination);
    return guide === trackingGuide.guide ? trackingDirections(req, trackingGuide) : guide;
  }
  if (
    req.assistAccess?.state === 'community' &&
    !req.assistAccess.cloud &&
    require('../ai-assist-customer-visits').multiMethodRequest(question)
  )
    return pageDirections(question, req.user, req.assistFeatureValues, 'customer payment methods');
  if (
    req.assistAccess?.state === 'community' &&
    !req.assistAccess.cloud &&
    require('../ai-assist-team-metrics').productivity(question)
  )
    return pageDirections(question, req.user, req.assistFeatureValues, 'cashier activity measures');
  if (
    /\b(contact|reach|email|get in touch with)\s+(?:posnic\s+|your\s+|the\s+)?support\b|\b(report|submit|file|raise)\s+(?:an? |this )?(bug|issue|support ticket)\b/i.test(
      question
    )
  )
    return req.body?.client?.surface === 'mobile' || /^contact support[.!?]*$/i.test(question)
      ? null
      : supportGuide;
  const asking =
    /^(?:please\s+)?(?:why|what|which|where|how|list|show|find|are there|is there|tell me)\b/i.test(
      question
    );
  if (!asking) return pageDirections(question, req.user, req.assistFeatureValues);
  if (
    /\b(?:installed|enabled|available)?\s*extensions?\b/i.test(question) &&
    /\b(list|available|installed|enabled|pages|forms|routes)\b/i.test(question)
  ) {
    const result = await extensions(req);
    const rows = result.extensions.filter((e) => e.enabled && e.installed);
    return rows.length
      ? rows
          .map((e) =>
            [e.displayName, ...(e.searchPages || []).map((p) => '  • ' + p.label)].join('\n')
          )
          .join('\n')
      : 'No enabled extensions are visible to your account at this outlet.';
  }
  const filter = /\bfilter(?:s|ing)?\b/i.test(question);
  const fields = /\b(fields?|forms?|data structure)\b/i.test(question);
  const routes =
    /\b(pages|screens|routes|reports)\b/i.test(question) &&
    /\b(available|registered|list|which|what pages|what screens|what routes|what reports)\b/i.test(
      question
    );
  const navigate =
    /\b(where (?:do i find|can i find|is)|how (?:do i|to) (?:reach|open|access))\b/i.test(question);
  if (!fields && !filter) {
    const topic = words(question);
    const directions = pageDirections(question, req.user, req.assistFeatureValues);
    if (directions) return directions;
    const target = topic
      .replace(/^please /, '')
      .replace(
        /^(?:what is (?:the use of |the purpose of )?|where (?:is|do i find|can i find) |(?:how (?:do i|can i|to)|where can i) (?:add |create |open |use |access )?)(?:an? |the |new )*/,
        ''
      )
      .replace(/^what does (?:the )?(.+) do$/, '$1');
    const workflow =
      workflows.find((w) => w.aliases.includes(topic)) ||
      workflows.find((w) => w.aliases.includes(target));
    if (workflow)
      return permittedDirections(
        req.user,
        workflow.page,
        workflow.guide,
        workflow,
        req.assistFeatureValues
      );
  }
  const report = /\breports?\b/i.test(question);
  const topic = ' ' + words(question) + ' ';
  const workflow = workflows.find(
    (w) =>
      (!report ||
        /report/i.test(w.page) ||
        w.aliases.some((alias) => alias.includes('report') && topic.includes(' ' + alias + ' '))) &&
      w.aliases.some((alias) => topic.includes(' ' + alias + ' '))
  );
  if (!fields && !filter && !routes && !navigate) return null;
  const terms = tokens(question);
  if (filter || fields) {
    const candidates = inventory.views.filter(
      (v) =>
        (!report || /report/i.test(v.source)) &&
        (!filter || /report|filter|_read/i.test(v.source + ' ' + v.form))
    );
    if (!terms.length && !filter && !report) {
      const forms = [...new Set(candidates.filter((v) => v.form).map(title))];
      return (
        'Registered forms\n' + forms.join(' · ') + '\n\nAsk which fields a particular form uses.'
      );
    }
    if (!terms.length && !report) return null;
    let matches =
      workflow && (workflow.form || workflow.view)
        ? candidates.filter((v) =>
            workflow.form ? v.form === workflow.form : v.source === workflow.view
          )
        : [];
    const guide = matches.length ? workflow.guide : '';
    if (!matches.length)
      matches = rank(candidates, terms, (v) => title(v) + ' ' + v.source.replace('.html', ''));
    const named = matches.filter((v) => v.form && terms.every((t) => tokens(title(v)).includes(t)));
    if (named.length) matches = named;
    if (!matches.length) return null;
    const sections = matches
      .map((v) => {
        const labels = [
          ...new Set(
            v.fields.map(
              (f) =>
                f.label +
                (/data structure|schema|field names/i.test(question) ? ' [' + f.key + ']' : '') +
                ' (' +
                f.type +
                (f.required ? ', required when shown' : '') +
                ')'
            )
          ),
        ];
        return title(v) + '\n' + labels.map((l) => '• ' + l).join('\n');
      })
      .join('\n\n');
    return (guide ? guide + '\n\n' : '') + sections;
  }
  const pages = rank(
    inventory.pages.filter(
      ([route, name]) => !/\breports?\b/i.test(question) || /report/i.test(route + name)
    ),
    terms,
    (p) => p.join(' ')
  );
  if (!pages.length) return null;
  return (
    'POS navigation reference\n' +
    pages.map(([path, name]) => '• ' + name + ' (#/' + path + ')').join('\n') +
    '\n\nThe pages available in your menu depend on your role and enabled features.'
  );
}
// A keyword hit in a long document is not an instruction. Let the caller try
// a published guide or ask for clarification without attaching unrelated sources.
function needsDirections(question) {
  return (
    /^(?:how (?:to|do i|can i|do we|can we)|where (?:is|are|do i|can i|do we|can we)) /.test(
      directionQuestion(question)
    ) && !/\b(?:excerpts?|passages?|sources?|verbatim|documentation)\b/i.test(question)
  );
}
module.exports = {
  paymentDirections,
  counterDirections,
  groupingDirections,
  saleHistoryGuide,
  approvalGuide,
  purchaseDirections,
  expiryDirections,
  productGuide,
  answer,
  supportGuide,
  needsDirections,
  pageDirections,
  mobileReport,
  canNavigate,
};
