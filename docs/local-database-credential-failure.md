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

## Windows password-independent startup

Windows now keeps a second wrapping of the **same installation database key** in
`.database-key.windows.json`. Native DPAPI LocalMachine protection does not depend
on the Windows user's password. The file is created atomically with an explicit,
non-inherited DACL allowing only the current user SID and SYSTEM. Reads check its
owner, DACL and recorded SID before unwrapping. The original safeStorage file is
retained for compatibility. A healthy existing installation migrates at its next
credential read. Database credentials, owner passwords and business records are
not rotated or rewritten by migration. No recovery dialog, unauthenticated
database process or maintenance copy is introduced.

This is a security tradeoff: DPAPI LocalMachine binds encryption to the machine,
not cryptographically to one user. **File permissions enforce user isolation.**
Someone given a copy of this blob on the same machine could bypass our helper
and call DPAPI directly. Never attach this file to support reports, sync it,
publish it or put it in a broadly readable backup. Administrators/SYSTEM can
already take control of this installation and its unencrypted MongoDB data.
Reference: https://learn.microsoft.com/en-us/dotnet/api/system.security.cryptography.dataprotectionscope

The key is installation-local and intentionally stays when a shop is reset, just
as installation encryption material may be reused; it is not included in the
portable business backup. Replacing Windows, moving to another machine, deleting
the file or changing the account SID is outside the password-change guarantee.
Existing backups retain their existing restore requirements. Do not transplant
machine key files between shops or loosen their ACLs to make a restore work.

Migration must occur **before** loss of the old user-bound key. An already locked
installation with no independent key still needs separately authorized support;
this change cannot decrypt a key that is already lost. If native protection is
blocked by policy or permissions, migration logs a warning and keeps the original
readable protection intact. That machine has not gained password-independent
protection. The fixed PowerShell command must be included in the signed package;
arguments contain only the bundled code, while paths and secrets arrive on stdin.
No execution-policy setting is changed. Environments that prohibit PowerShell
itself need a separately verified native provider before promising this behavior.

The customer reported a Windows password change, consistent with the observed
unwrap failure. The precise Windows change/reset mechanism is not confirmed.
Do not claim that every normal password change breaks DPAPI, or that an upgrade
caused this incident.

These files and credentials are installation-local and must never sync through
Gateway or another till. This change writes no business data and changes neither
POS user passwords nor cloud account credentials.

## Regression checks

`node --test tests/windows-database-key.test.js tests/database-credential-startup.test.js tests/credentials-store.test.js tests/local-crypto.test.js tests/credential-store-packaging.test.js`

The tests cover failed unwrap with an environment fallback present, missing-key
read without mutation, healthy authenticated startup, and existing encryption
behavior. The injected keystore tests are not a real Windows password-reset or
reboot test.

`tests/tools/windows-database-key-proof.cjs` runs with explicit local Electron,
MongoDB executable and driver paths in POSNIC_TEST_ELECTRON,
POSNIC_TEST_MONGOD and POSNIC_TEST_MONGO_DRIVER. It creates fictional records,
writes credentials using real Electron safeStorage and native Windows DPAPI,
makes only the throwaway legacy wrapper unreadable, and then starts a separate
Electron process and authenticated MongoDB process. It verifies unchanged owner
hash, sale, stock and credential-file bytes. No customer data or Windows account
is modified. This is evidence for startup after user-key loss, **not** an actual
Windows password-change/reset and reboot test. That final acceptance and signed
installed-package verification remain required before promising this to clients.
