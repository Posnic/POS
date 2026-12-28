# Captain simultaneous orders: synthetic reproduction

## Status

Investigation in progress. No customer installation or order was changed. The
latest customer error, installed versions and LAN/cloud route remain unconfirmed.
Do not treat this evidence as attribution of the customer incident or completed
native-device verification. Deployed web and actual Windows source Electron
checks passed on the revisions recorded below; authenticated Android testing
remains pending.

## Reproduced write failure

Baseline POS: `6ef6bb2298b6c761a98e5b48af2bbcfeee26353e`.
Reservation fix already proposed in #2103: `4662920a82eea943045a8c6f1953fd76d9536c6a`.

`api/tests/captain-concurrency.integration.cjs` starts the real Express app and
an isolated MongoDB, pairs five different synthetic staff/device sessions through
the real HTTP pairing routes, then submits simultaneous orders to different
tables with unique idempotency keys. It does not mock reads or writes.

In the baseline matrix, only one first submission succeeded in each batch of
2, 3 and 5; other submissions returned HTTP 404 with the underlying reservation
error `Table changed. Refresh and try again.` Replaying once recovered 2, 2
and 2 sales respectively. The internal reservation miss is 409; the existing
order controller maps this repository failure to HTTP 404.

With the existing #2103 patch, all 2, 3 and 5 first submissions and replays
succeeded. Stored counts remained 2, 3 and 5, with one kitchen round line per
sale and total 100 each. Same-table contention retained exactly one successful
order. The branch-wide revision couples otherwise independent table claims;
the patch revalidates definite unsaved reservation misses without retrying sale
inserts or removing same-table checks. This investigation reuses that patch.

## Reproduced read failure

Actual Captain screens were served from stable `v1.3.77`
(`b0dfcaa1f585b523afd4f2a8409f562b9cd7c48c`) and pilot `8959c27`.
Five isolated headless Chrome contexts used real paired grants, eleven stored
running orders and the same loopback API. Only the four source files changed
between stable and the pilot were overlaid from their exact Git objects;
all HTTP API traffic was real. This represents clients sharing a source IP,
such as cloud traffic behind NAT. It is not a physical LAN or native Android test.

On the reservation-fixed API with its original shared availability budget,
stable screens initially loaded successfully. After 100 seconds of normal
floor polling, multiple endpoints returned 429 and opening an order failed.
The actual visible screen reported `Tables may be out of date. Reconnecting…`
and `Failed to load orders. Please try again.` The run recorded 199 429
responses across floor/bill/order/ready endpoints and one ancillary wording
endpoint. No requests were injected to trigger this; the app polled normally.

The pilot passed the same 100-second workflow, reducing recorded API traffic
substantially (including order-list reads from 327 successes plus 32 throttles
to 5 successful reads). This short pass does not establish that five phones
can share one 1000-request / 15-minute budget indefinitely.

## Additional availability change under test

The six named automatic Captain floor GET routes and the read-only legacy
POST `/sales/getTablesWithActiveOrders` receive a read allowance
scoped to a server-signed user and handset identity. This covers QR pairing and
password sign-in, which does not carry a pairing session or necessarily a chosen
branch. They retain the existing 1000 requests / 15-minute limit and shop/IP
scope. Token renewal and reapproval of the same phone retain its allowance.
Unsigned, expired, altered or foreign credentials,
password login, pairing, other reads and writes retain the existing key.
The route still checks authentication, revocation, device and branch access;
this preliminary budget identity does not authorize anything.

This prevents one phone's polling from consuming its peers' allowances or the
till's write allowance. It complements the pilot's lower request volume.
Do not change credential limiters or trust a submitted device header.

## Verified additional-budget results

With the read-budget change, stable Captain passed the same 100-second busy
floor workflow in all five contexts. All 1450 recorded floor API responses were 200. Ten ancillary wording responses were 403 and are recorded separately;
this fixture does not grant those permissions.

A controlled limit test then sent 1001 additional reads from one paired phone.
It reached its own allowance (687 accepted, 314 throttled after earlier polls).
All four peer phones still read successfully, and the throttled phone could
still submit a new order successfully. The limit was retained, not removed.
The final 222 focused reservation, order and budget unit/database checks passed.

Password-authenticated real HTTP sessions also passed concurrent submissions,
existing-order additions and the controlled read-budget isolation test.

The isolated Local QA preview completed login, 2/3/5 distinct staff/device
submissions, same-sale-ID replays, bill reads, logout and process shutdown.
An actual Windows Electron source application exercised the same API workflow
in an isolated synthetic shop. Its Table orders screen displayed ten orders,
opened the selected order and total, and signed out successfully. This is source
Electron execution, not installer/package acceptance. Initial test harness
failures (new-shop setup dialog and a closed profile menu) were corrected and
retained in private evidence. The 1200-pixel desktop view also exposes an
existing narrow product-name column; this change does not modify that layout.

## Evidence and remaining verification

Private local JSON, logs and screenshots are retained in the task evidence
directory, separate from source. These contain synthetic records only. No
tokens or pairing grants are written to evidence. Optional browser inputs are
`CAPTAIN_WEB_ROOT`, `CAPTAIN_WEB_SHA`, `CAPTAIN_BUSY_MS` (maximum 120000), and
`CAPTAIN_BUDGET_CHECK=1`. Set `CONCURRENCY_EVIDENCE` to a private JSON output
path and run `node --test --test-force-exit api/tests/captain-concurrency.integration.cjs`.

