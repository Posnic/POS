# Customer details and birthday WhatsApp messages

Configure customer fields in the existing branch checkout settings. Use Add customer during a sale to enter the birthday. The full form respects hidden, optional and required fields. Dates of birth stay on customer records. Editing or selecting a customer does not enroll them in a campaign.

Configure greetings under Messaging > Automatic messages. Keep the rule disabled until you have consent and a single designated sending installation per branch.

Each customer/day/branch has a deterministic attempt ID in the existing campaign_sends journal. The journal is claimed before dispatch, so restarts/concurrent workers do not blindly resend an uncertain result. Accepted/queued is not proof of recipient delivery. Failed, pending and needs-review attempts require review; automatic retries are deliberately avoided. Recent birthday attempts appear below the birthday settings, with normal provider events in Message history.

## Data and synchronization

Customers use the existing branch-scoped customer lane. The sending API owns the birthday rule, actor and progress in messaging_settings. The campaign_sends journal stays local. Do not copy active rules to other tills. The worker checks the sender permissions, branch time zone and customer opt-outs. A leap-day birthday only matches February 29.

## Verification

Run the customer-birthday worker suite and sale-customer.integration.cjs with an isolated database and injected sender. Live device delivery and cross-device synchronization require separate acceptance.
