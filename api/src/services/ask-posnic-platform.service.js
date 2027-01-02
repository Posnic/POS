'use strict';
const { purchaseScope } = require('./purchase-visibility');
const { effectiveType } = require('../utils/access-resolver');

const { ensureIndexOnce } = require('../db/ensure-index');
const { reviewCopy, recordedAnswer } = require('./ai-assist-review-language');
const { receiptSessionDates } = require('./ai-assist-recorded-sales');
const crypto = require('crypto');
const { ObjectId } = require('mongodb');
const BaseModel = require('../models/base.model');
const { currentSecret } = require('../db/tenant-context');

const db = new BaseModel('ask_posnic_documents');
const now = () => new Date();
const clean = (value, max = 20000) =>
  String(value || '')
    .replace(/\0/g, '')
    .trim()
    .slice(0, max);
const {
  chunks,
  contextForChunk,
  manualAnswer,
  normalizeQuestion,
  rank,
  privateCredentialQuestion,
} = require('./ask-posnic-retrieval');
const semantic = require('./ask-posnic-semantic.service');
const ownSemantic = require('./ask-posnic-own-key-semantic.service');
const { includedCloudAssist } = require('./ai-assist-usage');
const retention = require('./ask-posnic-retention.service');
const pageMap = require('./knowledge-page-map');
const ACTION_TYPES = new Set([
  'purchase_return',
  'purchase_order',
  'stock_count',
  'campaign',
  'sale_draft',
  'supplier_message',
]);
const MAX_ACTION_TOKEN = 2 * 1024 * 1024;

function scope(req) {
  const value = {
    license: String(
      req.tenantContext?.licenseId || req.user?.license || req.user?.license_id || ''
    ),
    branch_id: String(
      req.tenantContext?.branchId || req.session?.selectedBranchId || req.user?.branch_id || ''
    ),
    user_id: String(req.user?._id || req.user?.id || ''),
  };
  if (!value.license || !value.branch_id || !value.user_id)
    throw new Error('An authenticated shop, outlet and user are required.');
  return value;
}

async function collection(name) {
  return db.getCollection(name);
}

function documentText(value, limit, label) {
  const text = String(value || '')
    .replace(/\0/g, '')
    .trim();
  if (text.length > limit)
    throw new Error(
      `${label} exceeds ${limit.toLocaleString('en-US')} characters. Split the source before saving.`
    );
  return text;
}

async function saveDocument(req, input, beforeWrite) {
  const s = scope(req);
  const title = documentText(input.title, 200, 'Document title');
  const content = documentText(input.content, 200000, 'Document text');
  const kind = ['faq', 'markdown', 'pdf', 'release_note'].includes(input.kind)
    ? input.kind
    : 'markdown';
  if (!title || !content) throw new Error('Title and extracted document text are required.');
  const docs = await collection('ask_posnic_documents');
  const doc = {
    ...s,
    title,
    kind,
    content,
    ...(kind === 'pdf' && input.page_map
      ? { page_map: pageMap.validate(content, input.page_map) }
      : {}),
    revision: clean(input.revision, 80) || new Date().toISOString(),
    visibility: input.visibility === 'internal' ? 'internal' : 'customer',
    status: input.status === 'published' ? 'published' : 'draft',
    chunks: chunks(content),
    created_at: now(),
    updated_at: now(),
  };
  doc.semantic_source_hash = semantic.sourceHash(doc);
  doc.own_semantic_source_hash = ownSemantic.sourceHash(doc);
  if (beforeWrite) await beforeWrite(req);
  const result = await docs.insertOne(doc);
  return { ...doc, _id: result.insertedId };
}

async function listDocuments(req, includeDrafts = false, page) {
  const s = scope(req);
  const filter = {
    license: s.license,
    ...(includeDrafts ? {} : { status: 'published', visibility: 'customer' }),
  };
  if (page) {
    filter.origin = page.library === 'shared' ? 'posnic-intranet' : { $ne: 'posnic-intranet' };
    if (page.before) filter._id = { $lt: new ObjectId(page.before) };
    if (page.search)
      filter.title = new RegExp(page.search.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&'), 'i');
  }
  return (await collection('ask_posnic_documents'))
    .find(filter, {
      // Staff need published source labels, never indexing or operator metadata.
      projection: includeDrafts
        ? {
            review_generation: 0,
            last_review: 0,
            content: 0,
            chunks: 0,
            page_map: 0,
            'semantic.keys': 0,
            'semantic.claim': 0,
            'semantic.previous': 0,
            'semantic.chunk_hashes': 0,
            'semantic.execution_owner': 0,
            'semantic.operation': 0,
            'own_semantic.keys': 0,
            'own_semantic.claim': 0,
            'own_semantic.execution_owner': 0,
            'own_semantic.operation': 0,
          }
        : {
            title: 1,
            kind: 1,
            revision: 1,
            status: 1,
            visibility: 1,
            origin: 1,
            updated_at: 1,
            published_at: 1,
          },
    })
    .sort(page ? { _id: -1 } : { updated_at: -1, _id: -1 })
    .limit(page ? page.size + 1 : 200)
    .toArray();
}

// Imports can replace text without changing the source's revision label.
const reviewFields = [
  'title',
  'revision',
  'content',
  'kind',
  'page_map',
  'status',
  'visibility',
  'updated_at',
  'review_generation',
];
function documentReviewVersion(doc) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify([doc._id, ...reviewFields.map((field) => doc[field])]))
    .digest('hex');
}

// A shared guide can be replaced without changing its public revision label.
function sourceVersion(doc) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify([doc._id, doc.title, doc.revision, doc.content, doc.page_map]))
    .digest('hex');
}

// A saved local answer is only as current as all of its published sources.
// Resolve each document once per history page. Keep the conversation itself
// unchanged, and never substitute a new document for a previously cited one.
async function refreshKnowledgeHistory(req, chats) {
  const ids = new Set();
  const answers = [];
  for (const chat of chats) {
    for (const message of chat.messages) {
      const payload = message.payload;
      if (message.role !== 'assistant' || !payload) continue;
      const sources = Array.isArray(payload.citations)
        ? payload.citations.filter((c) => c?.central !== true)
        : [];
      const dump = /^\s*Relevant passages from the approved sources:/i.test(payload.answer);
      if (!sources.length && !dump) continue;
      answers.push({ message, sources, dump });
      for (const c of sources) {
        if (typeof c?.document_id === 'string' && /^[a-f0-9]{24}$/.test(c.document_id))
          ids.add(c.document_id);
      }
    }
  }
  if (!answers.length) return;
  const published = new Map();
  if (ids.size) {
    const rows = (await collection('ask_posnic_documents')).find(
      {
        license: scope(req).license,
        status: 'published',
        visibility: 'customer',
        _id: { $in: [...ids].map((id) => new ObjectId(id)) },
      },
      { projection: { title: 1, revision: 1, content: 1, page_map: 1, kind: 1 } }
    );
    for await (const doc of rows) {
      published.set(String(doc._id), {
        version: sourceVersion(doc),
        title: doc.title,
        revision: String(doc.revision || 1),
        faq:
          doc.kind === 'faq' && typeof doc.content === 'string'
            ? require('./ai-assist-concise-source').approvedReply(doc.content)
            : null,
      });
    }
  }
  for (const { message, sources, dump } of answers) {
    const prior = message.payload;
    const current =
      sources.length &&
      sources.every((c) => {
        const doc = published.get(c?.document_id);
        return (
          doc &&
          doc.title === c.title &&
          doc.revision === String(c.revision) &&
          doc.version === c.source_version
        );
      });
    if (!current) {
      message.payload = {
        intent: 'help',
        mode: 'direct',
        verified: false,
        metrics: [],
        citations: [],
        conversation_id: prior.conversation_id,
        answer:
          'This saved answer could not be verified against the current references. Ask again for updated guidance.',
      };
      continue;
    }
    const faq =
      sources.length === 1 &&
      prior.mode === 'exact_faq' &&
      published.get(sources[0].document_id).faq;
    if (faq) prior.answer = faq;
    else if (dump)
      prior.answer = 'Open the references for the complete instructions and conditions.';
  }
}

async function getDocument(req, id, options = {}) {
  if (!ObjectId.isValid(String(id))) return null;
  const doc = await (
    await collection('ask_posnic_documents')
  ).findOne(
    {
      _id: new ObjectId(String(id)),
      license: scope(req).license,
      ...(options.review === true ? {} : { status: 'published', visibility: 'customer' }),
    },
    {
      projection: {
        title: 1,
        revision: 1,
        content: 1,
        kind: 1,
        page_map: 1,
        status: 1,
        ...(options.review === true ? { visibility: 1, updated_at: 1, review_generation: 1 } : {}),
      },
    }
  );
  if (!doc || (options.revision !== undefined && String(options.revision) !== String(doc.revision)))
    return null;
  const chunk =
    typeof options.chunk === 'string' && /^\d+$/.test(options.chunk)
      ? Number(options.chunk)
      : options.chunk;
  const pages = pageMap.forChunk(doc, chunk);
  const sections = pages.length
    ? doc.page_map.spans
        .filter((span) => pages.includes(span.page))
        .map((span) => ({ page: span.page, text: doc.content.slice(span.start, span.end) }))
    : [];
  if (options.review === true) {
    doc.review_version = documentReviewVersion(doc);
    delete doc.review_generation;
  }
  if (!options.review) {
    doc.source_version = sourceVersion(doc);
    if (options.sourceVersion !== undefined && options.sourceVersion !== doc.source_version)
      return null;
  }
  return { ...doc, ...(sections.length ? { pages, sections } : {}) };
}

