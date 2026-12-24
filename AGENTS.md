# Agent rules

## Release completeness is mandatory

For every release, use [Desktop release acceptance](docs/DESKTOP_RELEASE_QA.md)
and keep a completed record with the private release evidence. Report any
untested steps before recommending publication.

Before any build or publication, read `.github/workflows/release.yml`, the
APT/Snap/site publication workflows, `package.json` build targets, and the
signing, handoff and release verification scripts. Follow the existing release
pipeline; never replace it with a manual upload of whichever EXE is available.

- A normal release includes the signed Windows installer **and standalone
  portable EXE**, macOS x64 and arm64 DMG and ZIP builds, and Linux AppImage,
  Debian and Snap packages. Verify current configured targets, update manifests,
  blockmaps, checksums, SBOMs and required provenance/signatures as well.
- Match every artifact to the approved source commit and version. Inspect actual
  packaged contents under the distribution rules below. Verify Windows signatures
  and timestamps, macOS signing/notarization, and updater hashes after signing.
- Keep a new release in draft until the complete asset matrix and required checks
  pass. Do not publish a partial stable release, mark it latest, announce completion,
  or bypass a release gate merely because one platform passed. A missing package
  or signing agreement is a blocker; report it and obtain explicit authorization
  for a partial release if the user wants that exception.
- Verify the public download assets and downstream APT, Snap Store and website
  publication separately. A successful upload or workflow dispatch is not evidence
  of successful publication. Preserve existing signed assets when repairing a
  release; never move its tag or overwrite validated binaries silently.
- Report a per-platform result with evidence: built, signed, tested, published,
  or blocked. Distinguish package inspection from execution on the target OS and
  printer submission from confirmed physical output. Never claim unrun tests passed.
- Before giving another machine a signing command, verify that the command builds
  and includes BOTH Windows targets in its handoff. An installer is not the
  standalone copy. Do not relabel an installer as portable or distribute an
  unsigned replacement as a signed stable build.

Posnic credits people, not software tools.

- Do not add an AI assistant, agent, model, bot, automation, coding tool, or
  generated-by footer as an author, contributor, co-author, reviewer,
  maintainer, credit, DCO sign-off, changelog credit, release-note credit,
  README credit, package metadata identity, issue attribution, or pull-request
  attribution.
- Commit trailers and project metadata must identify the human contributor
  only.
- Remove assistant signature footers before committing.
- If a maintainer asks for provenance, describe tool use in the pull-request
  body as implementation context, not contributor attribution.
- Run `npm run check:attribution` before opening a pull request.

## International product and customer isolation

Posnic is international software. Apply these rules to every feature, fix and review across web, desktop, mobile, APIs, reports, exports, print and sample data.

- Resolve country, tax profile, payment methods, currency, time zone and date/number formats from the relevant branch or document. Editing a different branch uses its own country. Never infer jurisdiction from UI language, operator location or currency alone.
- Show regional controls only where applicable. Keep a usable neutral fallback while settings load, when offline and for unknown countries. UPI and Indian GSTIN rules must not be global defaults. Other countries can use GST, VAT or other registration identifiers. Preserve saved values, historical payments, tax snapshots and sync behavior.
- Keep client names, brands, addresses, contacts and custom workflows out of shared defaults, examples and translations. Use shop settings, opt-in features or scoped extensions. Never include real customer data in tests.
- Use the shared translation system for every visible string, including validation, empty states, tooltips, accessibility labels and dynamic content. Check all supported language catalogues, punctuation, placeholders, pluralization, long text, RTL and Unicode. Use locale-aware display and stable internal values.
- Test India, a non-Indian GST country, a VAT country and an unknown country, including branch switches, saved data and offline behavior. Check both a non-English locale and RTL. Verify affected flows online and on the actual desktop before declaring completion. Record any blocked coverage.

## Keep universal search in sync with the POS

