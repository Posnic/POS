# WhatsApp phone connection enables sending

Clicking Connect WhatsApp is explicit opt-in to the scan connection. Persist only whatsapp_enabled=true, whatsapp_mode=web and the selected internal device ID through the existing authorized messaging/settings endpoint before starting QR initialization. Show the enabled state only after save succeeds. Failed or forbidden saves do not start a connection. Status polling never changes the user's sending setting.

Do not change SMS settings, API credentials, receipt options, automation rules or campaign configuration. Existing configured automations retain their existing behavior; none are created or enabled by this change. A shop that has not requested connection remains disabled by default.

Sync: the existing messaging_settings exclusion is intentional. Provider configuration and sending authority belong to the serving API; web and tills using that API see the saved setting. Independent local APIs do not inherit another sender's credentials or execute its messages. This adds no fields, collections, jobs or sync transport. Phone sessions remain local. No Gateway/agent change.

Verification: 18 frontend/connector/receipt regression tests passed, including save-before-connect, duplicate-click suppression during save, save/network failure, denied/loading permissions, and refresh preserving deliberate disable. Full phone pairing/delivery requires a user scan and authorized test recipient. This source change is not yet in the previously installed fa0da0136 test EXE.

The broader local check reached desktop tests after lint, formatting, API docs and packaging checks. Desktop verification was interrupted by ENOSPC during Electron extraction; it is not a passing full-suite result.