async function setDocumentStatus(req, id, status, reviewVersion, beforeWrite) {
  if (!['draft', 'published', 'retired'].includes(status))
    throw new Error('Invalid document status.');
  if (reviewVersion === undefined)
    throw Object.assign(new Error('Open the source for review before saving.'), {
      statusCode: 428,
    });
  if (typeof reviewVersion !== 'string' || !/^[a-f0-9]{64}$/.test(reviewVersion))
    throw new Error('Invalid source review version.');
  const s = scope(req);
  const docs = await collection('ask_posnic_documents');
  const filter = { _id: new ObjectId(id), license: s.license };
  const changed = () =>
    Object.assign(new Error('Source changed. Review it again before saving.'), { statusCode: 409 });
  const reviewed = await docs.findOne(filter, {
    projection: Object.fromEntries(reviewFields.map((field) => [field, 1])),
  });
  if (!reviewed || documentReviewVersion(reviewed) !== reviewVersion) throw changed();
  for (const field of reviewFields)
    filter[field] = field in reviewed ? { $eq: reviewed[field] } : { $exists: false };

  // Keep the source decision and both indexing queues in a single write.
  // A new generation consumes this review even if two decisions share a timestamp.
  const fields = {
    status,
    updated_at: '$$NOW',
    published_at: status === 'published' ? '$$NOW' : null,
    review_generation: new ObjectId(),
    last_review: {
      user_id: { $literal: s.user_id },
      branch_id: { $literal: s.branch_id },
      from: '$status',
      to: status,
      at: '$$NOW',
    },
  };
  if (status === 'published') {
    for (const index of ['semantic', 'own_semantic']) {
      const preserve = { $in: ['$' + index + '.state', ['processing', 'needs_review']] };
      fields[index + '.state'] = { $cond: [preserve, '$' + index + '.state', 'pending'] };
      fields[index + '.retry_at'] = { $cond: [preserve, '$' + index + '.retry_at', '$$REMOVE'] };
    }
  }
  if (beforeWrite) await beforeWrite(req);
  const result = await docs.findOneAndUpdate(filter, [{ $set: fields }], {
    returnDocument: 'after',
    projection: { title: 1, kind: 1, status: 1, revision: 1, updated_at: 1, published_at: 1 },
  });
  if (!result) throw changed();
  return result;
}

// Only the server's authenticated distribution channel owns central revisions.
// A shop upload may contain the same export metadata, but never owns that namespace.
function importBundle(req, bundle) {
  return applyBundle(req, bundle, true);
}

function importShopBundle(req, bundle, beforeWrite) {
  if (typeof beforeWrite !== 'function') throw new Error('Shop authorization required.');
  return applyBundle(req, bundle, false, beforeWrite);
}

async function applyBundle(req, bundle, central, beforeWrite) {
  if (bundle?.schema !== 'posnic.ask-knowledge.v1' || !Array.isArray(bundle.documents))
    throw new Error('This is not a Posnic knowledge bundle.');
  if (bundle.documents.length > 500)
    throw new Error('A knowledge bundle supports up to 500 published documents.');
  // Validate the complete input before any revision is imported or retired.
  for (const source of bundle.documents) {
    if (!source || typeof source !== 'object')
      throw new Error('The knowledge bundle contains an invalid source.');
    documentText(source.title, 200, 'Document title');
    documentText(source.content, 200000, 'Document text');
    documentText(source.seriesId, 250, 'Source identifier');
    documentText(source.version || source.revision, 80, 'Source revision');
    if (source.page_map)
      pageMap.validate(documentText(source.content, 200000, 'Document text'), source.page_map);
  }
  const snapshot = bundle.snapshot === true && bundle.source === 'posnic-intranet';
  if (
    snapshot &&
    bundle.documents.some(
      (doc) =>
        !doc.seriesId ||
        !doc.title ||
        !doc.content ||
        doc.visibility !== 'customer' ||
        doc.status !== 'published'
    )
  )
    throw new Error('The published knowledge snapshot is incomplete.');
  const s = scope(req);
  const docs = await collection('ask_posnic_documents');
  const seriesKey = central ? 'central_id' : 'shop_import_id';
  const origin = central ? 'posnic-intranet' : 'shop-import';
  await docs.createIndex(
    { license: 1, [seriesKey]: 1, revision: 1 },
    { unique: true, partialFilterExpression: { [seriesKey]: { $type: 'string' } } }
  );
  let imported = 0;
  for (const source of bundle.documents.slice(0, 500)) {
    const title = clean(source.title, 200);
    const content = clean(source.content, 200000);
    const seriesId = clean(source.seriesId || title, 250);
    if (!title || !content || source.visibility !== 'customer' || source.status !== 'published')
      continue;
    const revision = clean(String(source.version || source.revision || 1), 80);
    const semanticSourceHash = semantic.sourceHash({ title, content, revision });
    const ownSourceHash = ownSemantic.sourceHash({ title, content, revision });
    if (beforeWrite) {
      try {
        await beforeWrite(req);
      } catch (error) {
        if (!imported) throw error;
        await audit(req, 'knowledge_bundle_interrupted', { origin, imported });
        throw Object.assign(
          new Error('Import stopped. Sources already saved in this shop: ' + imported + '.'),
          { statusCode: error.statusCode, imported }
        );
      }
    }
    await docs.updateOne(
      { license: s.license, [seriesKey]: seriesId, revision },
      {
        $set: {
          ...s,
          origin,
          title,
          content,
          page_map: source.kind === 'pdf' ? pageMap.validate(content, source.page_map) : null,
          kind: ['faq', 'markdown', 'pdf', 'release_note'].includes(source.kind)
            ? source.kind
            : 'markdown',
          revision,
          visibility: 'customer',
          status: 'published',
          chunks: chunks(content),
          semantic_source_hash: semanticSourceHash,
          own_semantic_source_hash: ownSourceHash,
          updated_at: now(),
          published_at: now(),
        },
        $setOnInsert: { created_at: now() },
      },
      { upsert: true }
    );
    await docs.updateMany(
      {
        license: s.license,
        [seriesKey]: seriesId,
        revision: { $ne: revision },
        status: 'published',
      },
      { $set: { status: 'retired', updated_at: now() } }
    );
    imported += 1;
  }
  if (central && snapshot)
    await docs.updateMany(
      {
        license: s.license,
        origin: 'posnic-intranet',
        central_id: { $nin: bundle.documents.map((doc) => clean(doc.seriesId, 250)) },
        status: 'published',
      },
      { $set: { status: 'retired', updated_at: now() } }
    );
  await audit(req, 'knowledge_bundle_imported', {
    origin,
    imported,
    exported_at: clean(bundle.exportedAt, 80),
  });
  return { imported };
}

// Resolve conflicting exact answers independently of cursor order and batch size.
function preferFaq(candidate, current) {
  if (!current) return true;
  const local = (doc) => doc.origin !== 'posnic-intranet';
  if (local(candidate) !== local(current)) return local(candidate);
  const published = (doc) =>
    new Date(doc.published_at ?? doc.updated_at ?? doc.created_at).getTime() || 0;
  const difference = published(candidate) - published(current);
  return difference ? difference > 0 : String(candidate._id) > String(current._id);
}

async function retrieve(req, question, limit = 3) {
  const s = scope(req);
  if (privateCredentialQuestion(question)) return [];
  // A 500-document central bundle can coexist with shop-authored sources.
  // Stream the entire eligible library, keeping only the top documents
  // between batches. Rerank together because batch-local IDFs differ.
  const docs = await collection('ask_posnic_documents');
  const cursor = docs.find({ license: s.license, status: 'published', visibility: 'customer' });
  const concepts = require('./ai-assist-help-concepts').conceptSearch(question);
  const maxRelated = Math.max(1, Math.min(10, limit));
  let related = [];
  let batch = [];
  let lexical = [];
  function rankBatch() {
    lexical = rank(batch, question, limit);
    if (concepts) {
      related = prioritize([...related, ...concepts(batch.slice(-added), maxRelated)]);
    }
  }
  let added = 0;
  let faq;
  const normalized = normalizeQuestion(question);
  for await (const doc of cursor) {
    if (doc.kind === 'faq' && normalizeQuestion(doc.title) === normalized) {
      if (typeof doc.content !== 'string' || !doc.content.trim() || !preferFaq(doc, faq?.source))
        continue;
      const [match] = rank([doc], question, 1);
      if (match?.exact) faq = { source: doc, match };
    }
    if (faq) continue;
    batch.push(doc);
    if (++added < 500) continue;
    rankBatch();
    const keep = new Set(lexical.map((match) => match.document_id));
    batch = batch.filter((source) => keep.has(String(source._id)));
    added = 0;
  }
  if (faq) return [faq.match];
  if (added) rankBatch();
  if (lexical[0]?.exact || lexical[0]?.manual) return lexical.slice(0, 1);
  // A partial word match may refer to a different task. Keep complete
  // topic matches in contention even when the textual or vector list fills.
  // Preserve the existing order within each tier and cite each chunk once.
  function prioritize(matches) {
    if (!concepts) return matches;
    const seen = new Set(),
      ranked = [];
    for (const match of matches) {
      const key = match.document_id + ':' + match.chunk;
      if (seen.has(key)) continue;
      seen.add(key);
      ranked.push({ match, score: concepts.score(match.text) });
    }
    return ranked
      .sort((a, b) => b.score - a.score)
      .slice(0, maxRelated)
      .map((row) => row.match);
  }
  lexical = prioritize([...lexical, ...related]);
  try {
    const database = await BaseModel.getDb(),
      context = {
        licenseId: s.license,
        branchId: s.branch_id,
        [includedCloudAssist]: req.assistAccess?.cloud === true,
      };
    const ai = require('./ai.service');
    const engine = ai.modeFor(await ai.settingsFor(context)) === 'own_key' ? ownSemantic : semantic;
    const matches = await engine.retrieve(database, s.license, question, context);
    return prioritize(semantic.merge(lexical, matches, concepts ? 10 : limit));
  } catch (_error) {
    return lexical;
  }
}

