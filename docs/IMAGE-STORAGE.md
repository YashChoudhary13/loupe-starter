# Private image storage on the existing server

D205 adds an explicit alternative to R2. `IMAGE_STORAGE_DRIVER` defaults to `r2`; installing this code alone
does not move images or change the running store. `local` uses the existing Singapore server, with no new
service, package, bucket or automatic fallback. Missing local objects fail visibly; they are never resurrected
from the old bucket. Capacity, transfer cost, backup capacity and the operational cutover are separate gates.

## Configuration

Set these only after the verified copy and final freeze:

```dotenv
IMAGE_STORAGE_DRIVER=local
IMAGE_STORAGE_ROOT=/home/ubuntu/loupe/shared/image-objects
IMAGE_STORAGE_PUBLIC_URL=https://loupe.qimati-eng.site
IMAGE_STORAGE_SIGNING_SECRET=<64 hex characters from 32 random bytes>
```

The root must be canonical and absolute, owned by the runtime user, mode 0700, with no symlink components.
Keep it outside `public`, releases and the disposable `IMAGE_CACHE_DIR`. `objects` and `tmp` are private
subdirectories; files are mode 0600. The runtime user needs space for durable objects, up to eight simultaneous
50 MB uploads per process, scratch work and backups. Disk-full errors abort publication and leave an older
complete object unchanged. A crashed process can leave scratch files; storage operations sweep files older than
ten minutes at most once per minute, and the nightly retention route sweeps them even without image traffic.
Uploads have a five-minute timeout. Nothing in this cleanup removes authoritative objects.

Use a dedicated signing secret, never the operator-session or agent token. The configured public URL must be
one of the four exact HTTPS face origins and is never taken from a request Host. Changing the signing secret
invalidates outstanding local links. Keep the same secret across releases while old links remain valid.

## Storage and migration interface

`src/lib/images/local-storage.ts` exports:

```typescript
new LocalObjectStore({ root, publicBaseUrl, signingSecret })
// putImmutable(key, Buffer, contentType, metadata?) -> { created, sha256, key, bytes, contentType, etag, metadata }
// head(key), get(key), delete(key), presignGet(key, ttlSeconds), presignPut(key, type, ttlSeconds, limits?)
```

Import this class directly in offline copy/verification tools, rather than changing the runtime driver early.
`putImmutable` accepts objects up to 256 MiB; the migration tool may enforce a smaller limit and stop for review
on larger objects. Preserve original keys, content type and string metadata. A generated `sha256` metadata field
is added/recomputed from exact bytes. Identical-byte retries reuse the existing object without rewriting its
metadata. Different bytes at the same key are rejected; a final reconciliation tool must explicitly handle
changed source objects under the write freeze. The local ETag is the SHA256, not the old provider's ETag.
No current database identity/comparison depends on preserving the provider ETag.

Each object is one envelope at `objects/<sha256(key)>.obj`. Its first 16,384 bytes contain `LOUPE01\n` (8 ASCII
bytes), a 4-byte unsigned big-endian JSON length, that UTF-8 JSON and zero padding. JSON fields are `version:1`,
`key`, `bytes`, `contentType`, `sha256`, and `metadata` (including the generated sha256). The exact raw body
starts at offset 16,384. Metadata must fit the remaining header space. Keys are hashed for filenames; traversal,
absolute paths, backslashes, empty path components and control characters are refused. Reads open regular
private files with `O_NOFOLLOW` and verify envelope shape/length; `get()` also verifies the body checksum.

Writes go to an exclusive UUID scratch file, stream with a hard byte limit, finish the header and fsync before
publication. Immutable writes atomically hardlink into place, so one concurrent writer wins and identical
retries are safe. Browser retries use atomic rename, preserving the earlier complete inode for concurrent
readers or hardlinked snapshots. No published envelope is edited in place. Finally the object directory is
fsynced and scratch files are removed. There is no separate metadata file that can get out of step with bytes.

