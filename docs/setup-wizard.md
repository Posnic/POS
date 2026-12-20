# Set up a self-hosted Posnic shop

Use an interactive terminal on a trusted Linux machine. Keep the terminal private.
Never put the setup code, a database address containing credentials or a password in
a ticket, shell command, URL, screenshot or chat. Use one setup process at a time.
Keep any existing application service stopped and exclude other writers during setup.

## Start from source

Use the matching checkout with Node 22, installed API dependencies, a built frontend
and a supported MongoDB service (tested with MongoDB 7). Run as the intended service
account on a private Linux filesystem. For a fresh checkout prepare the dependencies
with `npm --prefix api ci` and `(cd frontend && npm ci && npx gulp build)`.
Run the following command from the repository root.

```sh
npm run setup
```

Open http://127.0.0.1:4319 in a private window and enter the single-use code
from the terminal. It expires in 15 minutes. Restart setup for a fresh code if you
closed the page before installation. Leave the terminal open while the shop runs.

On a headless machine, from your own computer open a private terminal session
with `ssh -L 4319:127.0.0.1:4319 -L 3000:127.0.0.1:3000 operator@server`.
Run setup inside it. Use the same browser address on your computer. Substitute the
configured application port for both occurrences of 3000 if needed. Never publish
the setup port or put it behind a public proxy.

## Alternative for a new Ubuntu 24.04 service

Run `sudo ./scripts/install-server.sh` from the reviewed checkout in a private
interactive terminal. Fresh installs default to `main`. For updates, use the
[matching installed branch](SELF_HOSTING.md#updating-an-existing-installation). First install
opens setup automatically. Use the same local address and tunnel as above.
Use the source path for custom ports on first installation.

On update, omit POSNIC_WIZARD. The installer checks the configured shop. The explicit
POSNIC_WIZARD=1 new-machine option still refuses a previously installed unit.
For an empty target the ordinary installer expects 127.0.0.1:27017/Posnic.
Use POSNIC_DB and POSNIC_MONGO_PORT only when verified against original installation
records. A missing target, unknown records, incomplete credentials, a running setup
claim or previous completion evidence with no owner requires local review. Preserve
all keys, configuration, backups and data. A fresh target needs an interactive
terminal. A verified initialized shop can update unattended. This flow supports a
single shop with one linked owner and branch. Other topologies require review.
Never open setup through the public proxy or expose port 4319. Leave HTTPS in
place for normal sign-in after the service restarts. See [hosting](SELF_HOSTING.md).

## Choose the database and review

1. Create a new database on local MongoDB or connect to an existing one. Test connection
   reads the catalogue and records without creating a database. Check the server, port
   and database shown. If unreachable, verify the service and TLS settings. If missing,
   check the spelling or select Create new. An existing private configuration fixes
   the destination. Keep the original keys with a previously used shop.
2. Use a direct single-server MongoDB address. The advanced field supports a matching
   database name, optional encoded credentials, authSource and TLS. Remote connections
   require TLS. Replica-set lists, SRV and multi-shop ownership are outside this flow.
   The account needs database discovery, collection listing and read access, plus
   creation and writes for a new shop.
3. For a blank shop, choose the business details, language, currency and time zone.
   Choose a unique owner password of 12–20 characters and save it in a password manager.
   This path issues no recovery codes. Leave samples off for an empty catalogue.
   Optional samples create marked starter items without historic sales or purchases.
   For an existing shop, verify the single active owner. No owner or sample choices
   are available there. Unversioned installations are checked structurally. Stop for
   administrator review if the source version or ownership is uncertain.
4. Review before installing. Sign in, open Dashboard and refresh. For subsequent
   source starts run `(cd api && node server.js)`. Confirm the same account and
   shop settings after restart. A completed configuration disables repeat setup before the listener opens.
   After sign-in, Back cannot return to the setup page. If the application fails to
   start, keep the saved configuration and start the existing service. Do not rerun
   setup. Ordinary updates and normal application startup never open the wizard.

## Recovery

Keep a verified matching database backup and a protected copy of api/.env before
maintenance. Setup saves configuration with owner-only permissions using durable
replacement. A pre-existing configuration also has a private api/.env.setup-backup
copy. Preserve these files and any staging files together. Never recreate missing
keys for an established shop. After a failed startup with settings saved, check
the application port and service status, then start the existing installation.
After an interrupted Ubuntu activation use the normal reviewed installer on the
same revision and directory without the wizard flag, only after confirming a complete
configuration and ownership. If the database was created but configuration saving
failed, stop and verify the exact target before reconnecting as its owner.

An incomplete initialization marker, partial records, damaged configuration or
ambiguous ownership requires administrator review. Keep all evidence. Do not
delete the marker, repeat creation in another database, or run reset or demo tools.
Rollback requires stopping writers and restoring the matching application,
configuration and database from a verified backup together. Never roll back only
one component after new trading activity.

## Developer checks

With disposable MongoDB available run `node --test api/tests/setup-server.integration.cjs`
and `bash tests/source-installer.sh`. The latter uses mock services. Independently
verify interactive first launch, cancellation, service activation, restart, retained
configuration and sign-in on a disposable Ubuntu guest.