Every change that adds, renames or removes a user-facing route, feature, report, setting or extension must update universal search in the same change. Register every navigable destination in **All**, including list, detail and create flows. Use the menu's translated label, common operator terms, stable route or record resolver, module filter and the destination's own permissions and feature gates. For each setting, update its owning settings page and register a link to the exact section or control. For each installed extension, register its eligible pages, actions and record providers and remove them on disable or uninstall. Parameterized record routes must resolve authorized records in the current shop and branch. Internal API endpoints are outside the navigation catalog. Create actions such as Add Customer, New Sale and New Purchase must open the existing entry form with its write permission. Selecting the action must never submit it. Verify coverage against the router, settings pages and extension declarations, including renamed or removed links, and test discovery from All with an authorized and a restricted user. See [Universal search](docs/UNIVERSAL_SEARCH.md) for route, wording and extension examples.

Use the common action phrase index in `command-palette.js` for operator wording. Register each primary list under its entity name, and each add action under its create destination. Attach alternate wording to the specific route link or settings control using pipe-separated `data-search-aliases`. Installed extension pages declare their label, action and keyword phrases in their manifest search contribution. Test both View and Add through the header, including the destination Enter opens.

## Table search and filters

When adding a record list, report or installed extension table, declare the row type, searchable identifiers, primary party or item filter, business date and supported sorts. Use the shared list toolbar or the report's existing query adapter. A changed selection must feed the authorized local database query, count, totals and export before pagination. Show Branch only for multiple accessible outlets. Verify the normal route, a match beyond page one, clearing filters and the narrow layout.

## Where a setting goes

The Features list is a row of switches. A shopkeeper scans it to see what is
on and what is off, and that is the only question it answers.

- **Never put a setting in a Features card.** Not a dropdown, not a text
  field, not a Save button. A card carrying controls is twice the height of
  its neighbours and breaks the grid it lives in, and the person scanning for
  "is Captain on" now has to read past a form to find out.
- **Every setting belongs on its own module's page.** Tax, Marketing,
  Messaging, Kiosk, Captain App and the rest each have one. Add a tab to that
  page rather than a control to the switch.
- **A module with no page yet needs a page, not an exception.** That is a
  larger change than squeezing the control in somewhere, and it is the correct
  one.
- **Do not file a setting by how it is built.** A voice provider is not an
  "integration" because it holds an API key, any more than SMTP is. It is a
  captain app setting, and it goes where somebody would look for it: the page
  of the thing it belongs to.

Integrations is for what genuinely faces outward on its own - API tokens,
webhooks, signed connectors, the shop's own analytics property - not for any
feature that happens to call somebody else's API.

## Local verification and CI costs

GitHub Actions spending is constrained. Prefer local verification.

- Run relevant tests, lint, packaging checks and attribution checks locally
  before pushing. Report the commands, results and anything not verified.
- Do not create GitHub Actions workflows or add CI jobs, matrix entries,
  scheduled runs, runners or broader triggers unless the user explicitly
  requests that CI expansion. A feature or bug-fix request is not authorization.
- Keep regression tests in the repository and run them locally, including
  Windows-specific printer checks on Windows. Removing a workflow does not
  mean removing its tests.
- Batch changes and push after local checks pass. Do not repeatedly push or
  rerun unchanged CI jobs for experimentation; reproduce failures locally.
- Preserve existing required checks and security protections. Do not disable
  them or bypass branch protection without explicit user authorization.

## Optional features

Optional workflows and behaviors must default off and require explicit opt-in in their module's settings. Server capability support alone is not user consent. Preserve explicitly saved settings on upgrades. Do not introduce automatic workflow transitions such as table cleaning. Keep duplicate prevention, durable order recovery, payment integrity, authentication and access checks automatic. Document default changes and test both unset and explicitly enabled settings.

## Sync is part of every data feature

A feature is not complete just because it works in the web app or on one till.
For every new feature, bug fix, collection, persisted field, setting, or change
to a write/delete path, review synchronization before implementation is called
complete. This applies to API routes, helpers, workers and desktop code as well
as models, repositories, services and controllers.

