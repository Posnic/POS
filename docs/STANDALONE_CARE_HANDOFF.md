# Standalone Care release prerequisites

Keep this POS branch out of customer releases until all supported Care packages pass isolated acceptance. Release owners must record the exact POS and Care revisions, package identities and results for each platform before integration.

| Platform | Standalone launch | Emergency backup and restore | Update, downgrade and failed install rollback |
| --- | --- | --- | --- |
| Windows x64 | Pending | Pending | Pending |
| Linux x64 | Pending | Pending | Pending |
| macOS Intel | Pending | Pending | Pending |
| macOS Apple Silicon | Pending | Pending | Pending |

- Start Care without a running till, API or database. Require native administrator authorization and verify the intended shop profile. Refuse unrelated profiles. Test permission denial in both UI and CLI.
- Test a clean installation and an upgrade from the previous customer build. Preserve and verify existing backups, pending offline work, media, settings and database contents on isolated copies. Verify the restored shop opens and balances agree. Never infer recovery from a successful copy.
- Prove trusted stable, beta and client builds work online and from saved packages. Refuse unknown signatures, incompatible schemas, unsafe archives or insufficient space. Verify interrupted installs and rollback with the original shop intact.
- Validate startup guidance, localized settings, diagnostics, cache and window repair and a working support path. No credentials or account reset through Care. Never enable an unattended shop wipe.
- POS retains scheduled and on-demand backup creation, routine updates, automatic startup protection, ordinary setup, cloud sign-in, hardware configuration and business record recovery. Manually restoring a shop or switching to an older release requires Care.
- Obtain owner approval before merging or distributing. If any row remains pending, retain the current released POS and its existing tools.
