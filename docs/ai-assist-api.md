# Using AI Assist from a POS client

Fetch [the OpenAPI reference](./openapi.json) from the same POS installation to discover its version's route inventory. Use the shop's HTTPS origin plus `/api` as the Cloud API root. A desktop integration should use its running installation's API address. The OpenAPI file's sample localhost address is installation-specific. Some operations list only a method and path. Use a documented request contract or open the POS form when inputs are unknown.

## Connect as the operator

Send the current operator's POS JWT in the HTTP Authorization header using the Bearer scheme. Keep it in the calling application. The credential for the shop's AI provider is used separately by the POS server. The model receives the relevant prompt and retrieved content. It does not need the POS JWT or provider credential in its prompt.

1. Call `GET /ask-posnic/access` relative to the API root. Read the edition, Cloud entitlement, access mode, and visible model choices from `data`.
2. For a shop-connected model, use the exact `id` from `data.models.shop`. Staff-assigned models appear in `data.models.assigned`. Send the selected ID as `assist_model`. Use `standard` for the included model.
3. Send a JSON question to `POST /ask-posnic/ask`. The question is limited to 1,000 characters. Carry the returned `data.conversation_id` into the next question when present.

```json
{"question":"How do I import items from a CSV?","assist_model":"standard"}
```

AI Assist retrieves published Posnic guidance and approved shop knowledge within the operator's scope. Exact guide matches can be answered directly. When it generates a grounded answer, it supplies relevant passages to the selected provider. Selecting a shop model preserves the same knowledge access and action permissions. The public reference contains product contracts. Customer records, private staff documents and conversations stay behind their existing access controls.

For document-assisted drafts, send the same selection as `assist_model` to `POST /ask-posnic/actions/format-document-text` along with `type` (`sale_draft` or `purchase_order`) and up to 6,000 characters of locally extracted item text. Review the proposed lines before recording the transaction.

## Review a retail cash sale

1. With Cloud action access and sale write permission, call `POST /ask-posnic/cash-sales/preview` with JSON such as `{"lines_text":"1 x DEMO-COKE-300"}`, using an actual sellable SKU for this outlet.
2. Present the returned `data.receipt_summary` and ask whether the operator received the cash. Retain `data.cash_review` and `data.revision`. A refusal or cancellation ends the operation before payment.
3. On confirmation, call `POST /ask-posnic/cash-sales/{cash_review}/confirm` with the returned revision in the JSON body. Use the server's saved receipt details for subsequent viewing or printing. An expired or stale review requires a fresh preview.

Restaurant orders use the restaurant ticket preview and confirmation operations, then the outlet's payment workflow. Community users can ask how to perform these tasks. Cloud actions require the applicable POS permission, feature, outlet and approval mode. Stop on a permission denial. Use the supported POS operations for writes and the local print interface for device actions.

External AI clients need an authenticated POS integration capable of calling these endpoints. Reading this guide does not connect a personal ChatGPT, Claude or Gemini account to a shop.
