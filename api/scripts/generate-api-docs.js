'use strict';
/*
 * Build the REST reference from the routes themselves.
 *
 * There are around 480 endpoints. Hand-written documentation for that many
 * would be wrong within a month and nobody would notice, so the reference is
 * generated and regenerating it is part of the release checklist.
 *
 *   npm run docs:api
 *
 * What this reads is the route table, not the implementation: paths, methods,
 * the middleware each endpoint is wrapped in and the controller it lands on.
 * Request and response bodies are not inferred, because guessing at them would
 * produce documentation that looks authoritative and is not.
 */
const fs = require('fs');
const path = require('path');
const { loadAll } = require('./lib/parse-validation');

const ROUTES_DIR = path.join(__dirname, '..', 'src', 'routes');
const MIDDLEWARE_DIR = path.join(__dirname, '..', 'src', 'middleware');
const DOCS_DIR = path.join(__dirname, '..', '..', 'docs');
const OUT = path.join(DOCS_DIR, 'API.md');
const OUT_SPEC = path.join(DOCS_DIR, 'openapi.json');

const pkg = require(path.join(__dirname, '..', '..', 'package.json'));

// Mount points come from routes/index.js, so an alias added there shows up here
// without anyone remembering to update a list.
function readMounts() {
  const file = path.join(ROUTES_DIR, 'index.js');
  const text = fs.readFileSync(file, 'utf8');
  const mounts = new Map(); // routeFile -> [mountPath, ...]
  const varToFile = new Map();

  for (const m of text.matchAll(/(\w+)\s*=\s*require\(["']\.\/([\w.-]+)["']\)/g)) {
    varToFile.set(m[1], m[2].replace(/\.js$/, '') + '.js');
  }
  for (const m of text.matchAll(/router\.use\(\s*["']([^"']+)["']\s*,\s*(\w+)\s*\)(.*)/g)) {
    const [, mountPath, varName, trailing] = m;
    const file = varToFile.get(varName);
    if (!file) continue;
    const note = (trailing.match(/\/\/\s*(.+)$/) || [])[1] || null;
    if (!mounts.has(file)) mounts.set(file, []);
    mounts.get(file).push({ path: mountPath, note });
  }
  // Infrastructure routers are mounted directly by app.js. Their filename is
  // not their public path (Business is /business/v1, not /business-access).
  const app = fs.readFileSync(path.join(ROUTES_DIR, '..', '..', 'app.js'), 'utf8');
  for (const match of app.matchAll(
    /app\.use\(\s*(\[[^\]]+\]|["'][^"']+["'])\s*,\s*require\(['"]\.\/src\/routes\/([\w.-]+)['"]\)\s*\)/g
  )) {
    const file = match[2].replace(/\.js$/, '') + '.js';
    const paths = [...match[1].matchAll(/['"]([^'"]+)['"]/g)].map((m) =>
      m[1].replace(/^\/api(?=\/)/, '')
    );
    mounts.set(
      file,
      [...new Set(paths)].map((p) => ({ path: p, note: null }))
    );
  }
  return mounts;
}

// Middleware names between the path and the handler tell a reader whether an
// endpoint needs a token and what it validates, which is the question people
// actually have when they open an API reference.
function parseRoutes(file, text = fs.readFileSync(path.join(ROUTES_DIR, file), 'utf8')) {
  const out = [];

  // Matched against the whole file rather than line by line: roughly a fifth of
  // the routes put the path on the line after router.get(, and a line-based
  // parser silently drops every one of them.
  // For a pair of Express paths, publish the first and preserve the second
  // as the compatibility path. Do not include line-commented examples.
  const re = /^\s*router\.(get|post|put|patch|delete)\(\s*(?:["']([^"']*)["']|\[\s*["']([^"']+)["']\s*,\s*["']([^"']+)["']\s*,?\s*\])/gm;

  for (const m of text.matchAll(re)) {
    const [, method, single, canonical, legacy] = m;
    const routePath = single ?? canonical;
    if (method === 'get' && file === 'sales.routes.js' && routePath === '/cancel/:id') {
      // Old tills send a gated GET for cancellation. Never advertise a write as a read.
      continue;
    }

    // Walk forward from the path to the closing paren of this call, tracking
    // depth so a nested call in an inline handler does not end it early.
    let i = m.index + m[0].length;
    let depth = 1;
    while (i < text.length && depth > 0) {
      const c = text[i];
      if (c === '(') depth++;
      else if (c === ')') depth--;
      i++;
    }
    const rest = text.slice(m.index + m[0].length, i - 1);

    // Only bare identifiers and dotted references count as middleware or a
    // handler; an inline arrow function has no name worth printing.
    const names = (rest.match(/(?<![\w$.])[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*/g) || []).filter(
      (n) =>
        !/^(req|res|next|async|await|function|return|const|let|var|new|typeof|null|true|false)$/.test(
          n
        )
    );
    const handler = names.length ? names[names.length - 1] : null;
    const middleware = names.slice(0, -1);

    out.push({ method: method.toUpperCase(), path: routePath, legacy, middleware, handler });
  }
  return out;
}

/*
 * Turn the route table plus recovered validation into an OpenAPI document.
 *
 * Endpoints without validation middleware get their path, method, auth and
 * handler but no request schema, and say so. An endpoint that showed an empty
 * body would imply none is needed, which sends people down the wrong path more
 * effectively than admitting the gap.
 */
function scheduleOperation(method,route) {
  if(method==='POST' && route==='/ask-posnic/schedules')return 'save';
  return method==='POST' && /^\/ask-posnic\/schedules\/:id\/(pause|resume|run)$/.exec(route)?.[1];
}

function reviewedSetting(route) {
  const descriptor = {
    'response-language': ['Change the account response language', 'language',
      {type:'string', enum:Object.keys(require('../src/services/ai-assist-languages').names)}],
    'receipt-footer': ['Change the outlet receipt footer', 'footer',
      {type:'string', minLength:1, maxLength:120, pattern:'^(?!\\s*$)[^<>&\\x00-\\x1f]+$'}],
    'receipt-auto-print': ['Change automatic receipt printing for this outlet', 'enabled', {type:'boolean'}],
  }[route];
  if (!descriptor) return null;
  const [summary, field, value] = descriptor;
  const outlet = {type:'string',pattern:'^[a-f0-9]{24}$'};
  const record = properties => ({type:'object', required:Object.keys(properties), properties});
  const content = schema => ({'application/json':{schema}});
  const proof = {
    review_token:{type:'string',pattern:'^[a-f0-9]{64}$',writeOnly:true},
    review_outlet:outlet,
    conversation_id:{type:'string',pattern:'^([a-f0-9]{24})?$'},
  };
  return {
    summary,
    description:'Only after human approval, combine the exact setting_review payload and setting_approval from POST /ask-posnic/ask. Use the original login and outlet within five minutes. Keep the token out of model context and logs. Check the current setting after an uncertain response. Never retry automatically.',
    requestBody:{required:true, content:content({...record({...proof,[field]:value}),additionalProperties:false})},
    responses:{
      200:{description:'Verified setting. Match the outlet, route and value before reporting success.',
        content:content(record({type:{type:'string',enum:['success']}, data:record({
          confirmation:record({schema:{type:'integer',enum:[1]},route:{type:'string',enum:[route]},outlet,value}),
        })}))},
      403:{description:'Operator, mode or outlet disallows this change'},
      409:{description:'Review unavailable or save unconfirmed. Check the effective setting.'},
    },
  };
}

function buildSpec(groups, validators) {
  const paths = {};
  let documented = 0;
  let undocumented = 0;

  for (const g of groups) {
    for (const r of g.routes) {
      // Express :id becomes OpenAPI {id}.
      const full = ((g.primary + r.path).replace(/\/+$/, '') || '/').replace(/:(\w+)/g, '{$1}');
      const fields = r.middleware.flatMap((m) => validators[m.split('.').pop()] || []);
      const scheduleAction=scheduleOperation(r.method,g.primary+r.path);
      const calculateCart = r.method === 'POST' && g.primary+r.path === '/ask-posnic/cash-sales/calculate';
      const customerExport = r.method === 'POST' && g.primary+r.path === '/ask-posnic/reports/customer-profile';
      const reviewAction = r.method === 'POST' && full === '/ask-posnic/actions/{id}/resume';
      const actionHistory = r.method === 'GET' && full === '/ask-posnic/actions';
      const salesExport = r.method === 'POST' && g.primary+r.path === '/ask-posnic/reports/sales';
      const purchaseExport = r.method === 'POST' && g.primary+r.path === '/ask-posnic/reports/purchase-review';
      const setting = r.method === 'PATCH' && /^\/ask-posnic\/(receipt-footer|response-language|receipt-auto-print)$/.test(full)
        ? reviewedSetting(full.split('/').pop()) : null;

      const inPath = [...full.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);

      const parameters = fields
        .filter((f) => f.in !== 'body')
        // A validator occasionally declares a path parameter the route does not
        // actually have — /variants/getVariantDetails validates param('id') on a
        // path with no :id. Publishing it would describe a parameter nobody can
        // supply, so it is dropped here and left as a source bug to fix.
        .filter((f) => f.in !== 'path' || inPath.includes(f.name))
        .map((f) => ({
          name: f.name,
          in: f.in,
          required: !!f.required,
          schema: f.schema,
          description: f.description,
        }));

      // Path parameters are part of the URL whether or not anyone validated
      // them, so they are added from the path itself when validation missed them.
      for (const name of inPath) {
        if (!parameters.some((p) => p.name === name && p.in === 'path')) {
          parameters.push({ name, in: 'path', required: true, schema: { type: 'string' } });
        }
      }

      const bodyFields = fields.filter((f) => f.in === 'body');

      // operationId has to be unique across the whole document, and the same
      // handler is mounted at several paths often enough that naming it after
      // the handler alone collides. Method plus path is unique by construction.
      // Keep operation IDs stable for existing clients and the Assist directory.
      const identity = r.legacy ? g.primary + r.legacy : full;
      const opId = (
        r.method.toLowerCase() + identity.replace(/[:{}]/g, '').replace(/[^\w]+/g, '_')
      ).replace(/_+$/, '');

      const op = {
        summary: r.handler ? r.handler.split('.').pop() : undefined,
        operationId: opId,
        tags: [g.tag],
        parameters: parameters.length ? parameters : undefined,
        responses: {
          200: { description: 'Success' },
          400: { description: 'Validation failed' },
          401: { description: 'Authentication required' },
          500: { description: 'Server error' },
        },
      };

      const pickerRoutes = [
        '/ask-posnic/reports/item-options', '/ask-posnic/purchases/search',
        '/ask-posnic/cash-sales/search', '/ask-posnic/physical-stock/search',
      ];
      if (pickerRoutes.includes(full) && r.method === 'POST') {
        const id={type:'string',pattern:'^[a-fA-F0-9]{24}$'};
        const properties={query:{type:'string',minLength:1,maxLength:200},report_branch:id,after:id};
        if (full === '/ask-posnic/purchases/search') {
          properties.purchase_supplier={type:'object',required:['id','name'],properties:{
            id:{type:'string',pattern:'^[a-f0-9]{24}$'},name:{type:'string',minLength:1,maxLength:160}
          }};
        }
        op.description='Send the original outlet ID as report_branch on every page. Repeat the same query with next_after as after to load another page.';
        op.requestBody={required:true,content:{'application/json':{schema:{type:'object',required:['query'],properties}}}};
        op.responses[403]={description:'Outlet changed or required permissions unavailable'};
        op.responses[409]={description:'The previous selection changed. Restart the search.'};
      }
      if (full === '/ask-posnic/reports/item-options' && r.method === 'POST') {
        const id={type:'string',pattern:'^[a-fA-F0-9]{24}$'};
        const choice={type:'object',additionalProperties:false,required:['id','name','code'],
          properties:{id,name:{type:'string'},code:{type:'string'},unit:{type:'string'}}};
        op.summary='Find sellable items for a stock or price enquiry';
        op.description='Read-only. Requires Cloud, item read permission and AI Assist insights. '+op.description;
        op.responses[200]={description:'Current outlet product identities',content:{'application/json':{schema:{
          type:'object',required:['type','data'],properties:{type:{type:'string',enum:['success']},
            data:{type:'object',required:['choices'],properties:{choices:{type:'array',maxItems:8,items:choice},next_after:id}}},
        }}}};
        op.responses[400]={description:'Invalid page position'};
        op.responses[403]={description:'Outlet changed or item access or AI Assist insights unavailable'};
      }
      if (full === '/ask-posnic/capabilities' && r.method === 'GET') {
        op.summary = 'Discover AI Assist reports and actions for the current operator';
        op.description = 'Use the signed-in JWT and selected outlet. Refresh after changes to role, outlet or approval mode. These schemas describe planner arguments only. Submit natural language to POST /ask-posnic/ask. All execution and confirmation checks remain server-side.';
        op.parameters=[{in:'query',name:'version',required:false,schema:{type:'integer',enum:[1,2,3],default:1},
          description:'Version 2 adds report schemas. Version 3 adds scoped operating contracts. Omit optional fields when unspecified.'},
          {in:'query',name:'ids',required:false,style:'form',explode:false,
            schema:{type:'array',minItems:1,maxItems:12,uniqueItems:true,
              items:{type:'string',pattern:'^(report|action|basket)\\.[A-Za-z][A-Za-z0-9_]{0,63}$'}},
            description:'Version 3 only. Request specific contracts by ID, separated by commas. Unknown or unavailable IDs are omitted.'}];
        const text = { type: 'string' };
        const record = properties => ({type:'object',additionalProperties:false,required:Object.keys(properties),properties});
        const list = properties => ({type:'array',items:record(properties)});
        const strings = {type:'array',items:text};
        const contract = {
          id:text,category:text,outputSchema:{type:'object',additionalProperties:true},operations:strings,
          permissions:strings,subscription:text,tenantScope:text,outletScope:text,risk:text,access:text,
          approval:text,validation:strings,executionHandler:text,verificationHandler:text,idempotency:text,
          reversal:text,dependencies:strings,components:strings,userActions:strings,errors:strings,
          testReferences:strings,status:text,
        };
        op.responses[200] = {description:'Current operator capabilities. Read-only mode returns no actions.',
          content:{'application/json':{schema:record({
            type:{type:'string',enum:['success']},
            data:{oneOf:[1,2,3].map(version=>record({
              version:{type:'integer',enum:[version]},mode:{type:'string',enum:['read','ask','auto']},
              reports:list({name:text,intent:text,description:text,...(version===3?contract:{}),...(version>=2?{parameters:{type:'object',additionalProperties:true}}:{})}),
              ...(version===3?{enquiries:list({id:text,name:text,category:text,description:text,access:{type:'string',enum:['read']},
                outletScope:{type:'string',enum:['current']},permissions:strings,parameters:{type:'object',additionalProperties:true}})}:{}),
              actions:list({name:text,category:text,description:text,parameters:{type:'object',additionalProperties:true},
                risk:text,approval:text,outletScope:text,review:text,...(version===3?contract:{})}),
            }))},
          })}}};
        op.responses[403] = {description:'Outlet or AI Assist access denied'};
        op.responses[429] = {description:'Request limit reached'};
      }
      if (bodyFields.length) {
        const properties = {};
        const required = [];
        for (const f of bodyFields) {
          properties[f.name] = f.description
            ? { ...f.schema, description: f.description }
            : f.schema;
          if (f.required) required.push(f.name);
        }
        op.requestBody = {
          required: required.length > 0,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties,
                required: required.length ? required : undefined,
              },
            },
          },
        };
      } else if (!op.requestBody && ['POST', 'PUT', 'PATCH'].includes(r.method)) {
        op.description =
          'Request body is not yet documented. This endpoint has no validation ' +
          'middleware, so its shape cannot be derived from the source. ' +
          'Adding validation improves both runtime safety and this document.';
      }


      if (r.legacy) op['x-legacy-path'] = (g.primary + r.legacy).replace(/:(\w+)/g, '{$1}');
      if (setting) {
        op.summary = setting.summary;
        op.description = setting.description;
        op.requestBody = setting.requestBody;
        Object.assign(op.responses, setting.responses);
      }

      if (r.method === 'POST' && full === '/ask-posnic/actions/{id}/cancel') {
        op.summary='Cancel a pending quotation or purchase order review';
        op.description='Send the current signed review token for this action using the same operator and outlet. Cancellation invalidates approval and removes the review from unfinished actions. It never reverses a saved record. Repeating a successful cancellation with the same unexpired token returns the same status. If the response is lost, check GET /ask-posnic/actions/{id} before proceeding.';
        op.requestBody={required:true,content:{'application/json':{schema:{type:'object',required:['token'],
          properties:{token:{type:'string',writeOnly:true}}}}}};
        op.responses['200']={description:'The response data contains id, type and status cancelled.'};
        op.responses['403']={description:'AI Assist actions are disabled for this role.'};
        op.responses['409']={description:'The review cannot be cancelled. Check its status.'};
      }
      if (reviewAction) {
        op.summary='Review a pending or interrupted action';
        op.description='Read the action status first. When reopenable is true, send reopen=true to replace a pending approval for a quotation, stock count or purchase order. This invalidates the previous review and keeps its expiry. When resumable is true, omit reopen to review remaining steps after interruption. Show the returned payload and request separate approval before confirming. Never store the returned token in history.';
        op.requestBody={content:{'application/json':{schema:{type:'object',properties:{
          reopen:{type:'boolean',default:false}
        }}}}};
        op.responses['201']={description:'New review with token, expiry, type, action ID, payload and remaining step count.'};
      }
      if (actionHistory) {
        op.summary='List recent AI Assist actions for this operator and outlet';
        op.description='Returns workflow_history.entries with id, type, created_at and status. Cancelled reviews appear only when unfinished is omitted or false (0). Send next as before for the next five entries. Check GET /ask-posnic/actions/{id} for verified business records before attempting recovery.';
        op.parameters=[
          {in:'query',name:'before',schema:{type:'string',pattern:'^[a-f0-9]{24}$'}},
          {in:'query',name:'unfinished',schema:{type:'string',enum:['0','1'],default:'0'}},
          {in:'query',name:'type',schema:{type:'string',enum:['purchase_order','purchase_return','stock_count','sale_draft']}}
        ];
      }
      if (r.method === 'POST' && full === '/users/offline-branch-request') {
        op.summary='Request offline access to another branch from a managed till';
        op.description='Queue a branch name for the owner to review. The request leaves current access unchanged. A successful response does not confirm that a branch exists or grant access.';
        op.requestBody={required:true,content:{'application/json':{schema:{
          type:'object',required:['label'],properties:{label:{type:'string',minLength:1,maxLength:80}}
        }}}};
        op.responses[403]={description:'Offline requests unavailable on this till or invalid JSON input'};
        op.responses[409]={description:'Check the branch name, till readiness and outstanding requests'};
      }
      if (salesExport) {
        op.summary='Read sales for export or recheck the latest receipts';
        op.description='Use the original report scope. For recent sales send recent_sales.latest to get scope and rows ordered by date and receipt ID descending. Check the outlet, dates, timezone, tender and every row against the displayed report before saving. Omit latest for a paginated export.';
        op.requestBody={required:true,content:{'application/json':{schema:{
          type:'object',required:['report_branch','from','to'],properties:{
            report_branch:{type:'string'},from:{type:'string',format:'date-time',nullable:true},
            to:{type:'string',format:'date-time'},tender:{type:'string',enum:['cash','card','credit card','debit card','upi']},
            latest:{type:'integer',minimum:1,maximum:100},after:{type:'string',pattern:'^[a-fA-F0-9]{24}$'}
          },not:{type:'object',properties:{latest:{},after:{}},required:['latest','after']}
        }}}};
      }

      if (purchaseExport) {
        op.summary='Verify purchase order and supplier delivery reports before CSV export';
        op.description='Use the original operator session and outlet. Supply scope.branch_id as report_branch, the original intent, and window, repeat and check from purchase_export. The API rechecks access and recomputes all rows. Apply local filters only after successful verification.';
        op.requestBody={required:true,content:{'application/json':{schema:{
          type:'object',required:['report_branch','intent','window','repeat','check'],
          properties:{
            report_branch:{type:'string',description:'Original outlet ID'},
            intent:{type:'string',enum:['order_match','order_exceptions','supplier_performance','late_suppliers']},
            window:{type:'string',description:'Original relative period or an empty string for the default window'},
            repeat:{type:'boolean',description:'Original repeated late deliveries filter'},
            check:{type:'string',pattern:'^[a-f0-9]{64}$'}
          }
        }}}};
        op.responses[200]={description:'Verified data.views, data.check and period when applicable.'};
        op.responses[403]={description:'Access denied or outlet changed.'};
        op.responses[409]={description:'Report changed or unavailable. Run the report again.'};
      }

      if (customerExport) {
        op.summary='Verify customer report rows before CSV export';
        op.description='Use the current staff session and original outlet. Copy the customer ID, profile mode, period, scope dates and profile_check from the AI Assist report. The server checks permissions and recomputes the report. The fingerprint detects changes and grants no access.';
        op.requestBody={required:true,content:{'application/json':{schema:{
          type:'object',required:['report_branch','customer_id','mode','period','from','to','check'],
          properties:{
            report_branch:{type:'string',description:'Original scope.branch_id'},
            customer_id:{type:'string',pattern:'^[a-f0-9]{24}$'},
            mode:{type:'string',enum:['history','recommend','statement']},
            period:{type:'string',pattern:'^[a-z_]{1,40}$'},
            from:{type:'string',format:'date-time',nullable:true,description:'Exact scope.from, including milliseconds, or null for all time'},
            to:{type:'string',format:'date-time',description:'Exact scope.to in UTC with milliseconds'},
            check:{type:'string',pattern:'^[a-f0-9]{64}$',description:'Original profile_check'}
          }
        }}}};
        op.responses[200]={description:'Verified columns, rows, customer name and period in data.'};
        op.responses[403]={description:'Access denied or outlet changed.'};
        op.responses[409]={description:'Report changed or unavailable. Request a new report before export.'};
      }

      if (calculateCart) {
        op.summary = 'Recalculate an AI Assist draft sale';
        op.description = 'Requires sale draft access and a current receipt in the same session and outlet. Returns total, tax, currency, currencyDigits and revision without saving the changes or taking payment. Use the preview operation to review changes before confirmation.';
        op.requestBody = {required:true,content:{'application/json':{schema:{
          type:'object',required:['review_id','revision','lines_text'],
          properties:{
            review_id:{type:'string',pattern:'^[a-fA-F0-9]{24}$'},
            revision:{type:'integer',minimum:0},
            lines_text:{type:'string',description:'One quantity x product ID per line.'},
            discount_percent:{type:'number',minimum:0,maximum:100,multipleOf:0.01,description:'Bill discount after product discounts. Subject to checkout approval rules.'},
            line_pricing_version:{type:'integer',enum:[1],description:'Request item amounts and the bill discount and rounding breakdown.'},
            line_discounts:{type:'array',items:{type:'object',required:['item_id','percent'],properties:{
              item_id:{type:'string'},percent:{type:'number',minimum:0,maximum:100}
            }}}
          }
        }}}};
        const amount={type:'number'};
        op.responses['200']={description:'Current draft quote. No sale or payment is created.',content:{'application/json':{schema:{
          type:'object',required:['type','data'],properties:{
            type:{type:'string',enum:['success']},
            data:{type:'object',required:['revision','currency','currencyDigits','total','tax'],properties:{
              revision:{type:'integer'},currency:{type:'string'},currencyDigits:{type:'integer'},total:amount,tax:amount,
              line_pricing:{type:'object',required:['version','subtotal','discount','rounding','lines'],properties:{
                version:{type:'integer',enum:[1]},subtotal:amount,discount:amount,rounding:amount,
                lines:{type:'array',items:{type:'object',required:['item_id','qty','unit_price','line_total','line_tax'],properties:{
                  item_id:{type:'string'},item_name:{type:'string'},qty:{type:'number'},unit_price:amount,
                  line_total:{type:'number',description:'After product discounts and tax, before bill discount.'},line_tax:amount
                }}}
              }}
            }}
          }
        }}}};
        op.responses['403']={description:'Draft access denied or manager approval required.'};
        op.responses['409'] = {description:'Review changed, expired or already submitted.'};
      }
      if (scheduleAction==='save') {
        op.summary='Create or edit an AI Assist report schedule';
        op.description='Owner access required. Send the full schedule for edits. Keep enabled false when editing a paused schedule and use the resume endpoint to restart. Private reviews use the owner account email. Check the schedule history after a failure before retrying.';
        op.requestBody={required:true,content:{'application/json':{schema:{
          type:'object',required:['report','frequency'],
          properties:{
            id:{type:'string',description:'Existing schedule ID for edits only'},
            revision:{type:'string',format:'date-time',description:'Use updated_at from the latest schedule to reject stale edits.'},
            request_id:{type:'string',pattern:'^[a-zA-Z0-9_-]{16,100}$',description:'Reuse the same ID when retrying an unchanged creation request.'},
            report:{type:'string',description:'Report identifier, for example sales, profit, stock_expiry or sales_drop.'},
            frequency:{type:'string',enum:['daily','weekly','monthly','watch'],description:'Only stockout_alert supports watch.'},
            weekday:{type:'integer',minimum:0,maximum:6,description:'Weekly schedules use 0 for Sunday.'},
            hour:{type:'integer',minimum:0,maximum:23},minute:{type:'integer',minimum:0,maximum:59},
            timezone:{type:'string',example:'Asia/Kolkata'},
            channel:{type:'string',enum:['email','whatsapp','sms']},
            destination:{type:'string',maxLength:254,description:'Email address or international phone number. Required unless the account email is used automatically.'},
            enabled:{type:'boolean',default:true},
            expiry_days:{type:'integer',minimum:0,maximum:365,description:'Required for stock_expiry.'},
            decline_percent:{type:'integer',minimum:1,maximum:100,description:'Required for sales_drop.'},
            proposal_limit:{type:'string',description:'Optional replenishment budget for each review.'},
            retry_limit:{type:'integer',minimum:0,maximum:3,default:2,description:'Retries after preparation failure, spaced 15 minutes apart. Exhaustion pauses checks. An uncertain delivery always requires review.'},
          }
        }}}};
        delete op.responses[200];
        op.responses[201]={description:'Schedule saved or existing request recovered.'};
        op.responses[403]={description:'Schedule owner or report access required.'};
        op.responses[409]={description:'Conflicting or cancelled creation request.'};
      } else if (scheduleAction) {
        op.summary = {
          pause: 'Pause future report deliveries',
          resume: 'Resume a paused or reviewed schedule',
          run: 'Request one immediate report check',
        }[scheduleAction];
        op.description = 'Use the current schedule owner’s session and outlet. Read updated_at from GET /ask-posnic/schedules before changing the schedule.';
        op.requestBody = {
          required: scheduleAction !== 'resume',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                ...(scheduleAction !== 'resume' ? { required: ['revision'] } : {}),
                properties: { revision: { type: 'string', format: 'date-time', description: 'Exact updated_at value from the schedule.' } },
              },
            },
          },
        };
        op.responses[403] = { description: 'Owner or report permission required' };
        if (scheduleAction !== 'resume') op.responses[409] = { description: 'Refresh the schedule before retrying. It changed or is busy.' };
        if (scheduleAction === 'run') {
          delete op.responses[200];
          op.responses[202] = { description: 'Check requested. The worker verifies access and records the delivery outcome separately.' };
          op.responses[404] = { description: 'Schedule unavailable for this owner and outlet' };
        }
      }

      if (full === '/ask-posnic/documents' && r.method === 'GET') {
        op.summary = 'Browse shop or imported knowledge sources';
        op.description = 'Choose a library for pages of eight sources, newest IDs first. Keep each library and title search paired with its own cursor. Without parameters the legacy list returns up to 200 recent sources.';
        op.parameters = [
          { name: 'library', in: 'query', schema: { type: 'string', enum: ['shop', 'shared'] } },
          { name: 'search', in: 'query', description: 'Literal title text. Requires library.', schema: { type: 'string', maxLength: 120 } },
          { name: 'before', in: 'query', description: 'Use next from the previous page. Requires library.', schema: { type: 'string', pattern: '^[a-fA-F0-9]{24}$' } },
        ];
        op.responses[200] = { description: 'Source summaries. A null next value marks the last page.',
          content: { 'application/json': { schema: { type: 'object', required: ['data'], properties: {
            data: { type: 'array', items: { type: 'object', properties: {
              _id: { type: 'string' }, title: { type: 'string' }, status: { type: 'string' }, revision: { type: 'string' },
            } } }, next: { type: 'string', nullable: true },
          } } } } };
        op.responses[403] = { description: 'Help access required for staff' };
      }
      if (full === '/ask-posnic/documents/{id}' && r.method === 'GET') {
        op.summary = 'Read a published source or review it as an administrator';
        op.parameters.push(
          { name: 'review', in: 'query', description: 'Use 1 for administrator review.', schema: { type: 'string', enum: ['1'] } },
          { name: 'revision', in: 'query', schema: { type: 'string' } },
          { name: 'source_version', in: 'query', description: 'Match a published citation or return 404 if its content changed.',
            schema: { type: 'string', pattern: '^[a-f0-9]{64}$' } },
          { name: 'chunk', in: 'query', schema: { type: 'integer', minimum: 0 } }
        );
        op.responses[200] = { description: 'Only administrator reviews include review_version.',
          content: { 'application/json': { schema: { type: 'object', required: ['data'], properties: {
            data: { type: 'object', properties: { _id: { type: 'string' }, title: { type: 'string' },
              status: { type: 'string' }, content: { type: 'string' }, revision: { type: 'string' },
              source_version: { type: 'string', pattern: '^[a-f0-9]{64}$' },
              review_version: { type: 'string', pattern: '^[a-f0-9]{64}$' },
            } },
          } } } } };
        op.responses[403] = { description: 'Access denied' };
        op.responses[404] = { description: 'Source or revision unavailable' };
      }
      if (full === '/ask-posnic/documents/{id}/status' && r.method === 'PATCH') {
        op.summary = 'Change the publication status of a reviewed source';
        op.description = 'Administrator only. Show the source from GET /ask-posnic/documents/{id}?review=1 and obtain an explicit decision. Send the unchanged review_version. Never retry a conflict with a new version automatically.';
        op.requestBody = { required: true, content: { 'application/json': { schema: {
          type: 'object', required: ['status', 'review_version'], properties: {
            status: { type: 'string', enum: ['draft', 'published', 'retired'] },
            review_version: { type: 'string', pattern: '^[a-f0-9]{64}$' },
          },
        } } } };
        op.responses[403] = { description: 'Administrator and write mode required' };
        op.responses[409] = { description: 'Review changed or already used. Reopen the guide for a new decision.' };
        op.responses[428] = { description: 'A review version is required.' };
      }

      if (g.file === 'business-access.routes.js') {
        op.security = /^\/(context|sessions?|session\/rotate)/.test(r.path)
          ? [{ bearerAuth: [] }]
          : [];
        if (r.path === '/owner/v1/recovery/compare') {
          op.security = [{ businessOwner: [] }];
          op.description =
            'Read-only comparison of a recovered cash-sale-v1 receipt. Requires an enabled managed owner session. ' +
            'See BUSINESS_AUTHORIZATION.md for the exact JSON fields and per-record results.';
          op.responses[403] = { description: 'Feature disabled or owner scope denied' };
          op.responses[422] = { description: 'Unsupported receipt comparison' };
        } else {
          op.description =
            (op.description || '') +
            ' Uses the separate Business authorization protocol; see BUSINESS_AUTHORIZATION.md for browser consent, PKCE and session requirements.';
        }
      }
      if (op.requestBody) documented++;
      else undocumented++;
      paths[full] = paths[full] || {};
      paths[full][r.method.toLowerCase()] = op;
    }
  }

  return {
    spec: {
      openapi: '3.0.3',
      info: {
        title: 'Posnic API',
        version: pkg.version || '0.0.0',
        description:
          'REST API for the Posnic point of sale.\n\n' +
          'Generated from the route table and express-validator chains by ' +
          '`npm run docs:api`. Do not edit by hand.\n\n' +
          'Request schemas are present for endpoints that carry validation ' +
          'middleware. The rest are listed with their path, method and handler ' +
          'but no body schema, because inventing one would be worse than the gap.',
        license: { name: 'AGPL-3.0-only', url: 'https://www.gnu.org/licenses/agpl-3.0.html' },
        contact: { name: 'Posnic', url: 'https://www.posnic.com', email: 'info@posnic.com' },
      },
      servers: [
        { url: 'http://127.0.0.1:42590', description: 'Local desktop install (stock Posnic)' },
      ],
      tags: groups.map((g) => ({ name: g.tag, description: `Mounted at ${g.primary}` })),
      components: {
        securitySchemes: {
          bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
          businessOwner: {
            type: 'http',
            scheme: 'bearer',
            description: 'Managed read-only Posnic Business owner session',
          },
        },
      },
      security: [{ bearerAuth: [] }],
      paths,
    },
    documented,
    undocumented,
  };
}

function main() {
  const mounts = readMounts();
  const files = fs
    .readdirSync(ROUTES_DIR)
    .filter((f) => f.endsWith('.js') && f !== 'index.js')
    .sort();

  const validators = loadAll(MIDDLEWARE_DIR);

  let total = 0;
  const sections = [];
  const groups = [];

  for (const file of files) {
    const routes = parseRoutes(file);
    if (!routes.length) continue;
    total += routes.length;

    const mountList = mounts.get(file) || [];
    const primary = mountList[0] ? mountList[0].path : '/' + file.replace(/\.routes\.js$/, '');
    const aliases = mountList.slice(1);

    const title = file.replace(/\.routes\.js$/, '').replace(/-/g, ' ');
    const tag = file === 'ask-posnic.routes.js' ? 'AI Assist' : title.charAt(0).toUpperCase() + title.slice(1);
    groups.push({ tag, primary, routes, file, aliases });
  }

  const { spec, documented, undocumented } = buildSpec(groups, validators);
  for (const {tag, primary, routes, file, aliases} of groups) {

    let s = `\n### ${tag}\n\n`;
    s += `Mounted at \`${primary}\`. Source: \`api/src/routes/${file}\`.\n\n`;
    if (aliases.length) {
      s +=
        'Also reachable at ' +
        aliases
          .map((a) => `\`${a.path}\`${a.note ? ` (${a.note.toLowerCase()})` : ''}`)
          .join(', ') +
        '.\n\n';
    }
    s += '| Method | Path | Body documented | Handler |\n|---|---|---|---|\n';
    for (const r of routes) {
      const full = (primary + r.path).replace(/\/+$/, '') || '/';
      const has = spec.paths[full.replace(/:(\w+)/g, '{$1}')][r.method.toLowerCase()].requestBody;
      s += `| ${r.method} | \`${full}\` | ${has ? 'yes' : '—'} | ${r.handler ? `\`${r.handler}\`` : '—'} |\n`;
    }
    sections.push(s);
  }


  const header = `# REST API reference

Generated from \`api/src/routes/\` by \`npm run docs:api\`. Do not edit this file
by hand; edit the routes and regenerate.

**${total} endpoints across ${sections.length} route groups.**

All paths below are relative to the API root. On a desktop install the API runs
on a port derived per installation (see \`local-ports.js\`); in the cloud it sits
behind the tenant hostname.

## Machine-readable spec

[\`openapi.json\`](openapi.json) is generated alongside this file. Import it into
Postman, Insomnia or Bruno, point Swagger UI or Redoc at it, or generate a
client from it. It is OpenAPI 3.0.3.

**${documented} of ${total} endpoints carry a request body schema** (${Math.round((documented / total) * 100)}%), recovered from
their \`express-validator\` middleware. The remaining ${undocumented} are listed with
path, method and handler but no body, because inventing a schema is worse than
admitting the gap.

Adding validation to an endpoint improves runtime safety *and* this document in
the same commit, which makes it one of the more useful contributions available.

## Conventions

- Authentication is a bearer token unless an endpoint's middleware says otherwise.
- Several groups carry a second mount path kept for compatibility with the older
  PHP application. New work should use the primary path.
- Response schemas are available for selected operations in OpenAPI.

## Endpoints
`;

  fs.mkdirSync(DOCS_DIR, { recursive: true });
  fs.writeFileSync(OUT, header + sections.join('') + '\n');
  fs.writeFileSync(OUT_SPEC, JSON.stringify(spec, null, 2) + '\n');
  console.log(
    `  wrote ${path.relative(process.cwd(), OUT)}: ${total} endpoints, ${sections.length} groups`
  );
  console.log(
    `  wrote ${path.relative(process.cwd(), OUT_SPEC)}: ${Object.keys(spec.paths).length} paths, ` +
      `${documented} with a request schema, ${undocumented} without`
  );
}

if (require.main === module) main();
module.exports = { parseRoutes };
