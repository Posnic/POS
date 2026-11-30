# Local database credential failures

An OS-keystore unwrap failure is different from an incorrect POS owner password.
The database process may run normally while the API cannot authenticate. Do not
interpret a successful TCP connection or MongoDB ping as authenticated access.

Startup must stop when an existing encrypted credential cannot be read. Never
substitute an anonymous connection, a different environment URI, a new encryption
key, or the installation wizard. Keep the original files for supported recovery.

## Investigation

Record the installed app version, last successful launch, first failing launch,
and the exact error. Ask whether there was a Windows password **reset** (and how),
a different Windows account/profile, OS reinstall/restore, copied app data,
cleanup software, power loss, or a forced exit. Do not request passwords or codes.

With authorized machine access, preserve the stopped installation before any
repair. Compare timestamps and non-secret metadata for the credential, wrapped
key and Electron Local State with earlier backups. Record the Windows account
context and available password-change/reset and shutdown events. Absence of audit
events is not proof that an event never occurred. A recently modified Local State
file alone is not proof that its encryption key changed.

Electron safeStorage on Windows relies on OS protection. An administrator reset,
profile replacement or lost encryption state can affect decryption, but do not
attribute a particular incident to these without evidence. Relevant references:

- https://www.electronjs.org/docs/latest/api/safe-storage
- https://learn.microsoft.com/en-us/windows/win32/seccng/cng-dpapi-backup-keys-on-ad-domain-controllers

## Recovery and scope

Use an authorized recovery procedure with a verified full backup, local-only
database access, authenticated verification, and before/after business-document
comparison. Protect the replacement credential with the OS keystore and verify
the actual installed application opens and reads existing records. A fresh login
and a Windows reboot are separate acceptance checks. Do not restore an older
business backup over current records simply to recover a service credential.

This guard does not recover a lost OS key and does not automatically disable
database authentication or rotate credentials. It is not a complete prevention
for the underlying OS/profile failure. That requires identifying the trigger and
testing the corresponding lifecycle or recovery change.

These files and credentials are installation-local and must never sync through
Gateway or another till. This change writes no business data and changes neither
POS user passwords nor cloud account credentials.

## Regression checks

`node --test tests/database-credential-startup.test.js tests/credentials-store.test.js tests/local-crypto.test.js`

The tests cover failed unwrap with an environment fallback present, missing-key
read without mutation, healthy authenticated startup, and existing encryption
behavior. The injected keystore tests are not a real Windows password-reset or
reboot test.