// The live queue and ordinary navigation share an intent and page. Only
// the refreshable answer contains outlet counts.
function liveOrderReport(payload) {
  return (
    payload?.intent === 'kot_status' ||
    (payload?.intent === 'guided_help' &&
      payload.page === 'onlineorders' &&
      payload.refresh === true)
  );
}

async function saveMessage(req, conversationId, role, payload, session) {
  // Apply the same report boundary even when the shop disables history.
  if (
    role === 'assistant' &&
    (payload?.presentation !== undefined ||
      payload?.presentations !== undefined ||
      payload?.breakdown !== undefined)
  )
    require('./ai-assist-capability-contract').checkReportViews(payload);
  const s = scope(req);
  const preferences = await getPreferences(req);
  // Revalidate before exposing a completed report, including history-free chats.
  if (
    role === 'assistant' &&
    req.verifyAssistReport &&
    !session &&
    (liveOrderReport(payload) ||
      require('./ai-assist-capability-contract').reportDomain(payload?.intent) ||
      [
        'comparison',
        'commerce_review',
        'stock_movements',
        'inventory_health',
        'receivables',
      ].includes(payload?.intent))
  ) {
    await req.verifyAssistReport(preferences);
  }
  if (preferences.store_conversations === false) return String(conversationId || '');
  if (role === 'assistant' && req.assistExchangeId)
    payload = { ...payload, exchange_id: req.assistExchangeId };
  const conversations = await collection('ask_posnic_conversations');
  const id = /^[a-f0-9]{24}$/i.test(String(conversationId || ''))
    ? new ObjectId(conversationId)
    : new ObjectId();
  try {
    await conversations.updateOne(
      { _id: id, ...s },
      {
        $setOnInsert: { ...s, created_at: now() },
        $set: { updated_at: now() },
        $push: { messages: { $each: [{ role, payload, at: now() }], $slice: -100 } },
      },
      { upsert: true, session }
    );
  } catch (error) {
    // A stale chat after changing accounts or branches cannot match this scope.
    // Never retry the append without the signed-in user's scope.
    if (error.code === 11000 && error.keyPattern?._id === 1 && id.equals(error.keyValue?._id))
      throw Object.assign(new Error('This chat is unavailable. Start a new chat.'), {
        statusCode: 409,
      });
    throw error;
  }
  return String(id);
}

async function currentMatches(req, matches) {
  const s = scope(req),
    documents = await collection('ask_posnic_documents'),
    kept = [];
  for (const match of matches) {
    if (!ObjectId.isValid(match.document_id)) continue;
    const doc = await documents.findOne({
      _id: new ObjectId(match.document_id),
      license: s.license,
      status: 'published',
      visibility: 'customer',
    });
    if (
      !doc ||
      String(doc.revision || doc.version || 1) !== String(match.revision) ||
      doc.title !== match.title
    )
      continue;
    if (match.manual) {
      if (manualAnswer(doc) === match.text)
        kept.push({ ...match, source_version: sourceVersion(doc) });
      continue;
    }
    const text = match.exact ? doc.content : (doc.chunks || chunks(doc.content))[match.chunk];
    if (
      typeof text === 'string' &&
      text.includes(match.text) &&
      (!match.context || contextForChunk(doc, match.chunk) === match.context)
    )
      kept.push({
        ...match,
        source_version: sourceVersion(doc),
        pages: pageMap.forChunk(doc, match.chunk),
      });
  }
  return kept;
}

async function getPreferences(req) {
  const s = scope(req);
  const row = await (await collection('ask_posnic_preferences')).findOne({ license: s.license });
  return preferenceValues(row);
}

function preferenceValues(row) {
  return {
    help_enabled: row?.help_enabled !== false,
    insights_enabled: row?.insights_enabled !== false,
    actions_enabled: row?.actions_enabled !== false,
    store_conversations: row?.store_conversations !== false,
    retention_days: retention.daysFor(row),
    own_key_semantic: row?.own_key_semantic === true,
    own_key_semantic_budget: Number(row?.own_key_semantic_budget) || 1,
    default_period: PERIOD_VALUE(row?.default_period, 'today'),
    response_language: clean(row?.response_language, 20) || 'auto',
    help_instructions: clean(row?.help_instructions, 2000),
    roles: row?.roles && typeof row.roles === 'object' ? row.roles : {},
    allowed_actions: Array.isArray(row?.allowed_actions)
      ? row.allowed_actions
      : [
          'purchase_order',
          'stock_count',
          'campaign',
          'sale_draft',
          'supplier_message',
          'sale_checkout',
        ],
  };
}

function PERIOD_VALUE(value, fallback) {
  return ['today', 'yesterday', 'week', 'month', 'year'].includes(value) ? value : fallback;
}

const CAPABILITIES = ['help', 'insights', 'actions'];
const ROLES = ['owner', 'admin', 'super_admin', 'manager', 'cashier', 'staff'];

function normalizeRoles(input) {
  const source = input && typeof input === 'object' ? input : {};
  return CAPABILITIES.reduce((result, capability) => {
    if (!Array.isArray(source[capability])) return result;
    const normalized = [
      ...new Set(
        source[capability]
          .map((role) => clean(role, 30).toLowerCase())
          .filter((role) => ROLES.includes(role))
      ),
    ];
    if (source[capability].length && !normalized.length)
      throw new Error(`Choose a valid role for ${capability}.`);
    result[capability] = normalized;
    return result;
  }, {});
}

// Partial updates must not reset other preferences or trigger retention changes.
async function setResponseLanguage(req, language) {
  const { license, user_id } = scope(req);
  const preferences = await preferenceStore();
  const result = await preferences.updateOne(
    { license },
    {
      $set: { response_language: language, updated_at: now(), updated_by: user_id },
    },
    { upsert: true }
  );
  if (!result.acknowledged) return null;
  const stored = await preferences.findOne({ license }, { projection: { response_language: 1 } });
  return stored?.response_language;
}

// The version belongs to this operator and outlet. It is a concurrency check,
// never a substitute for current authorization.
function preferenceVersion(req, values) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify([scope(req), values]))
    .digest('hex');
}

async function preferenceStore() {
  const store = await collection('ask_posnic_preferences');
  // Concurrent first saves must not create two conflicting shop policies.
  await store.createIndex(
    { license: 1 },
    { unique: true, partialFilterExpression: { license: { $type: 'string' } } }
  );
  return store;
}

const configurableActions = new Set([
  'purchase_order',
  'stock_count',
  'campaign',
  'sale_draft',
  'supplier_message',
  'sale_checkout',
  'sale_refund',
  'purchase_return',
  'supplier_payment',
  'purchase_receive',
  'expense_create',
]);

