# Offline setup for Windows tills

Use a kit for a standalone Windows till whose local database already has the intended license and branch. Central Posnic administrators alone set required policy. The operator supplies a kit through a controlled channel. A shop manager can check that kit and review requested access. A shop cannot issue a mandate or choose a signing key in the dashboard.

## Prepare the till

1. Before disconnecting, record the expected license and branch. Get a fresh kit approved for exactly that shop and branch from central operations. Never use another shop's kit. The folder contains private signed software and identifiers. Keep it off public download services and out of the Windows installer.
2. Provision the host's existing POSNIC_EXTENSIONS_ROOT and POSNIC_EXTENSIONS_PUBLIC_KEY_FILE. Provision a separate trusted Ed25519 public key in POSNIC_EXTENSION_POLICY_PUBLIC_KEY_FILE through the operator's trusted channel. Do not accept trust keys from the kit. Never install a private key on the till.
3. Copy the complete kit folder into a restricted local directory. Point POSNIC_EXTENSION_KIT_DIR at that absolute directory. Use a local folder with no links. Keep POSNIC_EXTENSION_POLICY_SYNC unset for standalone setup. Paired online policy takes precedence if enabled. Leave both controls unset on existing unmanaged hosts.
4. Start normally after setup review. Alternatively open Extensions → Install or update → Check offline setup kit on a configured standalone host. Check the product, version and access. A required package with no prior matching grant waits for review. Choose Review required extension and apply only if the permissions are correct. Finish open sales before restarting from the tray.
5. Reopen Extensions after restart and verify the installed version. One activation fits in the host queue at a time. Repeat for outstanding packages. Optional policy preserves existing data and recommended products remain suggestions. This kit transports required packages only.

## Recovery and limits

The host checks an independent central signature, license, branch, revision, expiry, signed publisher catalogue, approved offline distribution flag, compatibility, ZIP hash, package signature and declared access. The signed inventory is checked before importing any entry. Processing is per package. A storage fault can leave a partially staged kit. Check the assignments and retry with intact files. Rechecking the same kit does not create a second installation.

The kit includes at most 20 assignments, 24 MiB per ZIP, 64 MiB combined ZIP bytes and a 1 MiB index. Validity is at most seven days, shortened by catalogue or entitlement expiry. Renew expired kits to complete a pending install. Expiration does not disable an already installed release. A disconnected till cannot know about newer server changes until it receives a new kit or reconnects.

If a tool fails, use Recovery → Disable and retain data. If the app cannot open normally, choose Restart without extensions on the startup error page or in the tray, or start the closed app with --disable-posnic-extensions. After two interrupted startups with an active or queued extension, the next launch automatically pauses extensions. Cancel unwanted queued changes and review Recovery before selecting Exit extension safe mode in the tray. Offline setup is skipped in safe mode. Obtain a corrected, newly approved release. A policy change cannot bypass quarantine. Never restore the entire shop database over newer sales to repair an extension.

## Pilot evidence

The local browser and isolated database test exercised a synthetic kit from a separate issuer through import, permission review, activation via the restart handler, emergency disable and reimport. The actual installed Windows setup and offline sale still require verification. Do not roll out to customer tills based on these tests.
