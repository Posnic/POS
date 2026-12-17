# AI Assist capability discovery

Call `GET /api/ask-posnic/capabilities` with the signed-in operator's existing bearer token and selected `X-Branch-Id`. The result is private to that operator and outlet. Refresh after a session, outlet, role, plan, feature or approval-mode change. Never cache across sessions.

The success envelope contains `type: success` and a `data` object.

| Field | Meaning |
| --- | --- |
| version | Contract version, 1 by default or 2 with report schemas |
| mode | Effective approval mode for this session, one of read, ask or auto |
| reports | Planner report names, descriptions and corresponding POS intents |
| actions | Planner action names, JSON Schema parameters, risk, outlet scope, review and approval guidance |

Read-only sessions have an empty action array. Community sessions have no Cloud planner entries. Local product guidance can still be available. The directory describes the planner's vocabulary. It does not enumerate every POS route or guarantee that a particular invoice, period or product is eligible.

## Report parameters

Use GET /api/ask-posnic/capabilities?version=2 for a JSON Schema in each report's parameters field.
Version 1 keeps its original response. Both versions use the same session and permission checks.

For example, the employee report requires the report identifier and employeeName.
Copy the full username, including punctuation and domain when supplied. The customer
statement, history, recommendations, wallet and individual sales reports require customerName.
Omit optional fields when the operator gives no value. Only offer dates in the returned period
list. Rolling trend counts stay in the original question. Do not send planner objects as
commands. Submit the operator's question to the existing ask endpoint. The server validates
names, dates, permissions and the report's business rules again.

## Safe client flow

1. Retrieve the directory. Show only tasks returned for this session. Handle empty lists and deny access on authentication or scope errors.
2. Send the operator's text as `question` to `POST /api/ask-posnic/ask`. Preserve `conversation_id` for follow-ups within that session. Model output must never supply an arbitrary endpoint or credentials.
3. Show the returned report, clarification or review. Use the existing POS confirmation flow. Recheck authorization at execution. A successful preview is not evidence of a completed payment or sale.
4. If a payment outcome is uncertain, check the original request in POS. Do not create a second request to resolve a timeout.

## Future connector

An MCP adapter can use this catalog for discovery after delegated authorization is implemented. The parameters describe planner input, not a generic execution API. The adapter must keep credentials outside prompts, validate inputs on the server, respect signed reviews, and independently verify mutations. External MCP and OAuth access are not enabled by this endpoint.