function preferenceChanges(input) {
  const changes = {};
  for (const key of [
    'help_enabled',
    'insights_enabled',
    'actions_enabled',
    'store_conversations',
    'own_key_semantic',
  ]) {
    if (!Object.hasOwn(input, key)) continue;
    if (typeof input[key] !== 'boolean') throw new Error('Choose an on or off setting.');
    changes[key] = input[key];
  }
  if (Object.hasOwn(input, 'retention_days')) {
    if (!retention.DAYS.includes(input.retention_days))
      throw new Error('Choose a retention period of 7, 30, 90 or 365 days.');
    changes.retention_days = input.retention_days;
  }
  if (Object.hasOwn(input, 'own_key_semantic_budget')) {
    const budget = Number(input.own_key_semantic_budget);
    if (
      !['number', 'string'].includes(typeof input.own_key_semantic_budget) ||
      !Number.isFinite(budget) ||
      budget < 0.01 ||
      budget > 10000
    )
      throw new Error(
        'Choose a monthly knowledge-search budget between 0.01 and 10,000 in the outlet currency.'
      );
    changes.own_key_semantic_budget = budget;
  }
  if (Object.hasOwn(input, 'default_period')) {
    if (!PERIOD_VALUE(input.default_period)) throw new Error('Choose a valid report period.');
    changes.default_period = input.default_period;
  }
  for (const [key, limit] of [
    ['response_language', 20],
    ['help_instructions', 2000],
  ]) {
    if (!Object.hasOwn(input, key)) continue;
    if (typeof input[key] !== 'string' || input[key].length > limit)
      throw new Error('Invalid assistant setting.');
    changes[key] = clean(input[key], limit) || (key === 'response_language' ? 'auto' : '');
  }
  if (Object.hasOwn(input, 'roles')) {
    const roles = input.roles;
    if (
      !roles ||
      typeof roles !== 'object' ||
      Array.isArray(roles) ||
      Object.entries(roles).some(
        ([key, list]) =>
          !CAPABILITIES.includes(key) ||
          !Array.isArray(list) ||
          list.some(
            (role) => typeof role !== 'string' || !ROLES.includes(role.trim().toLowerCase())
          )
      )
    )
      throw new Error('Choose valid roles for each capability.');
    for (const [key, list] of Object.entries(normalizeRoles(roles))) changes['roles.' + key] = list;
  }
  if (Object.hasOwn(input, 'allowed_actions')) {
    if (
      !Array.isArray(input.allowed_actions) ||
      input.allowed_actions.some((action) => !configurableActions.has(action))
    )
      throw new Error('Choose valid AI Assist actions.');
    changes.allowed_actions = [...new Set(input.allowed_actions)];
  }
  if (!Object.keys(changes).length) throw new Error('Choose a setting to save.');
  return changes;
}

async function savePreferences(req, input, beforeWrite) {
  const { license, user_id } = scope(req);
  const reviewed = Object.hasOwn(input, 'preference_version');
  if (
    reviewed &&
    (typeof input.preference_version !== 'string' ||
      !/^[a-f0-9]{64}$/.test(input.preference_version))
  )
    throw new Error('Invalid settings version.');
  const changes = preferenceChanges(input);
  const store = await preferenceStore();
  const conflict = () =>
    Object.assign(
      new Error('Settings changed. Reload and review the latest values before saving.'),
      { statusCode: 409 }
    );
  const filter = { license };
  let insert = true;
  if (reviewed) {
    const row = await store.findOne(filter);
    const values = preferenceValues(row);
    if (input.preference_version !== preferenceVersion(req, values)) throw conflict();
    // Also match the underlying fields at write time, including changes from
    // other clients that do not send a version or update a revision counter.
    if (row) {
      insert = false;
      filter._id = row._id;
      for (const key of Object.keys(values))
        filter[key] = Object.hasOwn(row, key) ? { $eq: row[key] } : { $exists: false };
    } else filter._id = new ObjectId();
  }
  if (beforeWrite) await beforeWrite(req);
  let saved;
  try {
    saved = await store.findOneAndUpdate(
      filter,
      {
        $set: { ...changes, updated_at: now(), updated_by: user_id },
        $setOnInsert: { created_at: now() },
      },
      { upsert: insert, returnDocument: 'after', includeResultMetadata: false }
    );
  } catch (error) {
    if (error.code === 11000) throw conflict();
    throw error;
  }
  if (!saved) throw conflict();
  return preferenceValues(saved);
}

function capabilityAllowed(preferences, capability, user) {
  if (preferences[`${capability}_enabled`] === false) return false;
  const configured = preferences.roles?.[capability];
  if (!Array.isArray(configured) || !configured.length) return true;
  const role = effectiveType(user);
  return configured.map((entry) => String(entry).toLowerCase()).includes(role);
}

// The timestamp and id together identify a position even when updates tie.
// A missing timestamp sorts last for older conversations.
function historyCursor(value) {
  if (value === undefined) return {};
  const cursor = typeof value === 'string' && /^([a-f0-9]{24}):(\d{1,15})?$/i.exec(value);
  if (!cursor) return null;
  return { before: cursor[1], updated: cursor[2] ? new Date(Number(cursor[2])) : null };
}
function nextHistoryCursor(rows) {
  if (rows.length <= 20) return null;
  const row = rows[19];
  return String(row._id) + ':' + (row.updated_at instanceof Date ? row.updated_at.getTime() : '');
}
function applyHistoryCursor(filter, page) {
  if (!page?.before) return;
  const { updated, before } = page;
  filter.$or = [
    ...(updated ? [{ updated_at: { $lt: updated } }, { updated_at: null }] : []),
    { updated_at: updated, _id: { $lt: new ObjectId(before) } },
  ];
}
// Keep the same last-100 boundary as normal history. Timestamps alone are
// enough to distinguish a retained chat with no reports from an expired chat.
function reportHistoryProjection(intents, cutoff) {
  return {
    messages: {
      $map: {
        input: { $slice: ['$messages', -100] },
        as: 'message',
        in: {
          $cond: [
            {
              $and: [
                { $eq: ['$$message.role', 'assistant'] },
                { $gte: ['$$message.at', cutoff] },
                { $in: ['$$message.payload.intent', intents] },
              ],
            },
            '$$message',
            { at: '$$message.at' },
          ],
        },
      },
    },
  };
}

async function history(
  req,
  conversationId,
  page,
  { directoryOnly = false, reportIntents = null } = {}
) {
  const s = scope(req);
  applyHistoryCursor(s, page);
  const cutoff = retention.cutoffFor(await getPreferences(req));
  const rows = await (
    await collection('ask_posnic_conversations')
  )
    .find(
      {
        ...s,
        ...(conversationId ? { _id: new ObjectId(conversationId) } : {}),
        messages: { $elemMatch: { at: { $type: 'date', $gte: cutoff } } },
      },
      {
        // Refreshing an open roster only needs proof of a retained directory
        // request. Never load old names, questions or other reports for it.
        projection: directoryOnly
          ? {
              'messages.at': 1,
              'messages.role': 1,
              'messages.payload.intent': 1,
              'messages.payload.scope.branch_id': 1,
            }
          : reportIntents
            ? reportHistoryProjection(reportIntents, cutoff)
            : { messages: { $slice: -100 } },
      }
    )
    .sort({ updated_at: -1, _id: -1 })
    .limit(conversationId ? 1 : page ? 21 : 20)
    .toArray();
  const visible = rows
    .map((row) => {
      const retained = (row.messages || [])
        .slice(-100)
        .filter((message) => retention.isCurrent(message, cutoff));
      // A long chat keeps its opening topic even after the preview rolls forward.
      const title =
        page && !conversationId && !directoryOnly && !reportIntents
          ? retained.find(
              (message) => message.role === 'user' && typeof message.payload?.question === 'string'
            )?.payload.question
          : undefined;
      return {
        ...row,
        ...(title ? { title } : {}),
        messages: conversationId ? retained : retained.slice(-20),
      };
    })
    .filter((row) => row.messages.length);
  if (directoryOnly || reportIntents) return visible;
  if (conversationId) {
    const answers = (visible[0]?.messages || []).filter(
      (message) => message.role === 'assistant' && typeof message.payload?.exchange_id === 'string'
    );
    if (answers.length) {
      const receipts = await (
        await collection('ai_assist_feedback_receipts')
      )
        .find(
          {
            ...s,
            _id: { $in: answers.map((message) => message.payload.exchange_id) },
            expires: { $gt: now() },
          },
          { projection: { 'vote.rating': 1 } }
        )
        .toArray();
      const ratings = new Map(
        receipts.map((receipt) => [receipt._id, receipt.vote?.rating || 'unrated'])
      );
      for (const { payload } of answers)
        payload.feedback_state = ratings.get(payload.exchange_id) || 'unavailable';
    }
  }
  return visible;
}

