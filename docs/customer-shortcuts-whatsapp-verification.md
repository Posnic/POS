# Customer entry and WhatsApp QR verification

## Changes

- F3 on a new sale opens the existing customer form. F6 opens the existing item creator with a Back to sale link. Both require sales write access and the destination write permission; neither submits a sale or creates a record automatically. Dialogs, open sidebars, modifiers and held keys suppress these shortcuts.
- Customer date_of_birth is optional YYYY-MM-DD text. Create/update validate real calendar dates and reject dates beyond today in any supported time zone. Omitted updates preserve the value; empty text clears it. No backfill is performed.
- WhatsApp no longer overrides the browser device label. A fresh live connection reproduced a null browser-info module during that optional override. Attachment now waits for WAWebSocketModel.Socket because another fresh session exposed a null Socket before WhatsApp finished loading its modules. Existing connection deadlines and bounded navigation retries remain.

## Local evidence

- Reproduced real null info and null Socket errors through whatsapp-web.js 1.34.7 on Windows.
- Two consecutive isolated fresh sessions generated real QR images and rendered them through the actual frontend connection module after the fix. No phone was linked and no message sent.
- tests/tools/whatsapp-first-connection-proof.cjs uses temporary authentication directories, waits for the service deadline, and closes only its owned browser. Saved QR evidence is expired once the test closes.
- Regression tests cover late auth callbacks, first-time device identity, permissions, held keys and open forms.
- Isolated MongoDB test covers DOB create, update, omitted update, clearing, invalid-date rejection, stable ID, BSON transport and branch isolation.

## Sync and release boundary

DOB is existing shared customer business data: POS customers=branch, Gateway customers=branch, sync agent customers=batch. The repository maintains updated_date and stable customer IDs; no new lane or collection is needed. The originating till/cloud may edit it and authorized peers should receive that same date-only string after reconnect, using existing document conflict/checkpoint and deletion handling. WhatsApp authentication profiles remain local and must not sync. Shortcuts are UI-only.

Manifest review and BSON transport checks are not a live Gateway/two-till acceptance test. Multi-device delivery remains unverified. The installed Windows GUI could not be opened through the computer-use helper (window-opened handler not ready); the source connection harness is not a signed-installer test. Phone pairing, sending, and macOS/Linux execution are not claimed. No installer was built, signed or released by this change.
