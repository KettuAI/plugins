WebDAV Cloud Sync connects Kettu's end-to-end encrypted Cloud Sync to any WebDAV folder, including Jianguoyun, Nextcloud, OwnCloud, Alist / OpenList, and Synology NAS.

Zero-knowledge encryption:
Kettu encrypts all workspace configuration locally with your Sync Master Key before handing Base64 ciphertext to this plugin. Your WebDAV folder only ever stores ciphertext and minimal revision metadata.

Flat layout and large object support:
All files are stored flat inside your chosen WebDAV directory using standard GET, PUT, and DELETE requests (no MKCOL or PROPFIND required). Payloads larger than 180 KB are transparently chunked on write and reassembled on read so encrypted items up to Kettu's 2 MiB limit sync reliably within the 256 KiB sandbox fetch cap.

Quick setup:
1. Create an empty folder in your WebDAV service (for example /dav/kettu in Jianguoyun).
2. Enter the WebDAV Directory URL, Username, and Password or App Password.
3. Click Test connection on the plugin page to verify read and write access, then choose WebDAV Storage under Settings > Cloud sync.
