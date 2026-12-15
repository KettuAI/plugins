Mem0 Memory connects Kettu's pluggable memory system to Mem0 Cloud (https://api.mem0.ai) or a self-hosted Mem0 REST API server, enabling semantic recall and cross-app memory sharing across every coding agent you use in Kettu.

Scope isolation:
Global memories are stored under your Mem0 user_id so preferences written in Kettu or other Mem0-connected apps stay accessible together. Project memories are isolated per repository using Kettu's normalized cross-machine project key as a Mem0 run_id (never sending local filesystem paths), and Bot memories are isolated per Bot using a Mem0 agent_id.

Capabilities:
Supports session-start memory context injection, semantic vector search when querying memories, paginated listing, and full create, update, and delete operations while keeping Kettu's secret scanning and approval gates in place.

Quick setup:
1. Keep the default Mem0 Cloud endpoint (https://api.mem0.ai) or enter your self-hosted Mem0 server URL.
2. Enter your Mem0 API Key (required for Mem0 Cloud, optional for unauthenticated local servers) and your User ID.
3. Optionally set Organization ID, Project ID, and Session context limit.
4. Click Test connection on the plugin page, then choose Mem0 as your memory provider under Settings > Memory.