async function checkoutHistory(req, rows, detail) {
  const prompts = new Map();
  const cash = [],
    kitchen = [],
    answers = new Map();
  for (const row of rows)
    for (const { payload } of row.messages || []) {
      if (payload?.pendingTender) delete payload.pendingTender;
      if (payload?.pending_size) delete payload.pending_size;
      if (payload?.reminderBranch) delete payload.reminderBranch;
      const key = payload?.checkoutKey;
      if (key === undefined) continue;
      delete payload.checkoutKey;
      // History can describe the receipt but cannot present a live payment decision.
      if (payload.intent === 'cash_sale_action' && payload.receipt_summary) {
        if (payload.checkout_status === 'cancelled')
          payload.answer = reviewCopy(payload.receipt_summary)?.cancelled || 'Checkout cancelled.';
        if (detail && payload.receipt_summary.payment_question)
          prompts.set(payload, payload.receipt_summary.payment_question);
        delete payload.receipt_summary.payment_question;
        delete payload.receipt_summary.cash_labels;
        delete payload.receipt_summary.review_messages;
      }
      if (!detail) continue;
      if (payload.intent === 'cash_sale_action' && /^assist-cash-[a-f\d]{24}$/.test(key)) {
        // Reconstruct completion from the scoped sales record on every read.
        for (const field of [
          'receipt_context',
          'sale_number',
          'parked_sale',
          'cash_received',
          'change_due',
        ])
          delete payload[field];
        if (payload.checkout_status === 'cancelled') continue;
        const earlier = answers.get(key);
        if (earlier) {
          earlier.checkout_status = 'superseded';
        }
        payload.checkout_status = payload.receipt_summary?.split_draft
          ? 'payment_required'
          : 'unverified';
        cash.push(key);
      } else if (payload.intent === 'kitchen_action' && /^assist-kot-[a-f\d]{24}$/.test(key))
        kitchen.push(key);
      else continue;
      answers.set(key, payload);
    }
  if (!answers.size) return;
  const clauses = [];
  if (cash.length)
    clauses.push({
      billing_transaction_id: {
        $in: [...cash, ...cash.map((key) => key.replace('assist-cash-', 'assist-hold-'))],
      },
    });
  if (kitchen.length) clauses.push({ idempotency_key: { $in: kitchen } });
  const { branchId, licenseId } = req.tenantContext;
  const filter = { license: licenseId, branch_id: branchId, $or: clauses };
  if (req.user.access?.sales?.session_filter === true) {
    filter.date = await receiptSessionDates(req, await BaseModel.getDb());
    if (!filter.date) return;
  }
  const sales = await (
    await collection('sales')
  )
    .find(filter, {
      projection: {
        billing_transaction_id: 1,
        idempotency_key: 1,
        ...require('./ai-assist-checkout-record').projection,
      },
    })
    .toArray();
  for (const sale of sales) {
    if (!sale.sales_id) continue;
    if (sale.billing_transaction_id?.startsWith('assist-hold-')) {
      const held = answers.get(sale.billing_transaction_id.replace('assist-hold-', 'assist-cash-'));
      if (
        held &&
        require('./ai-assist-checkout-record').matches(
          sale,
          held.receipt_summary,
          scope(req).user_id,
          true
        )
      ) {
        held.checkout_status = 'held';
        held.parked_sale = { id: String(sale._id), number: sale.sales_id };
        held.answer = 'Sale on hold · ' + sale.sales_id + '. No payment taken.';
      }
      continue;
    }
    const cashAnswer = answers.get(sale.billing_transaction_id),
      kotAnswer = answers.get(sale.idempotency_key);
    if (
      cashAnswer &&
      require('./ai-assist-checkout-record').matches(
        sale,
        cashAnswer.receipt_summary,
        scope(req).user_id
      )
    ) {
      cashAnswer.checkout_status = 'recorded';
      cashAnswer.answer = recordedAnswer(cashAnswer, prompts.get(cashAnswer), sale.sales_id);
      cashAnswer.receipt_context = String(sale._id);
      cashAnswer.sale_number = sale.sales_id;
      if (sale.cash_received !== undefined) {
        cashAnswer.cash_received = sale.cash_received;
        cashAnswer.change_due = sale.change_due;
      }
    }
    if (kotAnswer) kotAnswer.answer += '\nKitchen ticket sent · ' + sale.sales_id;
  }
}

async function deleteHistory(req) {
  const s = scope(req);
  const conversations = await (await collection('ask_posnic_conversations')).deleteMany(s);
  const feedback = await (await collection('ask_posnic_feedback')).deleteMany(s);
  return { deletedCount: conversations.deletedCount, feedbackDeletedCount: feedback.deletedCount };
}

async function historyPage(req, res) {
  const filter = scope(req),
    before = req.query.before;
  const query = req.query.q;
  const cutoff = retention.cutoffFor(await getPreferences(req));
  const visibleMessage = { at: { $type: 'date', $gte: cutoff } };
  if (query !== undefined) {
    if (typeof query !== 'string' || query.length > 120)
      return res.status(400).json({ type: 'error', message: 'Search with up to 120 characters.' });
    const literal = query.trim();
    if (literal)
      Object.assign(visibleMessage, {
        role: 'user',
        'payload.question': {
          $regex: literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
          $options: 'i',
        },
      });
  }
  filter.messages = { $elemMatch: visibleMessage };
  const recent = req.query.order === 'updated';
  if (recent) {
    const cursor = historyCursor(before);
    if (!cursor) return res.status(400).json({ type: 'error', message: 'Invalid history cursor.' });
    applyHistoryCursor(filter, cursor);
  } else if (before !== undefined) {
    if (typeof before !== 'string' || !/^[a-f\d]{24}$/i.test(before))
      return res.status(400).json({ type: 'error', message: 'Invalid history cursor.' });
    filter._id = { $lt: new ObjectId(before) };
  }
  const conversations = await collection('ask_posnic_conversations');
  await ensureIndexOnce(
    conversations,
    { license: 1, branch_id: 1, user_id: 1, _id: -1 },
    { name: 'assist_operator_history' }
  );
  if (recent)
    await ensureIndexOnce(
      conversations,
      { license: 1, branch_id: 1, user_id: 1, updated_at: -1, _id: -1 },
      { name: 'assist_operator_recent' }
    );
  const rows = await conversations
    .find(filter, {
      projection: {
        updated_at: 1,
        messages: { $elemMatch: { ...visibleMessage, role: 'user' } },
      },
    })
    .sort(recent ? { updated_at: -1, _id: -1 } : { _id: -1 })
    .limit(21)
    .toArray();
  const chats = rows.slice(0, 20).map((row) => ({
    id: String(row._id),
    title: row.messages?.[0]?.payload?.question || 'Conversation',
    updated: row.updated_at,
  }));
  return res.json({
    type: 'success',
    data: {
      chats,
      next: recent ? nextHistoryCursor(rows) : rows.length > 20 ? chats[19].id : null,
    },
  });
}

async function removeChat(req, res) {
  if (!/^[a-f\d]{24}$/i.test(req.params.id))
    return res.status(400).json({ type: 'error', message: 'Invalid chat.' });
  await (
    await collection('ask_posnic_conversations')
  ).deleteOne({ ...scope(req), _id: new ObjectId(req.params.id) });
  return res.json({ type: 'success', data: null });
}

// Read only consecutive question / clarification pairs for a single task.
// A topic change, expiry, incomplete turn or disabled history ends the task.
async function clarificationQuestion(req, conversationId, kind) {
  if (!/^[a-f0-9]{24}$/i.test(String(conversationId || ''))) return null;
  const prefs = await getPreferences(req);
  if (!prefs.store_conversations) return null;
  const s = scope(req);
  const row = await (
    await collection('ask_posnic_conversations')
  ).findOne(
    { _id: new ObjectId(conversationId), ...s },
    { projection: { messages: { $slice: -20 } } }
  );
  const messages = row?.messages || [];
  const cutoff = retention.cutoffFor(prefs);
  const start = Date.now() - 600000;
  for (let i = messages.length - 1; i > 0; i -= 2) {
    const reply = messages[i],
      request = messages[i - 1];
    const p = reply.payload;
    if (
      reply.role !== 'assistant' ||
      request.role !== 'user' ||
      p?.catalog_branch !== s.branch_id ||
      p.catalog_kind !== kind ||
      !retention.isCurrent(request, cutoff) ||
      !retention.isCurrent(reply, cutoff) ||
      !(new Date(request.at).getTime() >= start)
    )
      return null;
    if (p.clarification === 'start') return request.payload?.question;
    if (p.clarification !== 'retry') return null;
  }
  return null;
}

// Only the two adjacent completed turns can supply an implicit comparison.
// Never skip a failed, interrupted, unrelated or expired turn.
async function adjacentAnswers(req, conversationId) {
  if (!/^[a-f0-9]{24}$/i.test(String(conversationId || ''))) return [];
  const preferences = await getPreferences(req);
  if (!preferences.store_conversations) return [];
  const row = await (
    await collection('ask_posnic_conversations')
  ).findOne(
    { _id: new ObjectId(conversationId), ...scope(req) },
    { projection: { messages: { $slice: -4 } } }
  );
  const turns = row?.messages || [];
  const cutoff = retention.cutoffFor(preferences);
  if (
    turns.length !== 4 ||
    turns.some(
      (m, i) => m.role !== (i % 2 ? 'assistant' : 'user') || !retention.isCurrent(m, cutoff)
    )
  )
    return [];
  return [turns[1].payload, turns[3].payload];
}

async function previousAnswer(
  req,
  conversationId,
  { receiptTopic = false, requireLastMessage = false } = {}
) {
  if (!/^[a-f0-9]{24}$/i.test(String(conversationId || ''))) return null;
  const preferences = await getPreferences(req);
  if (!preferences.store_conversations) return null;
  const row = await (
    await collection('ask_posnic_conversations')
  ).findOne(
    { _id: new ObjectId(conversationId), ...scope(req) },
    { projection: { messages: { $slice: requireLastMessage && !receiptTopic ? -1 : -20 } } }
  );
  const cutoff = retention.cutoffFor(preferences);
  if (requireLastMessage) {
    const last = row?.messages?.at(-1);
    if (last?.role !== 'assistant' || !retention.isCurrent(last, cutoff)) return null;
  }
  const answers = (row?.messages || [])
    .filter((message) => message.role === 'assistant' && retention.isCurrent(message, cutoff))
    .map((message) => message.payload);
  if (!receiptTopic) return answers.at(-1) || null;
  // A failed receipt lookup or a list supersedes an older single bill.
  return (
    answers.findLast(
      (answer) =>
        answer &&
        (answer.receipt_context ||
          answer.recent_sales ||
          [
            'receipt_help',
            'sale_return',
            'sale_editor',
            'recent_sales',
            'largest_bill',
            'top_bills',
            'cash_sale_action',
          ].includes(answer.intent))
    ) || null
  );
}

