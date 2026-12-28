# Private GitHub extension sources

This optional manager workflow is off until the host sets a GitHub App client ID. It never requires a GitHub CLI login. The existing local package and update channels remain available independently.

## Configure a pilot

1. Register a GitHub App with device flow enabled. Limit it to read-only Contents plus required repository metadata. Have the repository owner install it on selected repositories only. Set the public client ID in `POSNIC_EXTENSIONS_GITHUB_CLIENT_ID`. Keep private keys and access tokens out of the client, configuration files and URLs.
2. Prepare a signed approval list outside the app. Set `POSNIC_EXTENSION_REVIEWS_FILE` to its absolute local path. Use an audience-specific list kept outside public assets. Private product names and repository metadata must stay private. Refresh before expiry.
3. Use Extensions → Install or update → Connect a GitHub repository. Enter the repository URL. Confirm the app identity, permissions and code at GitHub's device authorization page. Check authorization and refresh releases as needed. Disconnect to drop the in-memory connection. Revoke the GitHub grant separately in GitHub settings.
4. Check the tag, ZIP and Posnic verdict. Only approved matches offer verification. Review permissions and explicitly apply on restart. Check the resulting installed version. If multiple branches use a shared pointer, coordinate the upgrade with the host operator.

The connection is scoped to the application instance, database, license, branch and manager. It expires within 15 minutes. Use consistent routing for the short authorization flow. No refresh token is stored. Device flow requires GitHub access through the host. A server without a configured GitHub App does not render this section.

## Version selection

Paste an optional manifest into the repository form. Exact versions, caret and tilde ranges for stable releases are supported. Only entries for the selected repository are resolved. For each it selects the highest matching approved version available among up to 50 ZIPs in the 20 most recent releases. Drafts and prereleases are ignored. No code is executed from a repository checkout.

```json
{
  "schemaVersion": 1,
  "extensions": {
    "example.orders": {
      "repository": "https://github.com/example/orders",
      "asset": "orders.zip",
      "version": "^1.0.0"
    }
  }
}
```

After verification use **Save version lock**. Each file pins one release including version, tag, asset ID, ZIP SHA-256 and verified package digest. Paste its JSON to repeat selection. A missing, changed or ambiguous release fails without substituting a new one. A lock is private metadata. It grants neither download rights nor activation approval. Keep it out of public source control. There are no automatic repository updates or install scripts.

## Publisher review

A GitHub grant only authorizes reading releases. Posnic approval uses a separate signed statement. The signed envelope has a UTF-8 JSON string in `payload` and its base64 Ed25519 signature in `signature`. The statement below illustrates the payload. Replace placeholders in an authorized review environment. The signing key remains with the publisher.

```json
{
  "kind": "posnic-extension-reviews-v1",
  "expiresAt": "2030-01-01T00:00:00Z",
  "releases": [
    {
      "repository": "example/orders",
      "tag": "v1.0.1",
      "asset": "orders.zip",
      "sha256": "<64 lowercase hex characters>",
      "id": "example.orders",
      "version": "1.0.1",
      "status": "approved"
    }
  ]
}
```

Use a lowercase repository identifier. Approval is tied to the exact reviewed archive. Set status to `blocked` for a withdrawal. Missing, expired or invalid review data cannot authorize an import. Never reuse an approved version for different bytes. The manager sees explicit unreviewed, unavailable or blocked warnings. The API verifies the downloaded digest and package against host trust before staging. The signed access policy and current shop revision remain required. The local pin is checked again at approval and queued startup. Existing offline installations do not need a live GitHub connection.

## Recovery and limits

Use the desktop tray action **Restart without extensions** or launch the closed desktop application with `--disable-posnic-extensions`. This skips queued installation, extension registration and connector startup. Review or cancel the queued change before restarting normally. Safe mode does not clear a failed migration or modify sales. Existing operator rollback checks still apply.

Managers can open **Recovery** to disable a verified tool without deleting its data. **Review previous version** requires a prior shop approval, a compatible saved package and a new explicit access decision. Restoration on restart quarantines the replaced digest. A disabled tool remains disabled during repair. Without a verified predecessor, leave it disabled and obtain a corrected build. This workflow does not replay orders or reverse finished payments.

The GitHub review mechanism covers this import channel. A universal revocation service, independent publisher administration and automated device provisioning are separate work. Test the signed package, authorization and restart in isolation before rollout.

[GitHub device flow](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app) · [Release asset API](https://docs.github.com/en/rest/releases/assets)