- Identify all data the feature reads and writes, its tenant/branch scope, and
  which installation is authoritative. State what users must see on the web,
  on the originating till and on another authorized till, including offline
  operation and reconnection.
- Configure shared business data end to end in the same delivery: POS
  `api/src/sync/collections.json`, Gateway
  `apps/sync-gateway/src/collections.js`, and the sync agent's
  `apps/sync-agent/sync-config.json`. Check names, scopes, transport behaviour
  and the agent actually bundled or installed on the till. If existing lanes
  already cover a field, verify that explicitly; do not add redundant lanes.
- Verify stable identifiers, tenant/branch access, timestamps/checkpoints,
  conflict handling, deletions/tombstones and referenced files such as images
  and attachments. Updating a collection list alone is not sufficient.
- Never leave newly introduced or changed business data as `undecided` and
  treat the feature as finished. Review existing exclusions when extending a
  feature; an old exclusion is not proof that the current behaviour is right.
- Intentional local-only data needs a concrete reason and a defined user
  experience. Credentials, sessions, execution leases, printer queues and
  payment/stock command journals must not be blindly replicated. When users
  need cross-installation visibility, provide a read-only shared view or an
  authenticated request to the authoritative server. Do not replay schedules,
  payments, stock movements, messages or print jobs on another installation.
- Test the feature's required directions: cloud to till, till to cloud, and
  other authorized tills where applicable. Cover create/update/delete,
  reconnect/retry, duplicates, branch isolation and existing-data migration or
  backfill. Check files separately from their database references. A passing
  classification test or matching manifests does not prove delivery.
- Include the sync decision, related Gateway/agent changes, rollout order and
  test evidence in the PR or handoff. Do not claim the feature is deployed or
  ready for clients until required Gateway/API/agent changes and the intended
  installer are available together. State any unverified live-device behaviour
  or remaining gap explicitly; do not hide it behind passing local tests.

Apply this review using existing local checks and regression tests. This rule
is not permission to add CI jobs, bypass branch protections, or change security
and access controls without the authorization otherwise required above.

## Private components and release distribution

- A request to build, sign, publish, or send a POS installer does not authorize
  copying or distributing private repository contents. Build success, access
  to a private checkout, and a "separately licensed components" notice are not
  redistribution permission.
- Public POS installers and customer support builds must use the documented
  public-build path. Do not copy Gateway/Intranet source, including the private
  sync agent, into POS source, build resources, archives, or release assets.
  Cloud components remain under the separate authenticated, signed delivery
  mechanism managed by the private infrastructure after cloud activation.
- Do not set SYNC_AGENT_DIR to a private checkout or rely on sibling-directory
  auto-discovery for a public/customer build. Check for stale private files in
  builds/sync-agent and output resources before packaging. Never resolve a
  packaging failure by fetching or copying private code into the artifact.
- Any exception requires explicit user authorization naming the component,
  permitted contents, recipients, and distribution channel. Stop and clarify
  if the approved boundary is unclear; do not infer it from packaging support.
- Before uploading, inspect the actual installer/archive contents, including
  unpacked resources and nested archives. Verify the absence of private source,
  credentials, customer data, local logs, and unapproved components. Excluding
  .env alone is not a sensitive-file audit. Record what was inspected.
- Verify repository visibility and download audience before publishing. A
  prerelease on a public repository is public; an unadvertised URL is not an
  access restriction. Sharing with one customer does not authorize public
  distribution of private materials.
- If an unauthorized artifact is discovered, stop further distribution,
  preserve local evidence without republishing sensitive content, and report
  the exact release, contents, and known download count. When removal is
  authorized, withdraw it promptly and verify that its download is unavailable.
  Do not claim that withdrawal retracts downloaded copies or that credentials
  were absent without inspecting the artifact.
- Sync compatibility review does not override these distribution rules. Review
  the separately delivered agent without embedding its private source in POS.