function signingKey() {
  const key = currentSecret('SESSION_SECRET', process.env.ASK_POSNIC_ACTION_SECRET || undefined);
  if (!key) throw new Error('Configure an action signing secret before using AI Assist actions.');
  return key;
}

function sign(value) {
  return crypto.createHmac('sha256', signingKey()).update(value).digest('base64url');
}

async function createDraft(req, type, payload) {
  if (!ACTION_TYPES.has(type)) throw new Error('That action is not supported.');
  if (type === 'purchase_order') {
    const { orderCents, lineCents } = require('../utils/purchase-order-amount');
    payload = {
      ...payload,
      orders: payload.orders.map((order) => ({
        ...order,
        order_total_cents: orderCents(order.items),
        line_totals_cents: order.items.map((item) => lineCents(item.qty_ordered, item.unit_cost)),
      })),
    };
  }
  const s = scope(req);
  const nonce = crypto.randomBytes(16).toString('hex');
  const expires = Date.now() + 10 * 60 * 1000;
  const draftId = new ObjectId();
  const body = Buffer.from(
    JSON.stringify({ ...s, draft_id: String(draftId), type, payload, nonce, expires })
  ).toString('base64url');
  const token = `${body}.${sign(body)}`;
  if (token.length > MAX_ACTION_TOKEN) throw new Error('Split this action into smaller drafts.');
  const result = await (
    await collection('ask_posnic_action_drafts')
  ).insertOne({
    _id: draftId,
    ...s,
    type,
    payload,
    nonce,
    expires_at: new Date(expires),
    status: 'pending',
    created_at: now(),
  });
  return { id: String(result.insertedId), type, payload, token, expires_at: new Date(expires) };
}

function verifyDraftToken(req, token) {
  if (typeof token !== 'string' || token.length > MAX_ACTION_TOKEN)
    throw new Error('Invalid action confirmation.');
  const [body, signature, extra] = token.split('.');
  if (
    !body ||
    extra !== undefined ||
    !/^[A-Za-z0-9_-]+$/.test(body) ||
    !/^[A-Za-z0-9_-]{43}$/.test(signature || '')
  )
    throw new Error('Invalid action confirmation.');
  const expected = sign(body);
  if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected)))
    throw new Error('Invalid action confirmation.');
  let decoded;
  try {
    decoded = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    throw new Error('Invalid action confirmation.');
  }
  if (
    !decoded ||
    Array.isArray(decoded) ||
    typeof decoded.nonce !== 'string' ||
    !/^[a-f0-9]{32}$/.test(decoded.nonce) ||
    !ACTION_TYPES.has(decoded.type) ||
    !Number.isSafeInteger(decoded.expires)
  )
    throw new Error('Invalid action confirmation.');
  const s = scope(req);
  if (decoded.expires <= Date.now()) throw new Error('This action draft has expired.');
  if (
    decoded.license !== s.license ||
    decoded.branch_id !== s.branch_id ||
    decoded.user_id !== s.user_id
  )
    throw new Error('This action belongs to a different account or outlet.');
  return { decoded, s };
}

// Only the approval shown to this operator can be withdrawn. Reopening
// rotates the nonce. Recovery attempts may already have written records.
async function cancelDraft(req, id, token, permitted, verifyWrite) {
  let review;
  try {
    review = verifyDraftToken(req, token);
  } catch {
    return null;
  }
  const { decoded, s } = review;
  if (
    !/^[a-f0-9]{24}$/.test(id) ||
    decoded.draft_id !== id ||
    !['sale_draft', 'purchase_order'].includes(decoded.type) ||
    !permitted(decoded.type)
  )
    return null;
  const drafts = await collection('ask_posnic_action_drafts');
  const match = {
    _id: new ObjectId(id),
    ...s,
    type: decoded.type,
    nonce: decoded.nonce,
    resume_steps: { $exists: false },
    confirmed_at: { $exists: false },
  };
  await verifyWrite();
  const cancelled = await drafts.updateOne(
    {
      ...match,
      status: 'pending',
      expires_at: { $gt: now() },
      ...pendingDeadline(decoded.expires),
    },
    { $set: { status: 'cancelled', cancelled_at: now() } }
  );
  if (cancelled.modifiedCount === 1)
    await audit(req, 'action_cancelled', { draft_id: id, type: decoded.type }).catch(() => {});
  else if (!(await drafts.findOne({ ...match, status: 'cancelled' }, { projection: { _id: 1 } })))
    return null;
  return { id, type: decoded.type, status: 'cancelled' };
}

// A queued write can reach MongoDB after the request passed validation.
// Both deadlines must still be live at the pending-state transition. Once
// executing, finish the accepted work without splitting a supplier batch.
function pendingDeadline(expires) {
  return {
    $expr: { $and: [{ $gt: ['$expires_at', '$$NOW'] }, { $gt: [new Date(expires), '$$NOW'] }] },
  };
}

async function confirmDraft(req, token, execute) {
  const { decoded, s } = verifyDraftToken(req, token);
  const drafts = await collection('ask_posnic_action_drafts');
  const result = await drafts.findOneAndUpdate(
    {
      license: s.license,
      branch_id: s.branch_id,
      user_id: s.user_id,
      // Older pending tokens are still scoped by their unique nonce until expiry.
      ...(decoded.draft_id !== undefined && { _id: new ObjectId(decoded.draft_id) }),
      nonce: { $eq: decoded.nonce },
      type: { $eq: decoded.type },
      expires_at: { $gt: now() },
      ...pendingDeadline(decoded.expires),
      status: 'pending',
    },
    {
      $set: {
        status: 'executing',
        confirmed_at: now(),
        execution_owner: require('./ask-posnic-execution-owner').current(),
      },
    },
    { returnDocument: 'after' }
  );
  if (!result) throw new Error('This action expired, was already used or was cancelled.');
  try {
    let payload = result.payload;
    if (result.resume_steps) {
      const saved = await savedActionRecords(result, s);
      const remaining = require('./ask-posnic-action-identity')
        .records(result)
        .filter((ref) => !saved.some((row) => row.step === ref.step))
        .map((ref) => ref.step);
      if (JSON.stringify(remaining) !== JSON.stringify(result.resume_steps))
        throw new Error(
          'Saved orders changed since the recovery review. Review the remaining orders again.'
        );
      if (result.type === 'purchase_order')
        payload = { ...payload, orders: result.resume_steps.map((step) => payload.orders[step]) };
    }
    if (
      !require('node:util').isDeepStrictEqual(JSON.parse(JSON.stringify(payload)), decoded.payload)
    )
      throw new Error('The draft changed since approval. Review a new draft before saving.');
    // A draft can be deleted in Purchase Orders between attempts. Preserve
    // successful steps so a missing row cannot become a fresh instruction.
    async function recordPurchaseStep(step) {
      const write = await drafts.updateOne(
        { _id: result._id, ...s, status: 'executing', type: 'purchase_order' },
        { $addToSet: { saved_purchase_steps: step } }
      );
      if (!write.matchedCount) throw new Error('Check purchase order progress before continuing.');
    }
    const output =
      typeof execute === 'function'
        ? await execute(result.type, payload, result, recordPurchaseStep)
        : null;
    await verifyActionOutput(result, s, payload, output);
    const completed = await drafts.updateOne(
      { _id: result._id, ...s, status: 'executing' },
      { $set: { status: 'completed', completed_at: now(), output } }
    );
    // A concurrent status check may already have recovered this exact action.
    if (
      completed.matchedCount !== 1 &&
      !(await drafts.findOne(
        { _id: result._id, ...s, status: 'completed' },
        { projection: { _id: 1 } }
      ))
    )
      throw new Error('Check the action status before continuing.');
    // The durable action row remains authoritative if the audit projection fails.
    await projectCompletedAction(req, result, output).catch(() => {});
    return { id: String(result._id), type: result.type, status: 'completed', payload, output };
  } catch (error) {
    await drafts
      .updateOne(
        { _id: result._id, status: 'executing' },
        { $set: { status: 'needs_review', failed_at: now(), error: clean(error.message, 300) } }
      )
      .catch(() => {});
    await audit(req, 'action_failed', {
      type: decoded.type,
      draft_id: String(result._id),
      error: clean(error.message, 300),
    }).catch(() => {});
    throw error;
  }
}

