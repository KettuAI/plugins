S3 Cloud Sync connects Kettu's end-to-end encrypted Cloud Sync to any S3-compatible object storage bucket, including AWS S3, Cloudflare R2, MinIO, RustFS, Garage, Aliyun OSS, and Tencent COS.

Zero-knowledge encryption:
Kettu encrypts all workspace configuration locally with your Sync Master Key before handing Base64 ciphertext to this plugin. Your bucket only ever stores ciphertext and minimal revision metadata.

Large object support:
Payloads larger than 180 KB are transparently chunked on write and reassembled on read so encrypted items up to Kettu's 2 MiB limit sync reliably within the 256 KiB sandbox fetch cap.

Several computers at once:
Every change is a conditional write (If-Match, and If-None-Match for the first one), so computers that sync at the same moment cannot replace each other's items. AWS S3, Cloudflare R2 and current versions of MinIO support both; other services may support only one or neither. Where the server refuses these conditions, the plugin reads its index again after each write and repeats a change that was replaced. That catches most cases, not all: on such a server, or one that ignores the conditions without saying so, let one computer finish its first sync before you set up the next.

Quick setup:
1. Enter your S3 Endpoint URL, Bucket, Region, Access Key ID, and Secret Access Key.
2. For Path Style services (Cloudflare R2, MinIO, self-hosted S3), enter the service endpoint such as https://<account-id>.r2.cloudflarestorage.com or http://127.0.0.1:9000.
3. For Virtual-Hosted Style services (Aliyun OSS, Tencent COS, AWS S3 virtual-hosted), put the bucket host directly in Endpoint URL (for example https://<bucket>.oss-cn-hangzhou.aliyuncs.com) so Kettu authorizes that exact origin.
4. Click Test connection on the plugin page, then choose S3 Object Storage under Settings > Cloud & Sync.
