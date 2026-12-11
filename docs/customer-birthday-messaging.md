# Customer details and birthday WhatsApp messages

Sale customer fields are configured under Messaging > Automatic messages. Name stays required. Phone, email, date of birth, category, referral, address, city, country, state, credit and tax fields can be selected for the sale customer form. The compact sale panel uses its supported subset; the full Add Customer form offers the additional fields. Outside a sale, customer editing shows all fields. Hiding a field does not remove stored customer data. Existing shops keep their previous visible fields until explicitly configured.

Date of birth is optional and validated as a date-only calendar value, including future-date rejection. The compact sale panel now carries it through committed sale recovery to the new customer. Selecting an existing customer does not overwrite their birthday from a sale.

Birthday WhatsApp is off until a manager with settings, automation, bulk and WhatsApp sending permissions saves an enabled rule. The branch time zone is required. The API worker processes a bounded batch after the selected local time, while this sending installation is running. It checks current actor permissions, branch access, customer opt-out and the WhatsApp enabled setting. It does not backfill earlier days. February 29 is sent only on February 29. Cloud WhatsApp business-initiated messages require the provider's approved template configuration.

Each customer/day/branch has a deterministic attempt ID in the existing campaign_sends journal. The journal is claimed before dispatch, so restarts/concurrent workers do not blindly resend an uncertain result. Accepted/queued is not proof of recipient delivery. Failed, pending and needs-review attempts require review; automatic retries are deliberately avoided. Recent birthday attempts appear below the birthday settings, with normal provider events in Message history.

## Data and synchronization

- customers.date_of_birth uses the existing branch-scoped customer lane.
- branches.sale_customer_fields uses the existing global branches lane and updated_date; customer form choices are shared business configuration.
- sales.customer_date_of_birth is a recovery snapshot for newly created customers, covered by the existing branch-scoped sales lane. Existing customer details are not overwritten on recovery.
- messaging_settings birthday rule, actor and progress remain owned by the sending API, alongside that API's provider configuration. campaign_sends remains a non-replicated execution journal. Never clone executable rules to other tills. The UI explicitly asks for one sending installation per branch.
- POS api/src/sync/collections.json, Gateway apps/sync-gateway/src/collections.js and agent apps/sync-agent/sync-config.json were inspected: customers and sales are branch scoped, branches is global. No new collection or transport lane is added. No private agent files are embedded in POS.

Live cloud/till round-trip and paired-phone delivery have not been verified for this change. Do not announce it as released or customer-verified based on unit tests. This branch also contains the preceding local enable/save-on-connect and default country-prefix changes.

## Verification

Local regression coverage: 40 frontend/search/classification checks and 11 worker/unit checks passed. Eight isolated MongoDB integration tests passed and verify committed-sale birthday recovery, date rejection, branch/opt-out filtering and concurrent-run deduplication with an injected sender (no real WhatsApp delivery). Cross-database fixture copying is not a live Gateway/agent round-trip test. Installed EXE and paired-device acceptance remain pending.

Test environment: default MongoDB test journals exhausted free space on E:. Smaller test-only journal/cache settings allowed the isolated suite to run on C:. Temporary failed-test directories under E:/Posnic-birthday-test-temp remain because automatic approval review blocked cleanup. They contain synthetic test databases only.