// A successful repository response alone cannot prove a business write.
// Verify the exact records in this shop and outlet before projecting completion.
async function verifyActionOutput(draft, s, payload, output) {
  const mismatch = () => {
    throw new Error('The saved record could not be verified. Check the action before continuing.');
  };
  if (draft.type === 'purchase_return') {
    if (
      output?.purchase_id !== payload.id ||
      typeof output.return_id !== 'string' ||
      !/^[a-f0-9]{24}$/.test(output.return_id)
    )
      mismatch();
    const saved = await savedSupplierReturn(draft, s);
    if (!saved || saved.return_id !== output.return_id) mismatch();
    return;
  }

  const saved = await savedActionRecords(draft, s);
  const refs = require('./ask-posnic-action-identity').records(draft);
  if (saved.length !== refs.length) mismatch();
  // Resumed purchase batches return only the steps covered by this approval.
  const steps = draft.resume_steps || refs.map((ref) => ref.step);
  const results =
    draft.type === 'purchase_order'
      ? output?.purchase_orders
      : [output?.[draft.type === 'sale_draft' ? 'quotation' : draft.type]];
  if (!Array.isArray(results) || !results.length || results.length !== steps.length) mismatch();
  for (const [index, step] of steps.entries()) {
    const row = saved[step],
      result = results[index];
    if (!row || row.step !== step || String(result?.id ?? result?._id) !== row.id) mismatch();
    if (draft.type === 'purchase_order' && (!row.po_id || result.po_id !== row.po_id)) mismatch();
    if (draft.type === 'sale_draft' && (!row.quote_id || result.quote_id !== row.quote_id))
      mismatch();
    if (draft.type === 'stock_count' && result.item_count !== payload.items.length) mismatch();
  }
}

async function savedActionRecords(draft, s, conflicts = []) {
  const identity = require('./ask-posnic-action-identity');
  const refs = identity.records(draft);
  const wall = {
    license: new ObjectId(s.license),
    branch_id: new ObjectId(s.branch_id),
    ask_posnic_action_id: String(draft._id),
  };
  const saved = [];
  for (const ref of refs) {
    const row = await (
      await collection(ref.collection)
    ).findOne(
      { _id: ref.id, ...wall, ask_posnic_step: ref.step },
      { projection: identity.outputProjection(draft.type) }
    );
    const previouslySaved =
      draft.type === 'purchase_order' &&
      (draft.saved_purchase_steps?.includes(ref.step) ||
        (draft.resume_steps && !draft.resume_steps.includes(ref.step)));
    if (row ? !identity.matchesApprovedRows(draft, row) : previouslySaved) {
      conflicts.push(ref.step);
      continue;
    }
    if (row)
      saved.push({
        id: String(row._id),
        step: ref.step,
        ...(row.po_id ? { po_id: row.po_id } : {}),
        ...(row.quote_id ? { quote_id: row.quote_id } : {}),
        ...(draft.type === 'stock_count' && { item_count: row.items.length }),
      });
  }
  return saved;
}

// Only unsubmitted drafts can replace a lost review. Keep the original deadline
// and rotate the nonce atomically so another open tab cannot confirm it too.
function pendingReview(draft) {
  return (
    draft.status === 'pending' &&
    !draft.resume_steps &&
    !draft.confirmed_at &&
    ['stock_count', 'sale_draft', 'purchase_order'].includes(draft.type) &&
    draft.expires_at instanceof Date &&
    Number.isFinite(draft.expires_at.getTime())
  );
}

function canReopen(draft) {
  return pendingReview(draft) && draft.expires_at.getTime() > Date.now();
}

async function resumeDraft(req, id, validate, reopen = false, permitted) {
  if (!/^[a-f0-9]{24}$/i.test(String(id || ''))) throw new Error('Action not found.');
  const s = scope(req),
    drafts = await collection('ask_posnic_action_drafts');
  const draft = await drafts.findOne({ _id: new ObjectId(id), ...s });
  if (draft && permitted && !permitted(draft.type, draft.payload))
    throw Object.assign(new Error('Your role cannot recover this action type.'), {
      statusCode: 403,
    });
  if (reopen) {
    if (!draft || !canReopen(draft)) throw new Error('This pending review is no longer available.');
    const { payload, type, expires_at } = draft;
    const remaining = require('./ask-posnic-action-identity').records(draft).length;
    const conflicts = [];
    if ((await savedActionRecords(draft, s, conflicts)).length || conflicts.length)
      throw new Error('A saved record exists. Check the action status before continuing.');
    await validate(payload, type);
    const nonce = crypto.randomBytes(16).toString('hex');
    const body = Buffer.from(
      JSON.stringify({
        ...s,
        draft_id: String(draft._id),
        type,
        payload,
        nonce,
        expires: expires_at.getTime(),
      })
    ).toString('base64url');
    const token = body + '.' + sign(body);
    if (token.length > MAX_ACTION_TOKEN) throw new Error('Split this action into smaller drafts.');
    const updated = await drafts.updateOne(
      {
        _id: draft._id,
        ...s,
        type,
        status: 'pending',
        nonce: draft.nonce,
        ...pendingDeadline(expires_at.getTime()),
        expires_at: { $eq: expires_at, $gt: now() },
        resume_steps: { $exists: false },
        confirmed_at: { $exists: false },
      },
      { $set: { nonce, reviewed_at: now() } }
    );
    if (updated.modifiedCount !== 1)
      throw new Error('The review changed or expired. Refresh recent actions.');
    await audit(req, 'action_reopened', { draft_id: id, type }).catch(() => {});
    return { id, type, payload, token, expires_at, recovery: { saved: [], remaining } };
  }
  // Executing workers may still write. Elapsed time alone cannot prove they
  // stopped, so only a recorded failure can release a batch for another review.
  if (
    !draft ||
    draft.type === 'purchase_return' ||
    !(draft.status === 'needs_review' || (draft.status === 'pending' && draft.resume_steps))
  )
    throw new Error('This action is not available for recovery review.');
  const conflicts = [];
  const saved = await savedActionRecords(draft, s, conflicts);
  if (conflicts.length) throw new Error('A saved record changed. Review it before continuing.');
  const remaining = require('./ask-posnic-action-identity')
    .records(draft)
    .filter((ref) => !saved.some((row) => row.step === ref.step))
    .map((ref) => ref.step);
  if (!remaining.length)
    throw new Error('All records are already saved; refresh the action status.');
  const payload =
    draft.type === 'purchase_order'
      ? { ...draft.payload, orders: remaining.map((step) => draft.payload.orders[step]) }
      : draft.payload;
  await validate(payload, draft.type);
  const nonce = crypto.randomBytes(16).toString('hex'),
    expires = Date.now() + 10 * 60 * 1000;
  const body = Buffer.from(
    JSON.stringify({
      ...s,
      draft_id: String(draft._id),
      type: draft.type,
      payload,
      resume_steps: remaining,
      nonce,
      expires,
    })
  ).toString('base64url');
  const token = `${body}.${sign(body)}`;
  if (token.length > MAX_ACTION_TOKEN) throw new Error('Split this action into smaller drafts.');
  const updated = await drafts.updateOne(
    { _id: draft._id, ...s, status: draft.status, nonce: draft.nonce },
    {
      $set: {
        nonce,
        expires_at: new Date(expires),
        status: 'pending',
        resume_steps: remaining,
        reviewed_saved: saved,
        reviewed_at: now(),
      },
    }
  );
  if (updated.modifiedCount !== 1) throw new Error('This batch changed. Check its status again.');
  await audit(req, 'action_recovery_review', { draft_id: id, saved, remaining }).catch(() => {});
  return {
    id,
    type: draft.type,
    payload,
    token,
    expires_at: new Date(expires),
    recovery: { saved, remaining: remaining.length },
  };
}

async function savedSupplierReturn(draft, s) {
  const payload = draft.payload;
  if (!payload?.expected || !ObjectId.isValid(payload.id)) return null;
  const returns = require('../models/receiving-return.model');
  const receipt = await (
    await collection('receivings')
  ).findOne(
    {
      ...(await purchaseScope({ branchId: s.branch_id, licenseId: s.license })),
      _id: new ObjectId(payload.id),
      'items_return.returnArray.assist_action_id': String(draft._id),
    },
    { projection: { ...returns.currencyProjection, items_return: 1 } }
  );
  const events = receipt?.items_return?.filter(
    (r) => r.returnArray?.assist_action_id === String(draft._id)
  );
  if (events?.length !== 1) return null;
  const returnId = String(events[0].returnArray.returnObjId);
  if (!/^[a-f0-9]{24}$/.test(returnId) || !returns.matchesReview(receipt, returnId, payload))
    return null;
  return { purchase_id: payload.id, return_id: returnId };
}

async function supplierReturnOutcome(req, draft, s, drafts, readOnly, verify) {
  const id = String(draft._id);
  const result = {
    id,
    type: draft.type,
    expected: 1,
    remaining: 1,
    saved: [],
    resumable: false,
    status: draft.status,
  };
  if (!['executing', 'needs_review', 'completed'].includes(draft.status)) return result;
  const output = await savedSupplierReturn(draft, s);
  if (
    !output ||
    (draft.output &&
      (draft.output.purchase_id !== output.purchase_id ||
        draft.output.return_id !== output.return_id))
  ) {
    if (
      draft.status !== 'executing' ||
      Date.now() - new Date(draft.confirmed_at).getTime() > 120000
    )
      result.status = 'needs_review';
    return result;
  }
  await verify?.();
  if (!readOnly && draft.status !== 'completed') {
    const recovered = await drafts.updateOne(
      { _id: draft._id, ...s, status: draft.status },
      { $set: { status: 'completed', completed_at: now(), output } }
    );
    if (recovered.matchedCount !== 1) return result;
    await audit(req, 'action_recovered', { draft_id: id, type: draft.type, output }).catch(
      () => {}
    );
  }
  // A verified return must be audited even when the user can only view it.
  await projectCompletedAction(req, draft, output).catch(() => {});
  return { ...result, status: 'completed', remaining: 0, saved: [{ step: 0, ...output }] };
}

