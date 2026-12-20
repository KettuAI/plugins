Connect Kettu's Plan quota view, sidebar plan ring, and Model API composer notices to any self-hosted, local, or custom HTTP quota service using the Kettu external quota v1 JSON protocol.

Use it to bring read-only plan limits and balances from local proxies, team gateways, or external quota managers into Kettu without hardcoding any third-party tool, or fork it as a template for your own quotaSource plugin.

Set it up
Open this plugin's page in Kettu Marketplace, enter your quota endpoint URL (for example http://127.0.0.1:8317 or https://gateway.internal/v1/kettu/quotas), and add an optional read-only token. When you enter a bare origin or /v1 base address, the plugin queries /v1/kettu/quotas automatically.

Protocol overview
- Request: read-only HTTP(S) GET with Accept: application/json and optional Authorization: Bearer <token> or x-api-key: <token>.
- Response: Kettu v1 JSON object containing version 1, optional nextRefreshSeconds (15 to 3600), and a cards array. Each card declares id, title, optional brand, tier, pooled count, limits windows, balances, observedAt, and optional route metadata.
- Global deduplication: when a non-pooled card includes accountEmail (or a precomputed 64-char hex accountIdentityHash), the plugin hashes "kettu:quota-account:v1\0" + canonicalBrand + "\0" + email.toLowerCase() via crypto.sha256 and strips the raw email before returning to Kettu so duplicate accounts merge automatically with native subscriptions and other external sources.
- Model API matching: when Auto-link matching Model API is enabled, the plugin compares your endpoint origin against Kettu's configured Model Providers via providers.list and attaches route.providerId automatically.

What it may do
It uses network.custom locked strictly to the origin you enter in its URL setting, and providers.read to inspect sanitized Model Provider summaries (names, endpoints, and enabled models; never API keys or custom headers). External quota sources are strictly read-only and never write to Kettu's Usage statistics database.