Backup and restore the envelopes, preserving private ownership/modes. Verify restoration through `head()` and
`get()`, including checksums and metadata, before treating a backup as usable. A hardlink snapshot remains stable
across later replacements/deletions, but is not an off-server backup. Do not overwrite a production root during
restore verification. The snapshot manifest must cover objects that existed at its consistent freeze boundary.

## HTTP contract and privacy

New downloads use `/api/storage/object/<encoded-filename>` so Shopify can match the source extension with
the declared file name. The filename must match the signed key's basename. Existing extensionless GET/HEAD
links remain valid; PUT stays on `/api/storage/object`. Both routes share the same private handler and restricted OPTIONS.
The read capability explicitly
grants GET and HEAD; an upload capability grants PUT only. HMAC covers key, operation, expiry and, for uploads,
MIME, maximum bytes and optional exact bytes. No cookie is required, so Shopify, Enhance, parcel readers and
the matcher can fetch their issued links. There is no listing or unsigned object route.

GET/HEAD replies use `private, no-store`, `nosniff`, a restrictive sandbox CSP and no-referrer. Only known raster
image types are served as images; historical SVG/HTML/unknown types download as inert octet-stream attachments.
Upload tickets cannot request active content types. No raw path, key, signature or internal error is returned in
error bodies. Do not configure a CDN cache override for this route or log capability query strings.

CORS permits exactly HTTPS `qimati-eng.site`, `loupe.qimati-eng.site`, `qc.qimati-eng.site` and
`ship.qimati-eng.site`; no credentials, wildcard origin or arbitrary headers. Signed preflight must authorize the
requested method. `npm run r2:cors` refuses while the selected driver is local.

Browser originals bind the declared byte count as well as their flow maximum: manual and Enhance 50,000,000
bytes, parcel photos 15 MiB. Thumbnail tickets use their respective flow maximum. Byte limits apply while
streaming even without Content-Length. Agent multipart image input retains its existing 25,000,000-byte limit;
worker thumbnails retain 512 KiB. Existing finish/decode and database checks remain in their own flows.
Upload retries can replace the object while their ticket is valid, matching the existing R2 contract; do not
treat signed PUT possession as a finalization or database authorization.

Authenticated console/Find full-photo routes, private browser cache behavior and database row permissions are
unchanged. The database keeps keys; public Shopify catalogue URLs remain external URLs. Existing original-photo
retention protections and parcel-photo retention continue unchanged. Database backup buckets/configuration are
separate from image storage and must not be deleted by this migration.

## Cutover and rollback gates

1. Inventory all source objects, including historical keys, and prove existing server/backup capacity and the
   owner's no-extra-charge requirement before making billable source requests or transfers.
2. Warm-copy immutable snapshots using the adapter while R2 remains authoritative. Hash exact bytes and metadata;
   do not infer existence from database references alone or from the disposable cache.
3. Freeze image writers, runners and retention, and drain in-flight work. Stopping the app does not revoke already
   issued R2 PUT URLs: wait their full 15-minute expiry plus in-flight upload drainage. If any other issuer used a
   longer TTL, wait that bound. Perform a final source inventory and reconcile additions, changes and deletions.
4. Verify the final local inventory against the frozen source and prove an off-server backup can be restored.
   Set the local driver and restart. Check authorized console/Find reads, browser uploads, and signed machine
   downloads without publishing a Shopify product or invoking paid models as an incidental test.
5. Retain R2 privately for existing GET links (some last six hours; the interface permits up to seven days) and a
   deliberate rollback window. Keep old credentials until rollback and backup plans explicitly retire them.

Before new local writes, rollback can restore `IMAGE_STORAGE_DRIVER=r2`. After new local writes or deletions,
simply changing the variable would lose them or resurrect deleted objects. Freeze again, wait/drain local PUT
capabilities, reconcile new/changed/deleted keys back to the intended authority and verify before reopening.
Never dual-write blindly or enable read fallback: that would hide a missing copy and resurrect deleted images.