// This is a directory of action attempts, never proof of a business write.
// Return no saved tokens, draft payloads, customer details or failure text.
async function actionHistory(req, types, { before, unfinished } = {}) {
  if (before !== undefined && (typeof before !== 'string' || !/^[a-f0-9]{24}$/.test(before)))
    throw Object.assign(new Error('Invalid action cursor.'), { statusCode: 400 });
  const wall = scope(req);
  const filter = {
    ...wall,
    type: { $in: types },
    ...(before && { _id: { $lt: new ObjectId(before) } }),
  };
  if (unfinished)
    filter.$or = [
      { status: { $in: ['needs_review', 'executing'] } },
      { status: 'pending', expires_at: { $gt: new Date() } },
      { status: 'pending', resume_steps: { $exists: true } },
    ];
  const drafts = await collection('ask_posnic_action_drafts');
  const rows = await drafts
    .find(filter, {
      projection: {
        type: 1,
        status: 1,
        created_at: 1,
        expires_at: 1,
        attempted: { $ne: [{ $type: '$resume_steps' }, 'missing'] },
      },
    })
    .sort({ _id: -1 })
    .limit(6)
    .toArray();
  const entries = rows.slice(0, 5).map((row) => ({
    id: String(row._id),
    type: row.type,
    created_at: row.created_at,
    status:
      row.status === 'pending'
        ? row.attempted
          ? 'needs_review'
          : row.expires_at > new Date()
            ? 'pending'
            : 'expired'
        : row.status,
  }));
  return {
    version: 1,
    branch_id: wall.branch_id,
    entries,
    next: rows.length > 5 ? entries[4].id : null,
  };
}

async function actionOutcome(req, id, permitted, { readOnly = false, verify } = {}) {
  if (!/^[a-f0-9]{24}$/i.test(String(id || ''))) return null;
  const s = scope(req);
  const drafts = await collection('ask_posnic_action_drafts');
  const draft = await drafts.findOne({ _id: new ObjectId(id), ...s });
  if (!draft) return null;
  if (permitted && !permitted(draft.type, draft.payload)) return { type: draft.type, denied: true };
  if (draft.type === 'purchase_return')
    return supplierReturnOutcome(req, draft, s, drafts, readOnly, verify);
  const refs = require('./ask-posnic-action-identity').records(draft);
  const conflicts = [];
  const saved = await savedActionRecords(draft, s, conflicts);
  if (conflicts.length)
    return {
      id,
      type: draft.type,
      status: 'needs_review',
      saved,
      expected: refs.length,
      remaining: refs.length - saved.length,
      resumable: false,
    };
  // Revalidate after loading the underlying records, before any recovery write.
  if (saved.length === refs.length || draft.status === 'completed') await verify?.();
  const allSaved = saved.length === refs.length;
  let status = draft.status;
  // Missing records on an already completed action require investigation.
  // Never release a second write for a record that may have been removed.
  if (!allSaved && status === 'completed') status = 'needs_review';
  if (allSaved && ['executing', 'needs_review'].includes(status)) {
    status = 'completed';
    // Report verified records in either mode. Only a write-enabled session
    // may reconcile the draft, and only the winning reader logs recovery.
    if (!readOnly) {
      const recovered = await drafts.updateOne(
        { _id: draft._id, ...s, status: { $in: ['executing', 'needs_review'] } },
        { $set: { status, completed_at: now(), recovered_records: saved } }
      );
      if (recovered.modifiedCount === 1)
        await audit(req, 'action_recovered', { draft_id: id, type: draft.type, saved }).catch(
          () => {}
        );
    }
  } else if (saved.length && !allSaved && status !== 'pending') status = 'partial';
  else if (status === 'executing' && Date.now() - new Date(draft.confirmed_at).getTime() > 120000)
    status = 'needs_review';
  // Backfill the original completion audit once, including read-only lookups.
  if (status === 'completed')
    await projectCompletedAction(req, draft, draft.output || { records: saved }).catch(() => {});
  const pending = !saved.length && pendingReview(draft);
  const expired = pending && draft.expires_at.getTime() <= Date.now();
  const recoverable =
    !allSaved &&
    (draft.status === 'needs_review' ||
      (draft.status === 'pending' && Boolean(draft.resume_steps)));
  return {
    id,
    type: draft.type,
    status,
    saved,
    expected: refs.length,
    remaining: refs.length - saved.length,
    resumable: !readOnly && recoverable,
    ...(!readOnly && pending && !expired && { reopenable: true }),
    ...(expired
      ? { review_blocked: 'expired' }
      : readOnly && (pending || recoverable) && { review_blocked: 'read_only' }),
  };
}

async function projectCompletedAction(req, draft, output) {
  // A stable audit ID lets status reads repair a missing audit entry exactly once.
  const result = await (
    await collection('ask_posnic_audit')
  ).updateOne(
    { _id: `action_confirmed:${draft._id}` },
    {
      $setOnInsert: {
        ...scope(req),
        event: 'action_confirmed',
        at: draft.completed_at || now(),
        detail: { type: draft.type, draft_id: String(draft._id), output },
      },
    },
    { upsert: true }
  );
  if (result?.upsertedCount === 1)
    void require('./ask-posnic-metrics.service').record(
      { licenseId: scope(req).license },
      'quality',
      { actions_confirmed: 1 }
    );
}

// An interrupted standalone import may need to finish its audit after
// the catalogue has changed again. The review ID identifies this one event.
async function auditFileImport(req, review) {
  const detail = { kind: 'import', review: String(review) };
  const key = { _id: review, ...scope(req), event: 'assist_file_applied', detail };
  await (
    await collection('ask_posnic_audit')
  ).updateOne(key, { $setOnInsert: { at: now() } }, { upsert: true });
}

async function audit(req, event, detail, session) {
  const s = scope(req);
  await (
    await collection('ask_posnic_audit')
  ).insertOne({ ...s, event, detail, at: now() }, { session });
  const counter =
    event === 'answer_feedback' && ['helpful', 'not_helpful'].includes(detail?.rating)
      ? detail.rating
      : null;
  if (counter)
    void require('./ask-posnic-metrics.service').record({ licenseId: s.license }, 'quality', {
      [counter]: 1,
    });
}

async function listAudit(req) {
  const s = scope(req);
  return (await collection('ask_posnic_audit'))
    .find({ license: s.license }, { projection: { 'detail.token': 0, 'detail.key': 0 } })
    .sort({ at: -1 })
    .limit(100)
    .toArray();
}

async function usage(req) {
  const s = scope(req);
  const cutoff = retention.cutoffFor(await getPreferences(req));
  const [questions, actions, documents, unanswered, feedback] = await Promise.all([
    (await collection('ask_posnic_audit')).countDocuments({
      license: s.license,
      event: 'question',
    }),
    (await collection('ask_posnic_audit')).countDocuments({
      license: s.license,
      event: 'action_confirmed',
    }),
    (await collection('ask_posnic_documents')).countDocuments({
      license: s.license,
      status: 'published',
    }),
    (await collection('ask_posnic_audit')).countDocuments({
      license: s.license,
      event: 'question',
      'detail.intent': 'help',
      'detail.verified': false,
    }),
    (await collection('ask_posnic_feedback')).countDocuments({
      license: s.license,
      at: { $type: 'date', $gte: cutoff },
    }),
  ]);
  return {
    questions,
    confirmed_actions: actions,
    published_documents: documents,
    unanswered,
    feedback,
  };
}

async function saveFeedback(req, input) {
  const s = scope(req);
  const rating =
    input?.rating === 'helpful' ? 'helpful' : input?.rating === 'not_helpful' ? 'not_helpful' : '';
  if (!rating) throw new Error('Choose helpful or not helpful.');
  const row = {
    ...s,
    conversation_id: clean(input.conversation_id, 40),
    intent: clean(input.intent, 50),
    rating,
    note: clean(input.note, 500),
    at: now(),
  };
  await (await collection('ask_posnic_feedback')).insertOne(row);
  await audit(req, 'answer_feedback', { intent: row.intent, rating });
  return { rating };
}

module.exports = {
  historyCursor,
  nextHistoryCursor,
  historyPage,
  removeChat,
  checkoutHistory,
  scope,
  saveDocument,
  getDocument,
  refreshKnowledgeHistory,
  listDocuments,
  setDocumentStatus,
  importBundle,
  importShopBundle,
  retrieve,
  currentMatches,
  saveMessage,
  liveOrderReport,
  history,
  clarificationQuestion,
  adjacentAnswers,
  previousAnswer,
  deleteHistory,
  createDraft,
  resumeDraft,
  cancelDraft,
  confirmDraft,
  actionOutcome,
  actionHistory,
  audit,
  auditFileImport,
  listAudit,
  usage,
  saveFeedback,
  getPreferences,
  preferenceVersion,
  savePreferences,
  setResponseLanguage,
  capabilityAllowed,
  normalizeRoles,
  normalizeQuestion,
};
