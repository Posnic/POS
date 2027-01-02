'use strict';

const { ObjectId } = require('mongodb');
const netPrice = require('./ai-assist-net-price');
const { policy } = require('../utils/currency');
const { activeCatalog } = require('./ask-posnic-catalog');
const { allowed } = require('./ai-assist-operator');
const platform = require('./ask-posnic-platform.service');
const dashboard = require('../controllers/dashboard.controller');

const { photoList } = require('../utils/online-ordering');

const incompleteInquiry =
  /^(?:(?:please )?(?:find|list|show(?: me)?|identify|which) )?(?:all )?(?:incomplete (?:items|products|listings)|(?:items|products|listings) (?:(?:(?:with|have|that have) (?:missing|incomplete)|(?:are )?missing) (?:information|details|info)|are incomplete))[?.!]?$/i;
const catalogInquiry =
  /^what(?:['’]?s| is) missing (?:in|from) (?:my |our |the )?(?:product |item )?catalog(?:ue)?[?.!]?$/i;
const singleGapReports = new Map([
  ['price', 'missing_selling_prices'],
  ['cost', 'missing_purchase_costs'],
  ['image', 'missing_product_images'],
]);
const reportFields = new Map([...singleGapReports].map(([field, intent]) => [intent, field]));

// Current catalogue only. A historical sale or a change in price requires a different workflow.
const tamilBelowCost =
  /^(?:தற்போது |இப்போது )?(?:கொள்முதல் விலையை|அடக்க விலையை|செலவை) விட (?:குறைவாக|குறைந்த விலையில்) (?:விற்கப்படும்|விற்கும்) (?:பொருட்கள்|தயாரிப்புகள்)(?: எவை| பட்டியல்| காட்டுங்கள்)?\s*[?.!]*$/u;
const belowCostInquiry =
  /^(?:(?:please|show|me|find|list|which|identify|all|any|the)\s+)*(?:items|products|skus)\s+(?:(?:whose|are|with|that|sell|selling|priced|prices?|retail|currently)\s+)*(?:below|under|less than|lower than)\s+(?:their\s+)?(?:purchase |buying |unit )?(?:costs?|purchase prices?)(?: (?:after (?:removing |excluding )?|excluding |net of |without )(?:included |sales )?(?:tax|gst|vat))?[?.!]*$/i;

const variablePriceFlags = [true, 'true', 1, '1'];
const quantities = require('./ai-assist-stock-quantity');
const stockBalances = {
  out_of_stock: {
    filter: { $lte: 0 },
    title: 'Out of stock',
    label: 'out of stock',
    description: 'zero or negative stock',
  },
  negative_stock: {
    filter: { $lt: 0 },
    title: 'Negative inventory',
    label: 'below zero',
    description: 'negative stock',
  },
  zero_stock: {
    filter: { $eq: 0 },
    title: 'Zero inventory',
    label: 'at zero',
    description: 'exactly zero stock',
  },
};
const valuation = require('./ai-assist-stock-value');
const reportLanguage = require('./ai-assist-valuation-language');
const margin = require('./ai-assist-margin-review');
const reportIntents = [
  'duplicate_products',
  margin.intent,
  valuation.intent,
  ...Object.keys(stockBalances),
  'stock_quantity',
  'below_purchase_cost',
  'missing_purchase_costs',
  'missing_selling_prices',
  'missing_product_images',
  'incomplete_catalog',
  'catalog_name_review',
];

function reportPage(sort, exportPage, projection) {
  const preview = [{ $sort: exportPage ? { _id: 1 } : sort }, { $limit: exportPage ? 201 : 50 }];
  if (projection) preview.push({ $project: projection });
  return {
    $facet: {
      count: exportPage ? [{ $limit: 1 }, { $count: 'value' }] : [{ $count: 'value' }],
      preview,
    },
  };
}

async function catalogPages(cursor, columns, exportPage, rowFor, compare) {
  const fingerprint = (batch) =>
    require('node:crypto')
      .createHash('sha256')
      .update(JSON.stringify([columns, batch]))
      .digest('hex');
  // Keep the first 50 ranked items in the preview, but hash every export
  // page in cursor order so an off-screen change cannot go unnoticed.
  const preview = [],
    batch = [],
    pageHashes = [];
  // Sort by the stored name, even when the table displays a fallback label.
  const rank = (a, b) => compare(a.pair, b.pair, a.name, b.name);
  let count = 0;
  for await (const item of cursor) {
    const pair = [String(item._id), rowFor(item)];
    count++;
    if (exportPage) {
      preview.push(pair);
      continue;
    }
    batch.push(pair);
    if (batch.length === 200) {
      pageHashes.push(fingerprint(batch));
      batch.length = 0;
    }
    const entry = { pair, name: item.name };
    if (preview.length < 50 || rank(entry, preview[49]) < 0) {
      preview.push(entry);
      preview.sort(rank);
      if (preview.length > 50) preview.pop();
    }
  }
  if (batch.length) pageHashes.push(fingerprint(batch));
  const pairs = exportPage ? preview : preview.map((entry) => entry.pair);
  const table = { columns, itemIds: pairs.map((p) => p[0]), rows: pairs.map((p) => p[1]) };
  return {
    table,
    count,
    pageHashes,
    pageHash: exportPage ? fingerprint(preview.slice(0, 200)) : undefined,
  };
}

async function depletedStock(items, match, exportPage, model, intent, quantity) {
  const balance =
    intent === 'stock_quantity' ? quantities.describe(quantity) : stockBalances[intent];
  const demo = await require('./demo-data').filter({
    branchId: model.branchId,
    licenseId: model.licenseId,
  });
  const cursor = items.aggregate(
    [
      {
        $match: {
          ...match,
          ...demo,
          track_inventory: { $in: [true, 'true'] },
          available_quantity: { $type: ['string', 'int', 'long', 'double', 'decimal'] },
          ...(exportPage?.after ? { _id: { $gt: exportPage.after } } : {}),
        },
      },
      {
        $set: {
          onHand: {
            $convert: { input: '$available_quantity', to: 'double', onError: null, onNull: null },
          },
        },
      },
      {
        $match: { onHand: { $gte: -Number.MAX_VALUE, $lte: Number.MAX_VALUE, ...balance.filter } },
      },
      { $sort: { _id: 1 } },
      ...(exportPage ? [{ $limit: 201 }] : []),
      { $project: { name: 1, itemid: 1, sku: 1, onHand: 1 } },
    ],
    { maxTimeMS: 15000, allowDiskUse: true }
  );
  const columns = ['Product', 'SKU', 'On hand'];
  const compare = (a, b) =>
    a[1][2] - b[1][2] ||
    Buffer.compare(Buffer.from(a[1][0]), Buffer.from(b[1][0])) ||
    a[0].localeCompare(b[0]);
  const { table, count, pageHashes, pageHash } = await catalogPages(
    cursor,
    columns,
    exportPage,
    (item) => [
      String(item.name || 'Unnamed product'),
      String(item.itemid || item.sku || '—'),
      item.onHand,
    ],
    compare
  );
  if (exportPage) return { presentation: table, pageHash };
  return {
    pageHashes,
    intent,
    source: 'Outlet item catalog',
    link: '#/items',
    answer: quantity
      ? count +
        ' tracked product' +
        (count === 1 ? '' : 's') +
        ' with ' +
        balance.description +
        ' at this outlet.'
      : count
        ? count +
          (count === 1 ? ' product is' : ' products are') +
          ' ' +
          balance.label +
          ' at this outlet.'
        : 'No active tracked products have ' + balance.description + ' at this outlet.',
    presentation: {
      version: 1,
      title: balance.title,
      ...table,
      stockCount: count,
      note:
        count > 50
          ? 'Showing the first 50 products. Download the full CSV for all matching items.'
          : 'Active tracked products with ' + balance.description + '.',
    },
  };
}

const nameReports = Object.freeze(['catalog_name_review', 'duplicate_products']);
const namePreview = 'Showing the first 50 products. ';
const nameReviewNote = 'Check the SKU. Distinct products can share a name.';

function mayEditNames(req, preferences) {
  return (
    allowed(req.user, 'item', 'write') &&
    platform.capabilityAllowed(preferences, 'actions', req.user)
  );
}

// An item editor may rename products without being allowed to combine stock.
function mayReviewMerge(req, preferences) {
  return (
    dashboard.canSeeFinancials(req.user) &&
    platform.capabilityAllowed(preferences, 'insights', req.user)
  );
}

function savedNameReview(payload, req, preferences, mode) {
  if (!payload.presentation?.itemEditor) return payload;
  const edit = mode && mode !== 'read' && mayEditNames(req, preferences);
  const duplicates = payload.intent === 'duplicate_products';
  if (edit && (!duplicates || mayReviewMerge(req, preferences))) return payload;
  const presentation = { ...payload.presentation };
  if (!edit) delete presentation.itemEditor;
  presentation.note =
    (presentation.note?.startsWith(namePreview) ? namePreview : '') + nameReviewNote;
  if (!duplicates || !presentation.rows?.length) return { ...payload, presentation };
  const { suggestions, ...report } = payload;
  return { ...report, presentation, answer: duplicateNotice };
}

const duplicateNotice = 'Check each SKU. Ask someone with merge access to review the stock.';
function duplicateAnswer(count, canMerge, locale) {
  if (locale === 'hi')
    return count
      ? count + ' आइटम के नाम इस दुकान में दोहराए गए हैं। हर आइटम का SKU जाँचें।'
      : 'इस दुकान में कोई नाम दोहराया नहीं गया है।';
  if (locale === 'ta')
    return count
      ? 'இந்தக் கிளையில் ' +
          count +
          ' பொருட்களின் பெயர்கள் மீண்டும் வருகின்றன. ஒவ்வொரு SKU குறியீட்டையும் சரிபார்க்கவும்.'
      : 'இந்தக் கிளையில் ஒரே பெயரில் பல பொருட்கள் இல்லை.';
  if (!count) return 'No duplicate product names found at this outlet.';
  return (
    count +
    ' products share names at this outlet. ' +
    (canMerge ? 'Check each SKU before merging.' : duplicateNotice)
  );
}

async function reviewNames(items, match, canEdit, exportPage, duplicates, canMerge, locale) {
  // Mongo's default PCRE whitespace classes miss non-ASCII separators.
  // Match the editor's JS trim and whitespace rules, including imported BOMs.
  const separator = String.raw`\p{Z}\x09-\x0d\x{feff}`;
  const [result] = await items
    .aggregate(
      [
        { $match: match },
        {
          $project: {
            name: { $cond: [{ $eq: [{ $type: '$name' }, 'string'] }, '$name', ''] },
            itemid: 1,
            sku: 1,
          },
        },
        { $set: { words: { $regexFindAll: { input: '$name', regex: '[^' + separator + ']+' } } } },
        {
          $set: {
            cleaned: {
              $reduce: {
                input: '$words',
                initialValue: '',
                in: {
                  $concat: [
                    '$$value',
                    { $cond: [{ $eq: ['$$value', ''] }, '', ' '] },
                    '$$this.match',
                  ],
                },
              },
            },
          },
        },
        {
          $setWindowFields: {
            partitionBy: '$cleaned',
            output: { shared: { $sum: 1, window: { documents: ['unbounded', 'unbounded'] } } },
          },
        },
        {
          $set: {
            spacing: {
              $regexMatch: { input: '$name', regex: '^ | $|  |(?! )[' + separator + ']' },
            },
          },
        },
        {
          $match: duplicates
            ? { cleaned: { $ne: '' }, shared: { $gt: 1 } }
            : { $or: [{ cleaned: '' }, { spacing: true }, { shared: { $gt: 1 } }] },
        },
        ...(exportPage?.after ? [{ $match: { _id: { $gt: exportPage.after } } }] : []),
        reportPage({ cleaned: 1, _id: 1 }, exportPage),
      ],
      { collation: { locale: 'en', strength: 2 }, allowDiskUse: true }
    )
    .toArray();
  const count = result.count[0]?.value || 0;
  return {
    intent: duplicates ? 'duplicate_products' : 'catalog_name_review',
    link: '#/items',
    source: 'Outlet item catalog',
    answer: duplicates
      ? duplicateAnswer(count, canMerge, locale)
      : count
        ? count +
          (count === 1 ? ' product name needs' : ' product names need') +
          ' review at this outlet.'
        : 'No missing names, spacing issues or shared names were found at this outlet.',
    presentation: {
      version: 1,
      title: duplicates ? 'Possible duplicates' : 'Product names to review',
      columns: ['Current name', 'SKU', 'Reason'],
      itemIds: result.preview.map((item) => String(item._id)),
      ...(canEdit ? { itemEditor: true } : {}),
      rows: result.preview.map((item) => {
        const reasons = [];
        if (!item.cleaned) reasons.push('Missing name');
        else {
          if (item.spacing) reasons.push('Extra or irregular spacing');
          if (item.shared > 1)
            reasons.push(
              'Shared name across ' + item.shared + ' records (ignoring case and spacing)'
            );
        }
        return [
          item.cleaned ? item.name : 'Unnamed product',
          item.itemid || item.sku || '\u2014',
          reasons.join('. '),
        ];
      }),
      note:
        (count > 50 ? namePreview : '') +
        (duplicates && canMerge && count
          ? 'To review a merge, type “Merge SKU OLD into SKU KEEP” using the two codes.'
          : nameReviewNote),
    },
  };
}

// Parse only complete field lists. Never silently discard an unrecognised qualifier.
const gapFields = {
  name: /^(?:(?:product|item) )?names?$/,
  sku: /^(?:skus?|item codes?)$/,
  price: /^(?:(?:selling|sale|retail) )?prices?(?: set)?$/,
  cost: /^(?:costs?|cost prices?|(?:purchase|supplier|buying|purchasing|acquisition) (?:costs?|prices?))$/,
  image: /^(?:(?:item|product) )?(?:images?|photos?|pictures?)$/,
};
function validGaps(gaps) {
  return (
    gaps &&
    ['any', 'all'].includes(gaps.match) &&
    Array.isArray(gaps.fields) &&
    gaps.fields.length > 0 &&
    gaps.fields.length <= Object.keys(gapFields).length &&
    new Set(gaps.fields).size === gaps.fields.length &&
    gaps.fields.every((key) => typeof key === 'string' && Object.hasOwn(gapFields, key))
  );
}
// Keep the whole subject and predicate anchored. Dropping a qualifier
// here would turn a filtered question into an outlet-wide export.
const missingPhoto = [
  /^(?:¿?(?:qué|cuáles)|mostrar|listar) (?:productos|artículos)(?: del catálogo)? (?:aún |todavía )?(?:no tienen|están sin|andan sin|sin) (?:una )?(?:fotos?|imágenes|imagen|fotografías?)(?: de producto)?(?: todavía| aún|, pues)?$/u,
  /^¿?a (?:qué|cuáles) (?:productos|artículos)(?: del catálogo)? les falta (?:la )?(?:foto|imagen|fotografía)$/u,
  /^(?:quais|mostrar|listar) (?:produtos|itens)(?: do catálogo)? (?:ainda )?(?:não t[eê]m|estão sem|tá sem|sem) (?:uma )?(?:fotos?|imagens|imagem|fotografias?)(?: de produto)?(?:, hein)?$/u,
  /^(?:कैटलॉग में )?(?:ऐसे )?(?:किन|कौन(?:-कौन)? (?:से|सी)) (?:कैटलॉग )?(?:आइटम(?:्स)?|उत्पाद(?:ों)?|सामान|चीजों) (?:में |पर |की |हैं जिनकी )?(?:अभी तक )?(?:कैटलॉग में )?(?:कोई |उत्पाद )?(?:चित्र|फोटो|तस्वीर)(?: ही)? नहीं (?:है|हैं|लगी|लगा)$/u,
  /^(?:எந்த|எந்தெந்த) (?:கேட்டலாக் |கேட்டகால் |பட்டியல் )?(?:பொருட்களுக்கு|தயாரிப்புகளுக்கு|சரக்குகளுக்கு|ஐட்டங்களுக்கு) (?:இன்னும் )?(?:தயாரிப்பு )?(?:படம்|படமே|புகைப்படம்|புகைப்படமே) (?:இல்லை|இல்லாம இருக்கு)$/u,
  /^(?:கேட்டக்கள்ல |கேட்டலாக் பட்டியலில் |பட்டியலில் )?(?:படம்|படமே|புகைப்படம்|புகைப்படமே) இல்லாத (?:பொருட்கள்|தயாரிப்புகள்|ஐட்டங்கள்|ஐட்டங்க) (?:எவை|எந்தே|என்ன)$/u,
];
const photoCopy = {
  en: ['Products without photos', 'In Inventory → Items, open a product to check its photo.'],
  es: ['Productos sin foto', 'En Inventory → Items, abre un producto para comprobar su foto.'],
  pt: ['Produtos sem foto', 'Em Inventory → Items, abra um produto para conferir a foto.'],
  hi: ['बिना फ़ोटो वाले उत्पाद', 'Inventory → Items में उत्पाद खोलकर उसकी फ़ोटो देखें।'],
  ta: ['படம் இல்லாத பொருட்கள்', 'Inventory → Items இல் பொருளைத் திறந்து படத்தைச் சரிபாருங்கள்.'],
};
const costCopy = {
  hi: ['बिना खरीद लागत वाले उत्पाद', 'Inventory → Items में उत्पाद खोलकर उसकी खरीद लागत देखें।'],
  ta: [
    'கொள்முதல் விலை இல்லாத பொருட்கள்',
    'Inventory → Items இல் பொருளைத் திறந்து கொள்முதல் விலையைச் சரிபாருங்கள்.',
  ],
};
const priceCopy = {
  hi: [
    'बिना बिक्री मूल्य वाले उत्पाद',
    'Inventory → Items में उत्पाद खोलकर उसका बिक्री मूल्य देखें।',
  ],
  ta: [
    'விற்பனை விலை இல்லாத பொருட்கள்',
    'Inventory → Items இல் பொருளைத் திறந்து விற்பனை விலையைச் சரிபாருங்கள்.',
  ],
};
const catalogTerms = new Map([
  [
    'image',
    /^(?:तस्वीरें|तस्वीर|फ़ोटो|फोटो|चित्र|பிக்சர்கள்|படம்|புகைப்படம்|படங்கள்|புகைப்படங்கள்)$/u,
  ],
  [
    'cost',
    /^(?:अधिग्रहण लागत|खरीद लागत|खरीद मूल्य|खरीद की कीमत|பெறப்பட்ட விலை|கொள்முதல் விலை|வாங்கிய விலை)$/u,
  ],
  [
    'price',
    /^(?:बिक्री मूल्य|बिक्री कीमतें|बेचने की कीमत|விற்பனை விலைகள்|விற்பனை விலை|விற்கும் விலை)$/u,
  ],
]);
function localizedGap(text) {
  const field =
    /^क्या आप उन (?:प्रोडक्ट्स|उत्पादों|आइटम्स) को (?:ढूंढ|दिखा) सकते हैं जिनकी (.+?) (?:गायब|नहीं) (?:है|हैं)$/u.exec(
      text
    )?.[1] ||
    /^(?:(?:सिस्टम|कैटलॉग) में )?जिन (?:प्रोडक्ट्स|उत्पादों|आइटम्स|सामान) (?:का|की|के) (.+?) (?:गायब|नहीं|दर्ज नहीं) (?:है|हैं),? (?:उन्हें |उनकी सूची )?(?:बताएं|बताएँ|दिखाएं|दिखाएँ|पहचानें|दिखाओ)$/u.exec(
      text
    )?.[1] ||
    /^(?:(?:சிஸ்டத்தில்|பட்டியலில்) )?(.+?) இல்லாத (?:ப்ராடக்ட்ஸை|பொருட்களை|தயாரிப்புகளை|பொருட்களின் பட்டியலை) (?:கண்டுபிடிக்கவும்|அடையாளம் காணுங்கள்|காட்டுங்கள்|காட்டு|பட்டியலிடுங்கள்)$/u.exec(
      text
    )?.[1];
  if (!field) return;
  for (const [key, pattern] of catalogTerms)
    if (pattern.test(field)) return { fields: [key], match: 'any' };
}

function parseGaps(question) {
  const text = question
    .normalize('NFC')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[?.! ]+$/, '')
    .replace(/^(?:hi|hello|oi|ei+), /u, '');
  const localized = localizedGap(text.replace(/।$/u, ''));
  if (localized) return localized;
  const spoken = text
    .replace(/^(?:hmm|uh|um|hey|okay, so),? /, '')
    .replace(/^(?:can|could|would) you,? /, '')
    .replace(/^i (?:need|want) to /, '')
    .replace(/, (?:uh|um|let me see), /g, ' ')
    .replace(/, (?:right|got it)$/, '')
    .replace(/(?:[.?!],? )?(?:yeah, |yes, )?those ones$/, '')
    .trim();
  if (missingPhoto.some((pattern) => pattern.test(spoken))) return parseFieldList('photo');
  const request =
    /^(?:(?:please|show|me|list|find|locate|which|what|are|there|the|all|any|identify) )*(?:catalog(?:ue)? )?(?:items?|products?|skus?) (?:in the catalog(?:ue)? )?(?:where (.+?) (?:is|are) missing|(?:still )?(?:(?:are |is |with )?missing|without|with no|(?:that )?(?:don['’]t have|do not have|have no|lack|are missing|need)) (.+?))(?: in the (?:system|catalog(?:ue)?))?$/.exec(
      spoken
    );
  if (!request) return;
  return parseFieldList((request[1] || request[2]).replace(/ (?:recorded|set)$/, ''));
}
function parseFieldList(text) {
  const list = text.replace(/, (and|or) /g, ' $1 ');
  const any = /\bor\b/.test(list);
  if (any && /\b(?:and|both)\b/.test(list)) return;
  const fields = list
    .replace(/^(?:both|either) /, '')
    .split(/ *, *| (?:or|and) /)
    .map((part) => {
      const value = part.replace(/^(?:a|an|their|the|no|missing) /, '');
      return Object.keys(gapFields).find((key) => gapFields[key].test(value));
    });
  const gaps = { fields, match: any || !/\band\b/.test(list) ? 'any' : 'all' };
  if (validGaps(gaps)) return gaps;
}

// The saved report supplies criteria only. Never use its rows or permission state.
async function refineGaps(req, question) {
  if (!req.body?.conversation_id || !req.assistAccess.cloud) return;
  const text = question
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[?.!]+$/, '')
    .replace(/ please$/, '');
  const mode =
    /^(?:please )?(?:show (?:me )?)?(?:(?:just|only) )?(?:(?:those|ones|items|products) )?(?:missing )?(both|either|all|any)(?: one| of them| fields)?$/.exec(
      text
    );
  const replace =
    /^(?:only|just|what about|how about|switch to|show only) (?:the )?(?:ones |those )?(?:missing |without )?(.+)$/.exec(
      text
    );
  const append = /^(?:also include|include) (?:missing )?(.+?)(?: too| as well)?$/.exec(text);
  const selection = !mode && (replace || append) && parseFieldList((replace || append)[1]);
  if (!mode && !selection) return;
  const previous = await platform.previousAnswer(req, req.body.conversation_id, {
    requireLastMessage: true,
  });
  if (!previous || previous.catalog_branch !== String(req.tenantContext.branchId)) return;
  const field = reportFields.get(previous.intent);
  const prior = field ? { fields: [field], match: 'any' } : previous.gaps;
  if (!field && previous.intent !== 'incomplete_catalog') return;
  // The full catalog review has no saved field filter. An explicit
  // replacement can start one, while "both" still needs a prior selection.
  if (replace && previous.intent === 'incomplete_catalog' && prior == null) return selection;
  if (!validGaps(prior)) return;
  if (mode) {
    if (['all', 'any'].includes(mode[1]) && !/\b(?:missing|fields)\b/.test(text)) return;
    if (
      prior.fields.length < 2 ||
      (['both', 'either'].includes(mode[1]) && prior.fields.length !== 2)
    )
      return;
    return { fields: prior.fields, match: ['both', 'all'].includes(mode[1]) ? 'all' : 'any' };
  }
  if (replace) return selection;
  return { fields: [...new Set([...prior.fields, ...selection.fields])], match: prior.match };
}

// Read each spoken clause in full. A second clause can only restate the same
// report, never discard a date, a product filter or an instruction to edit.
function catalogQuestion(question) {
  const parts = question
    .normalize('NFC')
    .trim()
    .toLowerCase()
    .replace(/[?.!।]+$/u, '')
    .replace(/\s+/g, ' ')
    .split(/[?.,!] (?:sorry,? )?i mean,? /);
  if (parts.length > 2) return;
  const reports = parts.map((part) => {
    const text = part
      .replace(/^(?:hey|uh|um)[, ]+/, '')
      .replace(/^(?:can|could|would) you(?:, (?:um|uh),)? /, '')
      .replace(/^please /, '')
      .replace(/, you know$/, '');
    const price = text
      .replace(/^check (?:which|what) /, 'which ')
      .replace(/^what (items|products|skus) /, 'which $1 ')
      .replace(/^(?:(which|any) )?(items|products|skus) (?:are we|we are|we['’]re) /, '$1 $2 ')
      .trim()
      .replace(/ offering /, ' selling ')
      .replace(/ (?:right now|currently)$/, '')
      .replace(/ cost prices?$/, ' cost');
    if (
      belowCostInquiry.test(price) ||
      tamilBelowCost.test(text) ||
      /^(?:क्या )?(?:हम )?(?:अभी )?(?:किसी|कौन से|किन) (?:आइटम|उत्पाद|उत्पादों) को (?:उसकी |उनकी )?(?:लागत|खरीद कीमत) से कम (?:पर |में )?(?:दे|बेच) रहे हैं$/u.test(
        text
      ) ||
      /^(?:நாங்கள் )?(?:தற்போது )?(?:அடக்க|கொள்முதல்) விலை(?:க்கும்|க்கு) கீழே (?:வழங்கும்|விற்கும்) பொருட்கள்(?: எவை| என்ன| காட்டுங்கள்)$/u.test(
        text
      )
    )
      return 'below_purchase_cost';
    const fields = text
      .replace(/^(?:locate|find|list|show(?: me)?|identify) (?:any |all )?/, '')
      .replace(/ and (?:note|list|show) (?:the )?missing fields$/, '');
    if (
      /^(?:incomplete (?:(?:item|product) )?(?:listings|items|products)|(?:items|products|listings) with missing fields)$/.test(
        fields
      ) ||
      /^(?:क्या )?(?:आप )?(?:अधूरी|अधूरे) (?:आइटम|उत्पाद|प्रोडक्ट)(?: लिस्टिंग)?(?: और गायब फील्ड्स)? (?:ढूंढ सकते हैं|ढूँढ सकते हैं|दिखाएं|बताएं)$/u.test(
        text
      ) ||
      /^(?:முழுமையற்ற|விவரங்கள் விடுபட்ட) பொருட்களை(?:யும் விடுபட்ட விவரங்களையும்)? (?:காட்டுங்கள்|பட்டியலிடுங்கள்)$/u.test(
        text
      )
    )
      return 'incomplete_catalog';
  });
  if (reports.every((report) => report === reports[0])) return reports[0];
}

// "Below price" has no comparison basis. Incorrect entries are not necessarily
// missing fields. Offer supported checks without reading any product records.
function clarifyCatalog(question, locale) {
  const text = question.normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ');
  const price =
    /^(?:show|list|find|which|what) (?:items|products) (?:are |are we )?(?:priced |selling )?(?:below|under) (?:the )?price[?.!]*$/u.test(
      text
    ) || /(?:^| )விலை(?:க்கும்|க்கு) கீழே (?:வழங்கும்|விற்கும்) பொருட்கள/u.test(text);
  const fields =
    /^(?:show|list|find|check) (?:incorrect|wrong|invalid) (?:item|product) (?:fields|listings|details)[?.!]*$/u.test(
      text
    ) ||
    (/பொருள் பட்டியல/u.test(text) && /தவறான (?:புலங்|விவரங்)/u.test(text));
  if (!price && !fields) return;
  const tamil = locale === 'ta';
  const answer = price
    ? tamil
      ? 'கொள்முதல் விலையை விடக் குறைவாக விற்கும் பொருட்களைக் கேட்கிறீர்களா?'
      : 'Do you mean products selling below their purchase cost?'
    : tamil
      ? 'விடுபட்ட விவரங்களைப் பார்க்க வேண்டுமா அல்லது ஒரே பெயருள்ள பொருட்களைப் பார்க்க வேண்டுமா?'
      : 'Should I check for missing details or duplicate product names?';
  const suggestions = price
    ? [
        tamil
          ? 'கொள்முதல் விலையை விட குறைவாக விற்கும் பொருட்கள் பட்டியல்'
          : 'Show items selling below cost',
      ]
    : tamil
      ? ['விவரங்கள் விடுபட்ட பொருட்களை காட்டுங்கள்', 'ஒரே பெயரில் உள்ள பொருட்கள் எவை?']
      : ['List incomplete products', 'Show duplicate products'];
  return { intent: 'clarification', answer, suggestions };
}

function duplicateInquiry(question) {
  const text = question
    .normalize('NFC')
    .toLowerCase()
    .trim()
    .replace(/[?.!।]+$/u, '')
    .replace(/\s+/g, ' ')
    .replace(/^(?:hey|uh|um)[, ]+/, '')
    .replace(/^please /, '')
    .replace(/^(?:can|could|would) (?:we|you) /, '');
  // Keep the catalogue subject when a dictated question restates it as “in it”.
  const english = text
    .replace(
      /^(?:check for|find|list) duplicates in (?:the |our |my )?catalog(?:ue)?[?.!, ]+(?:sorry[, ]+)?i mean[, ]+/,
      ''
    )
    .replace(
      /^(?:please )?(?:(?:find|identify|list|show(?: me)?|check(?: for)?|merge|combine|consolidate)(?: and merge)?|are there|do (?:we|i) have|what are) /,
      ''
    )
    .replace(/^(?:all|any|the) /, '');
  return (
    /^(?:duplicate (?:items|products|skus)(?: in (?:the |our |my |this )?(?:catalog(?:ue)?|item list|product list|outlet|shop))?|duplicates in (?:the |our |my |this )?(?:catalog(?:ue)?|item list|product list))$/.test(
      english
    ) ||
    (text.includes('i mean') && english === 'duplicate items in it') ||
    /^(?:क्या )?(?:(?:हमारे |मेरे )?(?:कैटालॉग|कैटलॉग|कैटेलॉग|दुकान) में )?(?:डुप्लीकेट|डुप्लिकेट|एक जैसे नाम वाले) (?:आइटम(?:्स)?|उत्पाद|प्रोडक्ट)(?: हैं(?: क्या)?| दिखाएं| दिखाएँ| खोजें| बताओ)?$/u.test(
      text
    ) ||
    /^(?:(?:நமது |எங்கள் )?(?:பட்டியலில்|கடையில்) )?(?:நகல் ?பொருட்கள்|ஒரே பெயரில் உள்ள பொருட்கள்)(?: என்னவென்று| என்ன| எவை| உள்ளதா| உள்ளனவா)?(?: கண்டறிய முடியுமா| காட்டுங்கள்| காட்டவும்)?$/u.test(
      text
    )
  );
}

async function fromChat(req, question, preferences, intent) {
  if (!intent && req.assistAccess.cloud) {
    const merge = await require('./ai-assist-merge').follow(req, question, preferences, readReport);
    if (merge) return merge;
  }
  if (!intent && require('./ai-assist-business-health').composite(question)) return null;
  if (!intent && quantities.unsupported(question))
    return saveReply(req, question, {
      intent: 'clarification',
      answer:
        'I can compare current quantities in the active outlet. Switch outlets to check another branch, or open Inventory Logs for past movements.',
    });
  const quantity =
    !intent || intent === 'stock_quantity'
      ? await quantities.select(req, question, preferences)
      : undefined;
  if (quantity) {
    if (!quantities.valid(quantity))
      return saveReply(req, question, {
        intent: 'clarification',
        answer: 'Enter the smaller stock quantity first, then the larger one.',
      });
    if (!req.assistAccess.cloud)
      return saveReply(req, question, {
        intent: 'help',
        answer:
          'Open Items and check the stock quantity for this outlet.\nLook for quantities ' +
          quantities.describe(quantity).labelText +
          '.',
      });
    intent = 'stock_quantity';
  } else if (intent === 'stock_quantity') return null;
  if (!intent && require('./ai-assist-stock-snapshot').unresolvedCount(question)) {
    const offer =
      req.assistAccess.cloud &&
      preferences.store_conversations !== false &&
      /\b(?:low[ -]stock|running low)\b/i.test(question);
    return saveReply(req, question, {
      intent: 'clarification',
      ...(offer ? { low_stock_offer: String(req.tenantContext.branchId) } : {}),
      answer: offer
        ? 'I couldn’t apply all those filters. Count low-stock products in the current outlet instead?'
        : 'I couldn’t apply all those filters. Choose a current outlet report below.',
      suggestions: ['How many items are running low?', 'How many items are out of stock?'],
    });
  }
  const pricing =
    req.assistAccess.cloud &&
    (intent === margin.intent
      ? { bps: margin.target(question) }
      : !intent && (await margin.select(req, question)));
  if (pricing) {
    if (!pricing.bps)
      return {
        intent: 'clarification',
        answer:
          'I can compare current catalog prices with a gross margin target across this outlet. Choose a percentage from 0.01% to 99.99%.',
        suggestions: ['Suggest prices for a 25% margin'],
      };
    intent = margin.intent;
  }
  // Use the permission-checked catalog path, including when no model is connected.
  if (!intent) {
    const quantity = require('./ai-assist-stock-snapshot').quantityReport(question);
    if (quantity)
      intent = require('./ai-assist-report-capabilities').reportCapabilities[quantity].intent;
  }
  const selection =
    !intent && req.assistAccess.cloud ? await valuation.select(req, question) : null;
  const locale = reportLanguage.language(question, preferences.response_language, req.body?.client);
  const labels = reportLanguage.labels(locale);
  if (selection?.unsupported && labels)
    return { intent: 'clarification', answer: labels.clarify, suggestions: labels.suggestions };
  if (selection?.unsupported)
    return {
      intent: 'clarification',
      answer:
        'I can value the current outlet or a named category at purchase cost or fixed selling prices. Which scope should I use?',
      suggestions: ['Show current stock valuation', 'Show retail value of inventory'],
    };
  if (selection) intent = valuation.intent;
  if (
    !intent &&
    /\b(?:stock|inventory)\b/i.test(question) &&
    /\b(?:valuation|worth|value)\b/i.test(question) &&
    valuation.unsupported(question) &&
    !/\b(?:how to|adjust|change|set|edit|update)\b/i.test(question)
  )
    return {
      intent: 'clarification',
      answer:
        'I can value current stock at this outlet using recorded purchase costs and fixed selling prices. The requested period, filter or valuation method is unavailable.',
      suggestions: ['Show current stock valuation'],
    };
  if (!intent) intent = catalogQuestion(question);
  // Keep the existing single-field reports, permissions and export contracts.
  // Refinements use the combined report so the next turn can reuse the filter.
  const parsed = parseGaps(question);
  const single = parsed?.fields.length === 1 && singleGapReports.get(parsed.fields[0]);
  if (!intent && single) intent = single;
  const gaps = intent ? undefined : parsed || (await refineGaps(req, question));
  if (gaps) intent = 'incomplete_catalog';
  if (
    !intent &&
    /\b(?:items?|products?|skus?|stock|inventory|quantity on hand)\b/i.test(question)
  ) {
    const balance =
      /^(?:(?:do (?:we|i) have|please|show|me|list|find|identify|which|what|are|there|the|all|any|currently)\s+)*(?:(?:items?|products?|skus?)\s+(?:(?:with|are|have|a|whose|stock|is|quantity|on hand|currently)\s+)*)?(negative|below zero|less than zero|zero|exactly zero)(?:\s+(?:stock|inventory|balances?|quantity|units?|on hand|items?|products?|skus?))*(?:\s+(?:today|now|at this outlet))?[?.!]*$/i.exec(
        question.trim()
      );
    if (balance) intent = /^(?:exactly )?zero$/i.test(balance[1]) ? 'zero_stock' : 'negative_stock';
  }
  if (
    !intent &&
    /^(?:(?:do (?:we|i) have|please|show|me|list|find|which|what|are|the|all|any|currently|of (?:our|my))\s+)*(?:(?:out[ -]of[ -]stock|sold[ -]out|zero[ -]stock)(?:\s+(?:products?|items?|skus?))?|(?:items?|products?|skus?)\s+(?:(?:are|with|have|currently)\s+)*(?:out[ -]of[ -]stock|sold[ -]out|no stock|zero stock))(?:\s+(?:now|today|at this outlet))?[?.!]*$/i.test(
      question.trim()
    )
  )
    intent = 'out_of_stock';
  if (!intent && (incompleteInquiry.test(question.trim()) || catalogInquiry.test(question.trim())))
    intent = 'incomplete_catalog';
  if (!intent && duplicateInquiry(question)) intent = 'duplicate_products';
  if (
    !intent &&
    /^(?:(?:please )?(?:find|identify|review|list|show(?: me)?|check) )?(?:(?:incorrect|inconsistent|duplicate|shared)(?: (?:or|and) (?:incorrect|inconsistent|duplicate|shared))? (?:item|product) names|(?:product|item) nam(?:es|ing)(?: inconsistencies| issues)?)[?.!]?$/i.test(
      question.trim()
    )
  )
    intent = 'catalog_name_review';
  if (
    !intent &&
    /^(?:(?:please|can you|could you) )*(?:standardise|standardize|normalise|normalize|clean up|fix (?:the )?spacing (?:of|in)) (?:the |our |my )?(?:item|product) (?:names|naming(?: conventions?)?)[?.!]?$/i.test(
      question.trim()
    )
  )
    intent = 'catalog_name_review';
  const localizedCopy =
    intent === 'missing_product_images'
      ? photoCopy[locale]
      : intent === 'missing_purchase_costs'
        ? costCopy[locale]
        : intent === 'missing_selling_prices'
          ? priceCopy[locale]
          : undefined;
  if (!intent && req.assistAccess.cloud) {
    const clarification = clarifyCatalog(question, locale);
    if (clarification && !catalogRestriction(req, preferences))
      return saveReply(req, question, clarification);
  }
  if (!reportIntents.includes(intent)) return null;
  if (!req.assistAccess.cloud) {
    if (
      locale === 'en' &&
      req.assistAccess.state === 'community' &&
      ['out_of_stock', 'negative_stock', 'zero_stock'].includes(intent)
    ) {
      const level =
        intent === 'negative_stock'
          ? 'below zero'
          : intent === 'zero_stock'
            ? 'exactly zero'
            : 'zero or below';
      return saveReply(req, question, {
        intent: 'help',
        answer:
          'Open Inventory → Items for this branch.\nLook for tracked products with stock levels ' +
          level +
          '.',
      });
    }
    const duplicateList =
      intent === 'duplicate_products' && !/\b(?:merge|combine|consolidate)\b/i.test(question);
    if (
      !reportFields.has(intent) &&
      intent !== 'incomplete_catalog' &&
      intent !== 'below_purchase_cost' &&
      !duplicateList
    )
      return null;
    if (duplicateList && req.assistAccess.state === 'community') {
      const step =
        locale === 'hi'
          ? 'Items में एक जैसे नाम वाले आइटम के SKU मिलाएँ।\nलाइव रिपोर्ट के लिए Posnic Cloud चाहिए।'
          : locale === 'ta'
            ? 'Items பக்கத்தில் ஒரே பெயரில் உள்ள பொருட்களின் SKU குறியீடுகளை ஒப்பிடுங்கள்.\nநேரடி அறிக்கைக்கு Posnic Cloud தேவை.'
            : 'In Inventory → Items, compare SKUs for products with the same name.\nUse Posnic Cloud to run live shop reports in chat.';
      return saveReply(req, question, { intent: 'help', cloud_offer: 'signup', answer: step });
    }
    if (intent === 'below_purchase_cost' && req.assistAccess.state === 'community') {
      const answer =
        locale === 'hi'
          ? 'Items में कर रहित बिक्री मूल्य की तुलना खरीद लागत से करें।\nलाइव रिपोर्ट के लिए Posnic Cloud चाहिए।'
          : locale === 'ta'
            ? 'Items பக்கத்தில் வரி நீக்கிய விற்பனை விலையைக் கொள்முதல் விலையுடன் ஒப்பிடுங்கள்.\nநேரடி அறிக்கைக்கு Posnic Cloud தேவை.'
            : 'In Inventory → Items, compare the selling price before tax with the unit purchase cost.\nUse Posnic Cloud to run live shop reports in chat.';
      return saveReply(req, question, { intent: 'help', cloud_offer: 'signup', answer });
    }
    const { cloudPrompt } = require('./ai-assist-workflows');
    const manualField =
      locale === 'en' && (reportFields.has(intent) || intent === 'incomplete_catalog');
    if (
      (manualField || localizedCopy || intent === 'missing_product_images') &&
      ['community', 'unknown'].includes(req.assistAccess.state)
    ) {
      let [, step] = localizedCopy || photoCopy.en;
      if (manualField && intent !== 'missing_product_images') {
        const labels = {
          name: 'name',
          sku: 'SKU',
          price: 'selling price',
          cost: 'purchase cost',
          image: 'photo',
        };
        const singleField = reportFields.get(intent);
        const keys = singleField ? [singleField] : gaps?.fields || Object.keys(labels);
        const list = new Intl.ListFormat('en').format(keys.map((key) => labels[key]));
        step = 'In Inventory → Items, open a product and check its ' + list + '.';
      }
      if (req.assistAccess.state === 'unknown') {
        const retry = {
          hi: 'Cloud की पुष्टि नहीं हो सकी। कनेक्शन जाँचकर फिर कोशिश करें।',
          ta: 'Cloud அணுகலை உறுதிப்படுத்த முடியவில்லை. இணைப்பைச் சரிபார்த்து மீண்டும் முயலுங்கள்.',
          es: 'No se pudo verificar el acceso a Cloud. Revisa la conexión e inténtalo de nuevo.',
          pt: 'Não foi possível verificar o acesso ao Cloud. Confira a conexão e tente novamente.',
        };
        const notice =
          retry[locale] || cloudPrompt('unknown', 'run live shop reports in chat').answer;
        return saveReply(req, question, { intent: 'help', answer: step + '\n' + notice });
      }
      return saveReply(req, question, {
        intent: 'help',
        cloud_offer: 'signup',
        answer:
          step +
          '\n' +
          (locale === 'en'
            ? 'Use Posnic Cloud to run live shop reports in chat.'
            : require('./ai-assist-inventory-guide').reportLimit(locale)),
      });
    }
    return saveReply(req, question, {
      intent: 'help',
      ...cloudPrompt(req.assistAccess.state, 'run live shop reports in chat'),
    });
  }
  const response = await readReport(
    req,
    preferences,
    intent,
    null,
    selection?.category,
    pricing?.bps,
    selection?.basis ||
      (intent === valuation.intent && valuation.measure(question) === 'retail' ? 'retail' : 'cost'),
    locale,
    gaps,
    quantity
  );
  if (quantity) response.quantity = quantity;
  if (intent === 'incomplete_catalog' && !gaps && (locale === 'hi' || locale === 'ta')) {
    const count = response.presentation.catalogCount;
    const title = locale === 'hi' ? 'अधूरी आइटम जानकारी' : 'விவரங்கள் விடுபட்ட பொருட்கள்';
    response.presentation.title = title;
    response.answer = title + ' · ' + count;
  }
  if (localizedCopy && locale !== 'en') {
    const [title] = localizedCopy;
    response.presentation.title = title;
    response.answer = title + ' · ' + response.presentation.catalogCount;
  }
  if (intent === 'zero_stock')
    require('./ai-assist-inventory-guide').localizeCount(
      response,
      locale,
      'zero',
      response.presentation.stockCount
    );
  response.catalog_branch = String(req.tenantContext.branchId);
  return saveReply(req, question, response);
}

async function saveReply(req, question, response) {
  const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  await platform.saveMessage(req, conversation_id, 'assistant', response);
  return { ...response, conversation_id };
}

async function exportRows(req, res) {
  const { intent, report_branch, after } = req.body || {};
  if (!req.assistAccess.cloud)
    return res.status(403).json({ type: 'error', message: 'Cloud catalog access is required.' });
  if (
    (intent === 'stock_quantity'
      ? !quantities.valid(req.body.quantity)
      : req.body.quantity !== undefined) ||
    (req.body.gaps !== undefined &&
      (intent !== 'incomplete_catalog' || !validGaps(req.body.gaps))) ||
    !reportIntents.includes(intent) ||
    report_branch !== String(req.tenantContext.branchId) ||
    (after != null && (typeof after !== 'string' || !/^[a-f0-9]{24}$/i.test(after)))
  )
    return res
      .status(400)
      .json({ type: 'error', message: 'Run the catalog review in the current outlet again.' });
  const prefs = await platform.getPreferences(req);
  const report = await readReport(
    req,
    prefs,
    intent,
    { after: after ? new ObjectId(after) : null },
    req.body?.category,
    req.body?.bps,
    undefined,
    req.body?.stockLocale,
    req.body.gaps,
    req.body.quantity
  );
  const { rows, columns, itemIds } = report.presentation;
  return res.json({
    type: 'success',
    data: {
      columns,
      ...(intent === valuation.intent ||
      intent === margin.intent ||
      report.pageHash ||
      Object.hasOwn(stockBalances, intent)
        ? { itemIds: itemIds.slice(0, 200) }
        : {}),
      ...(report.pageHash ? { pageHash: report.pageHash } : {}),
      costVisible: dashboard.canSeeFinancials(req.user),
      rows: rows.slice(0, 200),
      after: rows.length > 200 ? itemIds[199] : null,
    },
  });
}

function catalogRestriction(req, preferences) {
  if (
    !allowed(req.user, 'item', 'read') ||
    !platform.capabilityAllowed(preferences, 'insights', req.user)
  )
    return 'items';
  return dashboard.canSeeFinancials(req.user) ? null : 'costs';
}

async function readReport(
  req,
  preferences,
  intent,
  exportPage,
  category,
  bps,
  basis,
  locale,
  gaps,
  quantity
) {
  const combined = intent === 'incomplete_catalog';
  const cost = intent === 'missing_purchase_costs';
  const images = intent === 'missing_product_images';
  const restriction = catalogRestriction(req, preferences);
  if (restriction === 'items')
    throw Object.assign(
      new Error(
        'Item read permission and AI Assist insights are required to review the item catalog.'
      ),
      { statusCode: 403 }
    );

  if (
    (cost ||
      gaps?.fields.includes('cost') ||
      intent === margin.intent ||
      intent === valuation.intent ||
      intent === 'below_purchase_cost') &&
    restriction === 'costs'
  )
    throw Object.assign(new Error('Financial access is required to review purchase costs.'), {
      statusCode: 403,
      code: 'ASSIST_CATALOG_FINANCIALS',
    });

  const model = await dashboard.ensureContext(req);
  const items = await model.getCollection('items');
  const context = model.getContextMatch(activeCatalog());
  if (intent === valuation.intent)
    return valuation.read(req, items, context, exportPage, category, basis, locale);
  // Catalog reports and their downloads follow current assignments. Use
  // the original outlet only for items without an explicit assignment.
  const { branch_id, ...catalog } = context;
  const match = { ...catalog, ...require('../utils/item-barcodes').branchScope(branch_id) };
  if (intent === margin.intent) return margin.read(req, items, match, exportPage, bps);
  if (intent === 'below_purchase_cost') return belowCost(req, items, match, exportPage, locale);
  if (Object.hasOwn(stockBalances, intent) || intent === 'stock_quantity')
    return depletedStock(items, match, exportPage, model, intent, quantity);
  const names = nameReports.includes(intent);
  const canEditNames =
    names &&
    mayEditNames(req, preferences) &&
    (await require('./ai-assist-access').get(req)) !== 'read';
  return names
    ? reviewNames(
        items,
        { ...match, ...(await require('./demo-data').filter(req.tenantContext)) },
        canEditNames,
        exportPage,
        intent === 'duplicate_products',
        canEditNames && mayReviewMerge(req, preferences),
        locale
      )
    : reviewFields(
        items,
        { ...match, ...(await require('./demo-data').filter(req.tenantContext)) },
        intent,
        {
          gaps,
          combined,
          cost,
          images,
          financials: dashboard.canSeeFinancials(req.user),
          locale,
          timeZone: model.timeZone,
        },
        exportPage
      );
}

// Use the checkout tax for one full-price unit. Keep fractional costs exact
// when comparing the net proceeds with the recorded unit cost.
function costComparison(item, currency, table) {
  const { currencyDigits: digits, currencyCode: code, factor } = currency;
  const price = valuation.decimal(item.selling_price, digits);
  const tax = netPrice.basis(item, code, table);
  const rawCost = [item.company_price, item.cost_price, item.purchase_price].find(
    (v) => v != null && !(typeof v === 'string' && !v.trim())
  );
  const cost = valuation.decimal(rawCost, 10);
  if (!price || price.units < 0n || !cost || cost.units < 0n || tax.issue) return;
  const gross = (price.units * BigInt(factor)) / price.divisor;
  const { included } = tax;
  const net = netPrice.net(gross, factor, tax);
  if (net === null) return;
  const scale = Math.max(
    included ? digits : price.divisor.toString().length - 1,
    cost.divisor.toString().length - 1
  );
  const multiplier = 10n ** BigInt(scale);
  const gap = cost.units * (multiplier / cost.divisor) - (net * multiplier) / BigInt(factor);
  if (gap <= 0n) return null;
  return {
    id: String(item._id),
    gap: gap * 10n ** BigInt(10 - scale),
    row: [
      item.name || 'Unnamed product',
      item.itemid || item.sku || '\u2014',
      included ? valuation.format(net, digits) : price.text,
      cost.text,
      valuation.format(gap, scale),
    ],
  };
}

function comparisonSummary(locale, count, skipped) {
  if (locale === 'hi')
    return (
      (count
        ? count + ' आइटम का कर रहित बिक्री मूल्य खरीद लागत से कम है।'
        : 'जाँचे गए आइटम में कोई भी लागत से कम पर नहीं बिक रहा है।') +
      (skipped
        ? '\n' + skipped + ' आइटम की तुलना नहीं हो सकी। कीमत, लागत, मुद्रा और कर जाँचें।'
        : '')
    );
  if (locale === 'ta')
    return (
      (count
        ? count + ' பொருட்களின் வரி நீக்கிய விற்பனை விலை கொள்முதல் விலையை விடக் குறைவு.'
        : 'சரிபார்த்த பொருட்களில் எதுவும் கொள்முதல் விலைக்குக் கீழே இல்லை.') +
      (skipped
        ? '\n' +
          skipped +
          ' பொருட்களை ஒப்பிட முடியவில்லை. விலை, செலவு, நாணயம், வரியைச் சரிபார்க்கவும்.'
        : '')
    );
}

async function belowCost(req, items, match, exportPage, locale) {
  const { branchId, licenseId } = req.tenantContext;
  const outlet = await req.db.collection('branches').findOne({ _id: branchId, license: licenseId });
  if (!outlet) throw Object.assign(new Error('Outlet unavailable.'), { statusCode: 403 });
  const currency = policy(outlet);
  if (!currency.currencyCode)
    throw Object.assign(new Error('Set an outlet currency first.'), { statusCode: 409 });
  const table = await netPrice.taxTable(req.db, req.tenantContext);
  const filter = {
    ...match,
    open_price: { $nin: variablePriceFlags },
    ...(exportPage?.after ? { _id: { $gt: exportPage.after } } : {}),
  };
  const projection = {
    name: 1,
    itemid: 1,
    sku: 1,
    selling_price: 1,
    company_price: 1,
    cost_price: 1,
    purchase_price: 1,
    ...Object.fromEntries(netPrice.fields.map((key) => [key, 1])),
  };
  const preview = [];
  let count = 0,
    skipped = 0;
  const rank = (a, b) =>
    a.gap === b.gap
      ? String(a.row[0]).localeCompare(String(b.row[0])) || a.id.localeCompare(b.id)
      : a.gap > b.gap
        ? -1
        : 1;
  for await (const item of items.find(filter, { projection }).sort({ _id: 1 }).maxTimeMS(15000)) {
    const entry = costComparison(item, currency, table);
    if (entry === undefined) {
      skipped++;
      continue;
    }
    if (!entry) continue;
    count++;
    if (exportPage) {
      preview.push(entry);
      if (preview.length === 201) break;
    } else if (preview.length < 50 || rank(entry, preview[49]) < 0) {
      preview.push(entry);
      preview.sort(rank);
      if (preview.length > 50) preview.pop();
    }
  }
  const caution = skipped
    ? ' Could not compare ' +
      skipped +
      (skipped === 1 ? ' product' : ' products') +
      '. Check prices, costs, currency and tax settings.'
    : '';
  return {
    intent: 'below_purchase_cost',
    source: 'Outlet item catalog',
    link: '#/items',
    answer:
      comparisonSummary(locale, count, skipped) ||
      (count
        ? count +
          (count === 1 ? ' product is' : ' products are') +
          ' priced below cost after removing included tax.'
        : 'No below-cost prices found among the fixed-price products checked.') + caution,
    presentation: {
      version: 1,
      title: 'Products priced below cost',
      columns: ['Product', 'SKU', 'Net price', 'Purchase cost', 'Gap per unit'],
      itemIds: preview.map((item) => item.id),
      rows: preview.map((item) => item.row),
      note:
        (count > 50 ? 'Showing the first 50 products. ' : '') +
        currency.currencyCode +
        ' per unit before discounts. Net price excludes sales tax. Purchase cost uses the recorded unit cost.',
    },
  };
}

async function reviewFields(
  items,
  match,
  intent,
  { gaps, combined, cost, images, financials, timeZone, locale },
  exportPage
) {
  const blank = (field) => ({ $or: [{ [field]: null }, { [field]: /^\s*$/ }] });
  const empty = (value) => value == null || (typeof value === 'string' && value.trim() === '');
  const checks = [];
  const selected = (key) => !gaps || gaps.fields.includes(key);
  function fields(key, label, keys, fixedPrice = false) {
    if (!selected(key)) return;
    const criteria = keys.map(blank);
    if (fixedPrice) criteria.push({ open_price: { $nin: variablePriceFlags } });
    checks.push({
      label,
      match: { $and: criteria },
      missing: (item) =>
        (!fixedPrice || !variablePriceFlags.includes(item.open_price)) &&
        keys.every((key) => empty(item[key])),
    });
  }
  if (combined) {
    fields('name', 'Product name', ['name']);
    fields('sku', 'SKU', ['itemid', 'sku']);
  }
  if (combined || intent === 'missing_selling_prices')
    fields('price', 'Selling price', ['selling_price'], true);
  const checksPurchaseCost = (cost || (combined && financials)) && selected('cost');
  if (checksPurchaseCost)
    fields('cost', 'Purchase cost', ['company_price', 'cost_price', 'purchase_price']);
  if ((images || combined) && selected('image'))
    checks.push({
      label: 'Product image',
      match: {
        $nor: ['image', 'image.name', 'multi_image', 'multi_image.name'].map((field) => ({
          [field]: /\S/,
        })),
      },
      missing: (item) => photoList(item).length === 0,
    });
  const projection = { name: 1, sku: 1, itemid: 1 };
  if (combined)
    Object.assign(projection, { open_price: 1, selling_price: 1, image: 1, multi_image: 1 });
  if (combined && financials)
    Object.assign(projection, { company_price: 1, cost_price: 1, purchase_price: 1 });
  const cursor = items.aggregate(
    [
      { $match: match },
      ...(exportPage?.after ? [{ $match: { _id: { $gt: exportPage.after } } }] : []),
      { $match: { [gaps?.match === 'all' ? '$and' : '$or']: checks.map((check) => check.match) } },
      { $sort: { _id: 1 } },
      ...(exportPage ? [{ $limit: 201 }] : []),
      { $project: projection },
    ],
    { maxTimeMS: 15000, allowDiskUse: true }
  );
  const columns = combined ? ['Product', 'SKU', 'Missing details'] : ['Product', 'SKU'];
  const rowFor = (item) => {
    const sku = [item.itemid, item.sku].find((value) => !empty(value)) || '\u2014';
    const row = [empty(item.name) ? 'Unnamed product' : item.name, sku];
    if (combined)
      row.push(
        checks
          .filter((check) => check.missing(item))
          .map((check) => check.label)
          .join(', ')
      );
    return row;
  };
  const compare = (a, b, nameA, nameB) =>
    Number(nameA != null) - Number(nameB != null) ||
    Buffer.compare(Buffer.from(String(nameA ?? '')), Buffer.from(String(nameB ?? ''))) ||
    a[0].localeCompare(b[0]);
  const { table, count, pageHashes, pageHash } = await catalogPages(
    cursor,
    columns,
    exportPage,
    rowFor,
    compare
  );
  if (exportPage) return { presentation: table, pageHash };
  const label = images ? 'product image' : cost ? 'purchase cost' : 'selling price';
  const answer = gaps
    ? (count === 1 ? '1 product matches' : count + ' products match') +
      ' the selected missing fields at this outlet.'
    : combined
      ? count
        ? count +
          (count === 1 ? ' product has' : ' products have') +
          ' incomplete catalog details at this outlet.'
        : 'All active products have the catalog details checked below.'
      : count
        ? count +
          (count === 1 ? ' active product is' : ' active products are') +
          ' missing a ' +
          label +
          ' at this outlet.'
        : 'Every active ' +
          (cost || images ? 'product' : 'fixed-price product') +
          ' at this outlet has a recorded ' +
          label +
          '.';
  const checkedAt = new Date();
  const localized = !combined && !gaps && (locale === 'hi' || locale === 'ta');
  const checkedDate = checkedAt.toLocaleDateString(localized ? locale : 'en-GB', {
    timeZone: timeZone || 'UTC',
    dateStyle: 'medium',
  });
  const labels = checks.map((check) => check.label);
  const notes = localized
    ? {
        hi: {
          limit: 'पहले 50 उत्पाद दिखाए गए हैं। ',
          image: 'इस शाखा में मुख्य फ़ोटो और गैलरी दोनों जाँची गई हैं।',
          cost: checkedDate + ' को जाँच की गई। शून्य भी दर्ज लागत है।',
          price: 'शून्य भी दर्ज मूल्य है। बिक्री के समय कीमत तय होने वाले उत्पाद शामिल नहीं हैं।',
        },
        ta: {
          limit: 'முதல் 50 பொருட்கள் காட்டப்பட்டுள்ளன. ',
          image: 'இந்தக் கிளையில் முதன்மைப் படமும் படத் தொகுப்பும் சரிபார்க்கப்பட்டன.',
          cost:
            checkedDate +
            ' அன்று சரிபார்க்கப்பட்டது. பூஜ்ஜியம் எனப் பதிவிட்ட கொள்முதல் விலையும் கணக்கில் சேரும்.',
          price:
            'பூஜ்ஜியம் எனப் பதிவிட்ட விலையும் கணக்கில் சேரும். விற்பனையின்போது விலை நிர்ணயிக்கும் பொருட்கள் சேர்க்கப்படவில்லை.',
        },
      }[locale]
    : undefined;
  const limit = notes?.limit || 'Showing the first 50 products. ';
  const note = notes
    ? notes[images ? 'image' : cost ? 'cost' : 'price']
    : gaps
      ? labels.length === 1
        ? 'Missing ' + labels[0].toLowerCase() + '.'
        : 'Missing ' + (gaps.match === 'all' ? 'all of' : 'any of') + ': ' + labels.join(', ') + '.'
      : combined
        ? 'Fields checked: ' + checks.map((check) => check.label).join(', ') + '.'
        : images
          ? 'Checked the cover photo and gallery at this outlet.'
          : cost
            ? 'Item catalog checked on ' + checkedDate + '. Zero is a recorded cost.'
            : 'Zero is a recorded price. Open-price items are excluded.';
  const suggestions =
    gaps && labels.length > 1 && !exportPage
      ? [
          'Show products missing ' +
            labels
              .map((label) => label.toLowerCase())
              .join(gaps.match === 'all' ? ' or ' : ' and '),
        ]
      : undefined;
  // A missing-cost finding is financial data even if no price is displayed.
  // Persist this on the snapshot so later role changes cannot broaden its scope.
  return {
    intent,
    pageHashes,
    ...(combined ? { checks_purchase_cost: checksPurchaseCost } : {}),
    ...(gaps ? { gaps } : {}),
    ...(suggestions ? { suggestions } : {}),
    answer,
    checked_at: checkedAt.toISOString(),
    source: 'Outlet item catalog',
    link: '#/items',
    presentation: {
      version: 1,
      title: combined
        ? 'Incomplete catalog details'
        : images
          ? 'Missing product images'
          : cost
            ? 'Missing purchase costs'
            : 'Missing selling prices',
      ...table,
      catalogCount: count,
      note: (count > 50 ? limit : '') + note,
    },
  };
}

module.exports = {
  catalogRestriction,
  fromChat,
  exportRows,
  reportIntents,
  nameReports,
  savedNameReview,
  mayReviewMerge,
};
