WebDAV Cloud Sync connects Kettu's end-to-end encrypted Cloud Sync to any WebDAV service, including Jianguoyun, Nextcloud, OwnCloud, Alist / OpenList, and Synology NAS.

Zero-knowledge encryption:
Kettu encrypts all workspace configuration locally with your Sync Master Key before handing Base64 ciphertext to this plugin. Your WebDAV folder only ever stores ciphertext and minimal revision metadata.

Automatic folder creation and large object support:
Enter your WebDAV server URL (for example https://dav.jianguoyun.com/dav/) and a dedicated sync folder (default: kettu-sync). Missing folders are created automatically via WebDAV MKCOL (supported in Kettu 0.1.61+, with graceful fallback on older releases). Payloads larger than 180 KB are transparently chunked on write and reassembled on read so encrypted items up to Kettu's 2 MiB limit sync reliably within the 256 KiB sandbox fetch cap.

Several computers at once:
Every change is a conditional write (If-Match, and If-None-Match for the first one), so computers that sync at the same moment cannot replace each other's items. Whether they are checked depends on the WebDAV server and its version. Where the server refuses these conditions, the plugin reads its index again after each write and repeats a change that was replaced. That catches most cases, not all: on such a server, or one that ignores the conditions without saying so, let one computer finish its first sync before you set up the next.

Quick setup:
1. Enter the WebDAV Server URL, Sync folder (default kettu-sync), Username, and Password or App Password.
2. Click Test connection on the plugin page to auto-create the folder if needed and verify read/write access.
3. Choose WebDAV Storage under Settings > Cloud & Sync.
