# Updates from POSNIC

Shop administrators open **Extensions → Install or update → Check for updates**.
Installed versions and available versions appear together. **Update** downloads
the signed ZIP, verifies its catalogue hash, package signature, identity and host
capabilities, then queues activation on the next normal restart. No ZIP selection
or separate installer is needed. Finish open transactions before closing POSNIC.
Interrupted/invalid downloads leave the current version and shop data unchanged.

POSNIC's existing Updates screen downloads and installs application releases.
An installed extension no longer blocks every release: a fresh signed catalogue
must explicitly support its current version on the exact target POSNIC version.
All local shop profiles are checked, including inactive shops. The decision is
checked again before installation and after backup. Unknown,
expired or incompatible declarations prevent installation. Automatic app checks
and installation-on-close continue to follow existing saved preferences. This
does not silently opt users into extension installation.

## Publishing

The default HTTPS catalogue is `https://raw.githubusercontent.com/Posnic/POS/main/updates/extensions-stable.json`.
Custom distributions can change `src/extension-update-channel.json` before
building the desktop distribution, or provision `POSNIC_EXTENSION_UPDATE_FEED`
on a managed host. Customers do not enter URLs or signing keys. The checked-in
channel must have its signed catalogue published before rollout.
Both Electron and the API receive the channel file in the package. Existing
extension publisher trust (`POSNIC_EXTENSIONS_PUBLIC_KEY[_FILE]`) verifies it.

The unsigned input is:

```json
{
  "schemaVersion": 1,
  "expiresAt": "2027-01-01T00:00:00Z",
  "extensions": [
    {
      "id": "example.deliveries",
      "version": "1.1.0",
      "posnicVersions": ">=1.9.4 <2",
      "url": "https://publisher.example/packages/deliveries-1.1.0.zip",
      "sha256": "<SHA-256 of the complete signed ZIP>"
    }
  ],
  "appReleases": [
    {
      "version": "1.9.5",
      "extensions": [{ "id": "example.deliveries", "versions": ">=1.1.0 <2" }]
    }
  ]
}
```

Generate the envelope using `scripts/sign-extension-update-feed.cjs input.json
output.json` with `POSNIC_EXTENSION_FEED_SIGNING_KEY_FILE` pointing to the
publisher's existing private signing key. Publish immutable signed ZIPs first,
then the signed catalogue; set exact versions only after compatibility testing.
URLs must serve HTTPS directly without redirects. Downloads are bounded and
timeout after 60 seconds. Publish renewed catalogues before expiry. No private
key or customer data belongs in either the catalogue or release assets.

## Scope and rollout

Checks and requests require an authorized shop administrator. Only extensions
installed for that branch are listed or updateable. Activation reuses the existing
journal, previous version pointer and database migration path. Signed package
files, compatibility cache and update queue belong to this installation and are
not synced to another till; other tills independently check the same channel.
Existing business-data sync is unchanged and print/payment jobs are not replayed.

Old executables cannot gain this flow merely by publishing an extension. A first
compatible desktop release containing the updater is required. Legacy asset-only
updates remain guarded; these changes enable the full signed installer update path.
Publishing the feed and a tested signed desktop release are separate rollout steps.

## Verification

Local tests cover catalogue signatures, expiry, download size, HTTPS, package
hash failure, real signed ZIP staging, persisted activation requests, refusal of
duplicate queued updates, unchanged current pointers, per-shop UI changes,
compatibility rechecks, backup ordering and existing update preferences.
No production feed, customer restart or platform installer is exercised by these
tests. Do not describe the client rollout as complete before testing those.