Earlier runtime revision `94aeaabd57cb7d28b5db1e900745503c0e62836d`
also passed on the actual isolated Windows source Electron app through the
computer's private IPv4 interface. Ten orders were submitted in 2/3/5-session
batches, replays kept the same sale IDs, and each bill contained one item and
total 100. The selected order was verified on screen and the test signed out.
This exercised the till's handset-facing server path, but used one host interface,
not five physical phones or a carrier/Wi-Fi network switch.

Twenty additional simultaneous five-staff batches on the develop candidate
accepted all 100 first submissions. Exact replays created no extra sales or KOT
rounds; every batch retained five sales, one round line each and total 100.
Run this bounded check with `CAPTAIN_STRESS_ROUNDS=20`.

The old/new API and stable/pilot browser comparisons independently reproduced
the old API's write failure with both Captain versions. The corrected API
passed with both. The pilot also passed busy-floor testing with password grants.
An APK-only rollout therefore cannot fix the reservation defect.

## Deployed and Windows verification, 27 December 2026

POS #2172 merged into develop as `c0faa73e5f81ba5f6ac14526c02a5707fe35b483`.
The reviewed candidate `400ed6b40abc437d184f582584dbabf45c154950` has the
same tree as that merge. Required CI passed, including 15,220 API unit tests
and the real HTTP concurrency harness. The automatic develop deployment
succeeded. No main merge or production release was performed.

Develop advanced to `6a8e1e296160e5219055fd4e402145275b31057c` before the
final cloud run. Its successful deployment and `v=6a8e1e29` asset marker
identify the actual served revision; the earlier test's requested-SHA label
alone does not. This revision contains #2172 with no subsequent change to the
availability middleware or reservation service. In an isolated synthetic
branch, five distinct staff/device grants passed the 2/3/5 concurrent order
batches, replayed the same sale IDs, and read the resulting bills. Four reads
from handset indices 0, 0, 1, 0 returned independent remaining allowances
999, 998, 999, 997. The web screen displayed the saved FX20 order with one
item, one KOT round and total USD 100. Sign-out succeeded.

The actual Windows application ran the reviewed `400ed6b4` source with
Electron 43.7.8 and its own synthetic database and user profile. The same
API batches passed through the computer's private IPv4 interface. The
Table orders screen displayed ten saved orders, opened DX20 with one item,
one KOT round and total 100, and signed out. The owned app then closed.
This is source application execution, not packaged-installer acceptance.

Earlier UI fixture failures are retained in private evidence. Closing the
first-run setup saves settings and asynchronously routes to New sale; the
fixture initially navigated to Table orders before that transition finished.
Waiting for setup completion and then opening the saved order passed. The
startup harness also preserves a healthy owned process when an initial
screenshot observation times out, allowing inspection of that same process.
No application layout or workflow was changed to make these checks pass.

Authenticated BrowserStack Android verification is still required. The
existing pilot `captain-1.3.78-test.1` is built from Captain `8959c27` and has
APK SHA256 `a4b393394147c4cf3ecc51c3d010b6e0948bea3196ce6d2a6adb0d4e8929d503`.
No duplicate APK build is needed. Native sign-in/ordering has not been
verified. On 28 December the owner instructed BrowserStack verification and
main integration after the synthetic-pairing requirement was explained. Only
short-lived synthetic staff codes and grants are authorized for the test; shared
QA passwords and customer data remain excluded. Native verification is pending
a free App Live slot. No other test session may be interrupted. Five physical phones and
Wi-Fi/carrier switching have not been tested.

The earlier private-host preview was blocked by disk capacity and later SSH
timeout. After the host upgrade, exact main candidate `70e2a379e` passed an
isolated Server preview on 27 December: sign-in, five distinct staff/device
sessions, 2/3/5 concurrent batches, exact sale-ID replays, bills, independent
999/998/999/997 read counters, visible SC20 order and total, sign-out and
shutdown (`started=true`, `stopped=true`, `rc=0`). QA1 was released. This
success supersedes the earlier capacity blocker, without a threshold bypass
or shared-cache deletion. A separate sample-data setup warning is retained
in the evidence. These results do not substitute for native-device execution.

## Synchronization and rollout

The new budget key persists no business fields and introduces no sync lane.
Reservations remain authoritative on the installation accepting the order;
execution claims must not be replicated as commands. Existing sale and KOT
data paths remain unchanged. A phone connected to a local till needs the
corrected till API; a cloud-connected phone needs the corrected cloud API.
An APK alone cannot correct the branch-wide reservation race. No production
rollout, main integration or client announcement is authorized by this handoff.


## Native protocol correction

The pilot at `8959c27` calls `/sales/getTablesWithActiveOrders` with POST
(`assets/kot/script.js`, around line532). GET-only allowance coverage missed
this real polling path. The correction includes only that read-only POST;
POST table creation, submissions, pairing and other write routes keep the
shared write key. GET and POST floor reads share the same handset allowance,
so alternating methods does not reset it.

`CAPTAIN_POST_POLL_CHECK=1` exercises220 real floor POST reads from each of
five authenticated handsets (1,100 total), then an actual order submission.
`CAPTAIN_BUDGET_CHECK=1` mixes GET and the legacy POST for1,001 reads from one
phone, then checks both methods from four peers and a new order write.
Browser evidence now records the actual request method. These checks must
pass before main integration; earlier GET-only runs do not prove this case.


The GET-only candidate `a95c50a63` reproduced the missed POST failure with the
real API/database: of1,100 floor POSTs, handset accepted counts were
192,192,192,191,191; all remaining requests were429 and the following order
submission also returned429. After the correction all five handsets accepted
all220 POST reads and the order submission returned200. A subsequent1,001
mixed-method reads from one phone accepted768 and throttled233; both GET and
POST remained200 for all four peers and a later order write returned200.
The21 related middleware tests passed. These are synthetic local tests, not
attribution of the customer's exact latest incident.
