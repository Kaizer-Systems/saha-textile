---
title: Media pipeline
wide: true
description: How a picture travels from a browser to the CDN - direct uploads to Spaces behind StoragePort, the worker that makes every size, image profiles and versions, focal points, swatch cuts, Replace, Trash and purge, the nightly checks and the YouTube video feed.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2027-01-02'
search_keywords: media pipeline upload presign Spaces StoragePort CDN original derivative role size ladder image profile version fill focal point swatch cut Replace reprocess Trash purge garbage collection kept files nightly Spaces check safety net sharp worker BullMQ review photo email picture YouTube feed poster video
source_of_truth:
    - packages/core-domain/src/media
    - packages/core-domain/src/catalog/media-files.ts
    - packages/core-domain/src/ports/storage.port.ts
    - packages/core-domain/src/ports/image-codec.port.ts
    - packages/core-domain/src/ports/media-job-queue.port.ts
    - packages/core-domain/src/ports/video-transcode.port.ts
    - packages/adapters-storage-spaces/src
    - packages/adapters-image-sharp/src
    - packages/adapters-cdn-cloudflare/src
    - packages/adapters-queue-bullmq/src/bullmq-media-queue.ts
    - packages/contracts/src/media.ts
    - packages/contracts/src/media-library.ts
    - apps/api/src/media
    - apps/api/src/worker/media-worker.ts
    - apps/api/src/worker/room-for-photos.ts
---

# Media pipeline

The media pipeline stores every picture and file the shop and the admin use. A browser uploads straight to DigitalOcean Spaces; the API never carries the bytes. A worker process then makes each size the website needs from the private original and writes it under an address that never changes, which the CDN serves. This page is for a developer who changes how pictures are stored, made or removed, and for an operator who needs to know what the background jobs do. The screens people use are described in [Media page](../admin/media-page.md), [Image profiles](../admin/image-profiles.md) and [Swatch cuts](../admin/swatch-cuts.md).

## The parts

```mermaid
flowchart LR
    Browser -->|1 presign| API
    Browser -->|2 PUT the file| Spaces[(Spaces)]
    Browser -->|3 finalize| API
    API -->|4 job| Queue[(Redis queue)]
    Queue --> Worker
    Worker -->|5 read original, write sizes| Spaces
    Worker -->|6 record| Mongo[(MongoDB)]
    Shopper -->|pictures| CDN --> Spaces
```

| Part                | Code                                                          | What it does                                                                                              |
| ------------------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Rules               | `packages/core-domain/src/media`                              | Limits, what to make for a photo, storage keys, Replace, Trash, clean-ups. No provider code               |
| `StoragePort`       | `packages/adapters-storage-spaces`                            | Signed uploads and downloads, server-side writes, deletes, visibility, listing. Spaces through the S3 API |
| `ImageCodecPort`    | `packages/adapters-image-sharp`                               | Reads a photo, renders one size, works out the loading placeholder, cuts a square                         |
| `MediaJobQueuePort` | `packages/adapters-queue-bullmq`                              | Hands a job to the worker through the `saha-textile-media` queue in Redis                                 |
| `CdnPurgePort`      | `packages/adapters-cdn-cloudflare`                            | Makes Cloudflare forget the address of a deleted file                                                     |
| API                 | `apps/api/src/media`                                          | Routes, permissions, the storage plan check, audit lines                                                  |
| Worker              | `apps/api/src/worker/media-worker.ts` (`node dist/worker.js`) | Runs the jobs and the timed clean-ups, bound to the adapters above                                        |

MongoDB holds every fact about a file (`mediaAssets`); Spaces holds the bytes; Redis holds only the queue. A record stores storage **keys**, never addresses: `StoragePort.getUrl(key)` builds the address at read time, so a move to another bucket, region or CDN is a change of settings, not of data.

## Storage layout

| Key                                                                   | What it is                                                            | Who can read it                       |
| --------------------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------- |
| `media/{assetId}/original.{ext}`                                      | The uploaded original, kept to make sizes from again                  | Private: a signed address only        |
| `media/{assetId}/original-{yyyymmddhhmmss}.{ext}`                     | A replacement original, beside the old one until the Replace finishes | Private                               |
| `media/{assetId}/{slug}-{role}-{width}w-{hash8}.{ext}`                | A size made once per photo, such as the link preview                  | Public, through the CDN               |
| `media/{assetId}/{profile-fill}/{slug}-{role}-{width}w-{hash8}.{ext}` | A size of one version, under the version's own folder                 | Public, through the CDN               |
| `media/email/{assetId}/{slug}-{width}w-{hash8}.jpg`                   | The picture order emails show, in the email pictures' own folder      | Public                                |
| `youtube/{videoId}-{hash8}.webp`                                      | The shop's own copy of a YouTube video's picture                      | Public                                |
| `zips/{zipId}.zip`                                                    | A folder download, kept 24 hours                                      | Private: a five-minute signed address |
| `imports/{importId}/{id}`                                             | A [file brought in](./file-imports.md), kept until the import is over | Private                               |

- **Addresses never change.** `{hash8}` is the first eight characters of the file's SHA-256, so a different picture always has a different key. Every made file is written once with `Cache-Control: public, max-age=31536000, immutable`.
- **`{slug}`** is the photo's web file name: lower-case ASCII words joined by hyphens, at most 80 characters, made from the uploaded file name (`mediaSlug`). A review photo's slug names the product and nothing about the customer.
- **Visibility is the object's ACL.** A public file is `public-read`; an original and a review photo awaiting approval are `private`.
- **Keys are checked.** The adapter refuses an empty key, a leading or trailing `/`, `//`, a `.` or `..` segment and control characters, so a key can never reach outside its folder.
- **A permanent folder.** `PERMANENT_PREFIXES` in the adapter names `email/`: the registered email templates point at logos placed there by hand, so every call that writes, deletes or changes visibility refuses a key under it. Reading stays allowed. No key the pipeline makes starts with `email/`: the pictures of products that order emails show have their own folder inside the media tree, `media/email/`, apart from their photo's folder because they outlive it. See [Limitations](#limitations).

## Upload lifecycle

1. **Presign.** The browser reads the file's type, size and pixel dimensions and asks the API to start an upload. The API checks them against the limits, creates the `mediaAssets` record in state `awaiting_upload`, and answers with a signed `PUT` address for the private original, valid 15 minutes, and the headers the browser must send with it.
2. **Upload.** The browser sends the file to Spaces. A file of 100 MB or more goes in 16 MB parts, so an upload that is cut off carries on from the parts Spaces already holds.
3. **Finalize.** The browser tells the API the upload is finished. The API moves the record to `queued` and adds a `process` job. Finalizing twice, also at one moment, adds one job: the record leaves `awaiting_upload` once.
4. **Process.** A worker claims the asset (`claimForProcessing`; a second worker finds it held and stops) and checks the file before anything unpacks it (`originalToOpen` in `stored-photo.ts`), because the signed address takes any file, whatever its sender said it is:
    - its **real length**, before the download: over the purpose's limit, or on a first run longer than was declared, is `too_large`;
    - its **real kind**, from its first bytes: another kind than declared is `content_does_not_match_declared_type`;
    - its **real pixels**, from its header, against [the limit of its kind](#limits): more is `too_many_pixels`.

    Then it **decodes** the photo, which is the last check: a renamed video or a document fails here with `not_an_image`. A first upload that is refused becomes `failed`, and its object is deleted. A photo that was ready before is never thrown away: it goes back to `ready` with its original, its files and its place on pages, only the versions being made become `failed`, and the worker's log says why.

5. **Make.** The worker works out the loading placeholder (a ThumbHash and the dominant colour), renders every planned size, uploads each and writes the result to the record in state `ready`. That takes seconds, and the photo can be worked on meanwhile: every step, the worker's and a person's, writes only its own fields (`MediaAssetRepository.change`). A text, a name, a folder or Trash saved during the run stays, and a save that was read before the run ended leaves the sizes it made. A photo that became a product's first photo during the run gets one more `reprocess` job, which makes the main photo's sizes.
6. **Status.** The uploader polls the status route until `ready` or `failed`.

A failed job is tried again by the queue up to five times with a growing wait; a thrown error leaves the asset `failed` with its message. After the last try no version is left `making`, and a photo that was ready before is `ready` again (`settleFailedPhoto`).

**A run that stops leaves no file that nothing names.** Just before each upload the file goes on the photo's `keptFiles`, due at once (`aboutToWrite`), and the write that makes it one of the photo's own takes it off. What a stopped worker leaves is made again by the next try, which writes the same names, or deleted by the daily `kept-files-sweep`, also when the photo has got another web file name in between.

### The kinds of upload

| Upload                         | Starts at                                        | What is made                                                                                                          |
| ------------------------------ | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| A photo for a purpose          | `POST /admin/media/presign`                      | The sizes of every role that serves the purpose (product, category, banner, blog, store, brand, avatar, icon)         |
| A photo on the Media page      | `POST /admin/media/library/files/presign`        | The versions asked for, a profile and a fill each; see [Image profiles and versions](#image-profiles-and-versions)    |
| A plain file on the Media page | The same route, for any type that is not a photo | Nothing: the file is stored as it is (`kind: 'file'`), private until an admin makes it public                         |
| A customer's review photo      | `POST /storefront/reviews/photos/presign`        | `review_thumb` and `review_full`; the original is deleted after processing and the photo stays private until approved |

Camera RAW files are stored as plain files. A photo type the worker does not read is refused with `photo_type_waits`.

### Limits

`MEDIA_INGEST_POLICY` in `policy.ts` holds them, and `GET /media/upload-rules` publishes them to the apps.

| Rule                              | Value                                                                                                                 |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Photo types the worker reads      | JPEG, PNG, WebP, GIF (first frame), AVIF, TIFF (first page), SVG, BMP, ICO, JPEG XL, JPEG 2000, PSD (`PHOTO_FORMATS`) |
| A review photo's types            | JPEG, PNG, WebP, GIF, AVIF                                                                                            |
| Largest photo                     | 100 MB; a review photo 25 MB                                                                                          |
| Largest image                     | 8192 px on the long edge and 50 megapixels; JPEG XL 8, AVIF 20 and JPEG 2000 16 megapixels (`MEGAPIXELS_BY_TYPE`)     |
| Smallest short edge               | 1600 px for a product or category photo uploaded by purpose                                                           |
| Target shape by purpose           | 3:4 product and category, 2:1 blog, 4:3 store, 1:1 avatar and icon                                                    |
| Review photos                     | Five per review                                                                                                       |
| Signed upload address             | 15 minutes                                                                                                            |
| Signed preview of a private photo | 10 minutes                                                                                                            |

**Why three kinds have a limit of their own.** Most kinds take up to 8 bytes of memory a pixel while their sizes are made. JPEG XL takes 74, JPEG 2000 35 and AVIF 29 (measured on 31 December 2026), so one of 50 megapixels ends a worker of 1 GB, and the invoice being drawn beside it. Their limits leave such a worker at least 100 MB. The limit counts for new uploads and Replaces, and where an existing photo is made again: one over it keeps the sizes it has.

### Refusals and warnings

A refusal answers `422` before a byte moves, and is recorded as the asset's error when the worker finds it on the decoded file. Each refusal's English fallback words are built from the policy's own figures and the list of types the worker reads (`media-refusal.ts`), so no message holds a limit of its own. The refusal carries the same figures as `params` (`types`, `mb`, `max`, `px`, `mp`), and the screens fill them into their own words, in English and Bengali, by the code.

| Code                                   | Meaning                                                                           |
| -------------------------------------- | --------------------------------------------------------------------------------- |
| `type_not_accepted`                    | Not a type this upload takes                                                      |
| `too_large`                            | Over the byte limit                                                               |
| `too_many_pixels`                      | Over 8192 px, or over the megapixels its kind may have                            |
| `below_minimum`                        | Short edge below the purpose's minimum, or below a profile's refusing minimum     |
| `not_an_image`                         | The bytes do not decode (worker)                                                  |
| `content_does_not_match_declared_type` | The bytes are another format than declared (worker)                               |
| `target_in_trash`, `bad_name`          | The folder is gone or in Trash; the file name cannot be used (Media page uploads) |

A warning is stored on the asset and never stops the upload: `aspect_off_target` (more than 5% off the purpose's shape), `letterboxed` (padded on white to that shape), `below_recommended_size` and `role_width_skipped` (a width the photo could not fill).

## What the worker makes

### Roles: the size families

A role (`mediaRoles`, seeded from `SEEDED_MEDIA_ROLES`) is one family of sizes: its widths, shape, fit, format and quality. A role's label, widths and quality can be changed (`PUT /admin/media/roles/:key`); its key, purposes, shape, fit and format are fixed in code, and each start puts the stored roles in line with the code (`reconcileSeededRoles`, a start-up task that gives the same result twice). The table shows the seeded values.

| Role                              | For                                | Widths (px)                            | Shape and fit                       | Format |
| --------------------------------- | ---------------------------------- | -------------------------------------- | ----------------------------------- | ------ |
| `thumb`                           | Cart and order thumbnail           | 150, 300                               | Own shape                           | WebP   |
| `card`                            | Product card, thumbnail strip      | 200, 400, 600, 700, 960                | Own shape                           | WebP   |
| `gallery`                         | Product page main image            | 600, 900, 1200, 1600                   | Own shape                           | WebP   |
| `zoom`                            | Hover zoom and full-screen gallery | 2000                                   | Own shape                           | WebP   |
| `swatch_image`, `swatch_image_v2` | Image swatches                     | 80, 160, 240 and 120, 240, 360         | 1:1, crop                           | WebP   |
| `share`                           | Link preview of a product          | 1200                                   | 1200:630, blurred fill, brand strip | JPEG   |
| `story`                           | Status and Story card              | 1080                                   | 1080:1920, story layout             | JPEG   |
| `feed_square`                     | Shopping feed square               | 1200                                   | 1:1, padded                         | JPEG   |
| `email_thumb`                     | Order email picture                | 150, 300                               | Own shape                           | JPEG   |
| `review_thumb`, `review_full`     | Review photos                      | 150, 300 and 1600                      | 3:4 crop; own shape                 | WebP   |
| `brand_logo`                      | Shop logo                          | 240, 320, 480, 640, 960                | Own shape, keeps transparency       | WebP   |
| `brand_icon`                      | Browser and home-screen icon       | 32, 48, 180, 192, 512                  | 1:1, padded                         | PNG    |
| `site_share`                      | The shop's own link preview        | 1200                                   | 1200:630, padded with a 12% margin  | JPEG   |
| `banner`                          | Banners                            | 480, 768, 1080, 1440, 1920, 2560, 2880 | Own shape                           | WebP   |
| `blog`                            | Blog images                        | 480, 800, 1200, 1600, 2400             | Own shape                           | WebP   |
| `store_photo`                     | Store photos                       | 400, 800, 1200, 1600                   | Own shape                           | WebP   |
| `category_icon`                   | Category icon                      | 256                                    | 1:1, padded                         | WebP   |
| `avatar`                          | Admin user's picture               | 96, 192                                | 1:1, crop                           | WebP   |

Rules every plan follows (`planDerivatives`, `planVersion`):

- **Nothing is enlarged.** A width the photo cannot fill is skipped and reported as `role_width_skipped`.
- **Banners stop at twice their slot.** A banner width beyond twice the widest place it is shown (`maxDisplayWidth`) is skipped.
- **Main photo only.** `share`, `story`, `feed_square` and `email_thumb` are made only for a photo that serves as a product's main photo (`servesAsPrimary`). Saving a product asks for them for its first photo, and the worker's job marks the photo and makes them. The request is written down in the save's own transaction, so a server that stops, or [Redis being away](queues-and-worker.md#while-redis-is-away), leaves no first photo without them.
- **Before a product can go live** each of its photos needs `thumb`, `card` and `gallery` (`PUBLISH_REQUIRED_ROLES`).

### The five fits

| Fit      | Result                                                                                                   |
| -------- | -------------------------------------------------------------------------------------------------------- |
| `inside` | Scaled to the width, keeping the photo's own shape                                                       |
| `cover`  | Fills the box by cropping, centred on the focal point when the photo has one                             |
| `pad`    | The whole photo inside the box, with bars in white, the photo's dominant colour or the Brand Kit colour  |
| `blur`   | The whole photo over a blurred, darkened enlargement of itself                                           |
| `story`  | The tall card: the blurred fill, an empty band near the top for the phone to write into, the photo below |

Stretching is never done.

### How one size is rendered

The sharp adapter turns the photo upright from its EXIF orientation and then drops all metadata, so no location or camera detail reaches a public address. It converts through the embedded colour profile to sRGB, flattens transparency onto white (a logo keeps its transparency), resizes, and sharpens lightly after resizing. It refuses to decode more than 50 megapixels. Types the image library cannot read by itself (JPEG XL, JPEG 2000, BMP, ICO, PSD) are decoded once per job by the adapter's extra decoders, and an SVG is drawn 4096 px on its long edge.

### How many photos at once

A worker holds `MEDIA_WORKER_CONCURRENCY` media jobs at a time, and a photo in hand is made once it fits in the memory beside those being made (`photosThatFit` in `room-for-photos.ts`). What it takes is worked out before it is opened, by the stored file itself and not by what its sender said (`lookAtStoredPhoto`): its length, and 8 bytes for each pixel its header names. That is the most an ordinary kind needs: a JPEG written in passes ("progressive") is unpacked whole. JPEG XL counts 74 bytes a pixel, JPEG 2000 35, AVIF 29, BMP 22 and PSD 15. A photo that doesn't name its size at its start, such as a TIFF that says it at its end, counts as the largest its kind may be. One that will be refused counts with its file alone.

The room is the container's memory less 200 MB for the programs' own files and 260 MB for the worker itself, so 564 MB on a worker of 1 GB. Two ordinary photos of 12 megapixels (about 110 MB each) are made side by side there, and one of 50 megapixels and 100 MB (about 480 MB) by itself. Photos go in the order they came. One that takes more than the whole room is made alone, and so is a photo or a Replace whose worker stopped in the middle of it before: it may be what ended that worker, and then it ends nobody else's work. Where the container has no memory limit, as on a developer's Mac, nothing waits.

This covers the first making, Reprocess, Replace and a swatch cut, which opens the photo it is cut from. The image library keeps no unpacked picture from one file to the next (`sharp.cache(false)`), and the original is read from storage into one buffer of its size. When the photo is made, node clears that buffer away at once (`--expose-gc` in the worker's command); by itself it would keep it until it ran short of memory.

The PDFs of business documents are drawn in the same worker. A photo waits while a document is drawn that it wouldn't fit beside, and a document waits for a photo that leaves it no room: [Queues and the worker](./queues-and-worker.md) says how they take turns.

### Image profiles and versions

An image profile (`mediaProfiles`, seeded from `SEEDED_MEDIA_PROFILES`) says what is made for one kind of use: a shape (or the photo's own), the roles it makes, the fills it offers when a photo's shape differs, the smallest photo it wants (as a warning or a refusal), the largest upload and the accepted types. [Image profiles](../admin/image-profiles.md) describes the settings screen, and [Core domain, pricing, and ports](./core-domain-and-ports.md#image-profiles-and-versions) lists the seeded profiles.

A **version** of a photo is one profile with one fill. Its id is `profile.fill`, such as `hero_21x9.crop`, so a photo holds each version once. A version takes each family's widths from the profile where the profile sets its own (`widths`), otherwise from the role, and the profile's `quality` where it sets one. A profile added in Settings can make one family of its own: its widths, the photo kept whole, in WebP.

| Fill     | Result                                  | Offered when                                                                                                |
| -------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `as_is`  | The photo whole, unchanged in shape     | Only when the photo already has the profile's shape (within 5%), or the profile keeps the photo's own shape |
| `white`  | Padded on white                         | The profile lists it and the shape differs                                                                  |
| `colour` | Padded on the photo's dominant colour   | The same                                                                                                    |
| `brand`  | Padded on the Brand Kit colour          | The same                                                                                                    |
| `blur`   | Over a blurred enlargement of itself    | The same                                                                                                    |
| `crop`   | Cropped to fill, around the focal point | The same                                                                                                    |

`checkVersionRequest` refuses a version before anything is uploaded, and the worker applies it again to the decoded photo:

| Refusal              | Meaning                                                           |
| -------------------- | ----------------------------------------------------------------- |
| `profile_unknown`    | No such profile                                                   |
| `profile_off`        | The profile is switched off                                       |
| `profile_not_chosen` | The profile is made by itself for a main photo (the link preview) |
| `type_not_accepted`  | The profile does not take this type                               |
| `too_large`          | Over the profile's upload limit                                   |
| `fill_not_offered`   | The photo cannot have this fill under this profile                |
| `below_minimum`      | Below a refusing minimum size                                     |

A version is `making`, then `ready` or `failed`. One that cannot be made fails alone, with the refusal code, `too_small` (no width could be filled) or `render_failed`, and its half-made files are deleted; the photo's other versions are still made. For `render_failed` the worker's log names the photo, the version and the error. Nothing makes such a version again by itself: it stays missing until somebody presses Try again. The run writes its result field by field (`settleVersions`), so a version asked for while it ran stays `making` and a further `reprocess` job, queued under an id of its own, picks it up. A version records the profile's `version` number it was made under; a later edit of the profile applies to versions made afterwards.

**What a page draws.** A place that stores a version id draws that version's files (`derivativesFor`). A place that stores only the photo draws, for each role, the first ready version that has it (`shownDerivatives`), so adding a version never changes a live page and two versions are never mixed in one `srcset`.

### Pictures made once per photo

`share`, `story`, `feed_square`, `email_thumb`, `site_share` and the two review roles belong to no version (`PER_PHOTO_ROLES`). They are made once and added only where missing.

**Email pictures are kept for good.** An order email already sent must keep its picture, so `email_thumb` files are left out of every deletion: Replace, a focal point, a new name, bringing versions up to date, deleting the photo, the garbage collection and the clean-up jobs. `isEmailPictureKey` (`storage-keys.ts`) is the one test every deletion applies: a key under `media/email/`, a key at the first layout's address `email/{assetId}/…`, or an older name that carries the role. When their photo is replaced, deleted or collected they are recorded in `emailPictures`, and only **Clean up › Email pictures** on the Media page deletes them, by hand. The one exception was in no email: a picture that a stopped run wrote and no photo ever showed goes with the run's other files, unless Clean up lists its address.

The address written into an email that was sent is kept as issued on purpose: nothing rewrites a sent email, and the file at that address stays.

**A main photo that stopped at the `email/` folder.** A photo whose recorded error is the adapter's refusal of an `email/` key can be made again: the worker's start-up task `email-pictures-home` (under a lease, once per release, one copy) sends each such photo back as a `reprocess` job, which writes the pictures it lacks, its email picture among them. The job is keyed by the photo, so a second run queues nothing twice. Release step `0061-email-pictures-first-home` counts those photos, the photos that read an email picture at the first layout's address and the Clean up records there; it changes nothing.

## Changing a photo after upload

Each of these is a keyed job, so asking twice does the work once, and each is refused while the photo is busy with another.

| Action                          | Route                                                                                   | What the worker does                                                                                                                                             |
| ------------------------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reprocess                       | `POST /admin/media/:assetId/reprocess`                                                  | Makes every role again from the kept original; refused with `no_original` when there is none                                                                     |
| Add versions                    | `POST /admin/media/library/files/:id/versions`, or `…/library/versions` for many photos | Makes the versions asked for. One already made is skipped, one that failed is tried again; one guarded write adds them, so two admins never make a version twice |
| Remove a version                | `DELETE /admin/media/library/files/:id/versions/:versionId`                             | Takes the version and its files away. Refused for the photo's last version, one being made, and one the website shows                                            |
| Replace                         | `POST …/files/:id/replace`, then `…/replace/finish`                                     | Makes every version again from a new original, then swaps everything in one write                                                                                |
| Focal point                     | `PUT …/files/:id/focal`                                                                 | Makes the Crop versions again around the point; the original stays                                                                                               |
| A new web file name             | `PATCH /admin/media/:assetId` with a new `slug`                                         | Makes every file again under the new name; the name changes with the files                                                                                       |
| Bring older versions up to date | `POST /admin/media/profiles/:key/refresh`                                               | For each photo, makes again the versions made under earlier settings of that profile                                                                             |
| Edit a role's widths or quality | `PUT /admin/media/roles/:key`                                                           | Raises the role's version; the `reprocess-stale` job then makes old files again in batches of 50                                                                 |

### Replace

A Replace keeps every page pointing at the same photo while its picture changes.

1. **Check.** `checkReplace` refuses a photo that is not a photo with versions, one already being replaced, and one whose versions are being made. It then checks the new photo against every version with its own profile and fill, and names each version the new photo cannot make the same way.
2. **Upload.** The new original goes to its own key beside the old one (phase `uploading`).
3. **Queue.** Finishing the upload moves the Replace to `queued` and adds a `replace` job.
4. **Make.** The worker takes it (`making`), checks the real bytes, and renders every version and every picture made once per photo, counting files for the progress shown on screen.
5. **Swap.** `finishReplace` puts the new original, files, size and placeholder in place. The same step lists the email pictures it leaves for Clean up and marks the photo's swatch cuts as waiting to be cut again. If any version cannot be made, the whole Replace stops: the new files are deleted, the photo keeps its old picture, and the phase is `failed` with the reason.
6. **Keep.** The old files and the old original are kept for 7 days (`KEEP_REPLACED_DAYS`), so a page already open keeps its pictures. A file the new set uses again, byte for byte, keeps its address and is not in the kept list.
7. **Cuts.** Each swatch cut of the photo is cut again at its own square. One that can't be made from the new photo keeps the pictures it has.

A focal point, a new file name and bringing versions up to date run through the same steps with a reason (`focal`, `rename`, `refresh`) and the photo's own original, which is never deleted by them.

**Of two new names the newer one wins.** While the worker makes a photo's files, a new name is refused with `rename_waits` and nothing is saved. In every other state the run reads the name when it takes the photo. A photo without versions takes the new name at once, and the `reprocess` job with reason `slug` (`giveNewName`) makes its files again: it does nothing when every file already wears the name (`wearsItsName`), goes on as a Replace when the photo got a version in between, and is tried again while another run has the photo.

## Swatch cuts

A swatch shows the fabric, not the whole product photo. An admin drags a square onto a photo; `POST /admin/media/library/files/:id/cuts` saves it as a picture of its own with one version, `swatch_1x1.as_is`, and a record of the photo and the square it came from (`cutFrom`).

- The `cut` job cuts the square from the photo's full-size original into an upright JPEG, which becomes the cut's own private original, then makes the two swatch roles from it. The photo itself never changes.
- `checkCut` refuses a square outside the photo, one that is not square (2 px of rounding allowed), one under 16 px, and a cut of a cut. A square under 480 px saves with a note that it will look soft.
- Saving the same square again reuses the cut already made.
- A cut replaced on a value is deleted for good by the `drop-cut` job once nothing uses it. The daily `cut-sweep` deletes cuts that nothing uses and that are more than a day old, such as one made in the pop-up of a form that was never saved.

## Review photos

A customer's review photo is uploaded private, made into `review_thumb` and `review_full`, and its original deleted. The API checks that the photos attached to a review were uploaded by that customer and are ready (`checkReviewPhotos`): an asset id alone gives no right to a photo. Approving the review first switches each file to public in storage (`openReviewPhotos`), then makes the photos public and `live` in the step that saves the decision (`showReviewPhotos`), so no page names a photo before the decision stands. Rejecting it, or an edit in which the customer drops a photo, removes the records in that step (`discardReviewPhotos`). The request to delete their files is written down there as well, so neither a stop nor [Redis being away](queues-and-worker.md#while-redis-is-away) leaves files nobody knows of. Until approval a moderator sees the photo through a signed address valid 10 minutes.

## Removing files

Nothing the website uses is ever removed, and every removal has a waiting time.

| Path                                                                      | What happens                                                                                                                                                           | Removed for good                                                                     |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Trash on the Media page                                                   | The file or folder is marked trashed. A picture the website uses stays where it is and is named with where it is used                                                  | After 30 days by `trash-purge`, or at once with Delete for good                      |
| Library delete                                                            | `DELETE /admin/media/:assetId` soft-deletes an image nothing uses; `409 in_use` otherwise                                                                              | 30 days later by the garbage collection                                              |
| Garbage collection                                                        | Soft-deletes an upload that no page uses, has no name or folder on the Media page, and is more than 48 hours old. One that gained an owner is restored                 | 30 days after the soft delete; its email pictures stay and are recorded for Clean up |
| An unfinished upload                                                      | An upload still waiting for its bytes                                                                                                                                  | After 24 hours by `upload-sweep`, with its storage hold                              |
| A gift card picture never saved                                           | Chosen for a design whose form was closed, or whose save was refused. A save takes an upload only in its first 23 hours, so one that is under way never loses its file | After 24 hours by `upload-sweep`, if no design names it                              |
| Files kept after a Replace                                                | The old files and original                                                                                                                                             | After 7 days by `kept-files-sweep`; never a file the photo shows                     |
| The new photo of a Replace that was cancelled, or cleared after it failed | Its file goes among the kept files in the write that clears the Replace; the photo keeps its own original                                                              | At once; by `kept-files-sweep` when the queue did not answer                         |
| A .zip download                                                           | A folder download written into Spaces                                                                                                                                  | 24 hours after it is ready, by `zip-sweep`                                           |

Delete for good, and `trash-purge`, go a hundred photos at a time (`deleteMediaForever`, `DELETE_TOGETHER`), each hundred in one step: the records go, with their stars and share links, the line in the edit log that names them, and a row with the whole address of each of their files ([rows that wait for the queue](./queues-and-worker.md#while-redis-is-away)). The folders go with the last hundred. A request that stops in the middle therefore leaves each photo either whole in Trash or gone with its files asked for, also while Redis is away. After the step the worker takes the row's `delete-objects` job: it deletes the files nothing names, then clears their addresses at Cloudflare, so the edge stops serving them. Deleting a key that is already gone is not an error, so a job may be tried again. A photo's email pictures are not in the row: they are recorded for Clean up.

In its step each hundred asks once more who uses these photos (`whereUsed`, the same question as Move to Trash). One that something uses by now, such as a form that was open while the photo went to Trash, stays in Trash with its files, and so does the folder it lies in. When the database doesn't answer the question, the step is taken back and nothing is deleted. A photo is deleted only as it lay in Trash when it was asked for: one that somebody puts back while the deletion runs keeps everything, also when it is moved to Trash again. Other removals (an unfinished upload, files kept after a Replace, one version of a photo) queue a `delete-objects` job with their keys. Without `CLOUDFLARE_ZONE_ID` and `CLOUDFLARE_PURGE_TOKEN` the purge is only logged.

Until 2 January 2027 a `delete-media` job was queued before the records went. Nothing asks for one any more; the worker still finishes those an older version left in the queue (`finishDeletion`).

A file's address is made of what is in it, so a picture made again alike gets the address it had, and a deletion that waits for storage can find its file in use again. `deleteFiles` therefore asks who names a file just before it goes:

- **A file the photo's record names stays:** a picture or original it has, a new photo being uploaded, a file kept after a Replace whose day has not come. So does an email picture that Clean up lists.
- **Files of a photo whose pictures are being made wait** five minutes (`FILES_WAIT_MS`) and are asked about again, because the record does not name what is being made yet.
- **Files of a record about to be deleted wait the same five minutes:** an unfinished upload, a swatch cut nothing uses, a photo the garbage collection removes. Their job is queued first, so a stop leaves no file behind, and a record that is still there when it runs keeps its files. An upload that finishes in the second it is cancelled or swept keeps its record: both remove only a record that still waits for its bytes.
- **The file of a cancelled upload waits five minutes too,** because the browser may still be sending it. Its record goes at once, in one step with the row that asks for the file; an email picture deleted in Clean up goes the same way, without the wait.
- **A file at an address the job can't ask about stays,** and the worker's log names it. Such a file is deleted by what owns it (see the table below).

Between the question and the deletion no picture can come to need a file. The job first holds the photos it asks about (`holdFiles`, `filesHeld` on the record, by the database's clock). A run that takes one of them to make its pictures (`claimForProcessing`, or `moveReplace` to `making`) gets it only once the hold has ended, and a run that took it earlier is seen in the record. Storage has 60 seconds to answer a deletion (`DELETE_WITHIN_MS`); a hold runs out by itself after two minutes, so a worker that stops holds nothing back for longer. A deletion storage didn't answer leaves its hold to run out, because storage may still carry it out, and the queue tries it again.

Where stored files are named, and who asks before they are deleted:

| Named in                                                                                       | Address                                        | Deleted by                                                                                                                                                       |
| ---------------------------------------------------------------------------------------------- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mediaAssets`: the original, the new photo of a Replace, pictures, video files, kept files     | `media/<photo>/…`                              | `deleteFiles`, which reads the record                                                                                                                            |
| `emailPictures`: email pictures whose photo was replaced or deleted                            | `media/email/<photo>/…`                        | `deleteFiles`, which reads the photo's record and this list                                                                                                      |
| The `email/` folder: the first layout's email pictures, and logos placed by hand               | `email/…`                                      | Nobody: storage refuses every write and delete there                                                                                                             |
| Site setting `youtube.feed`: the posters of the shown videos, and old ones still to be deleted | `youtube/…`                                    | `copyYouTubePosters`, inside the refresh that decides what is shown; refreshes run one at a time. What storage didn't delete stays listed for the next one       |
| Site setting `brand`: loading pictures, payment logos                                          | `brand/…`                                      | Nobody                                                                                                                                                           |
| `giftCardDesigns`, and sold cards through their design's version                               | `gift-cards/designs/…`, `gift-cards/uploads/…` | An upload once its design is saved, or a day later by `upload-sweep` when no save took it and no design names it; the files made for a design's save that failed |
| `documentSignatures`, by the record's id                                                       | `document-signatures/…`                        | Nobody                                                                                                                                                           |
| `mediaZips`                                                                                    | `zips/…`                                       | `zip-sweep`, by the record                                                                                                                                       |
| `fileImports`: the file being brought in                                                       | `imports/<import>/…`                           | The worker's round of files brought in, once the import counts or is given up                                                                                    |

Products, categories, pages, blog posts, legal pages, reviews, orders and the other records of `MEDIA_OWNER_REGISTRY` name a photo by its id and read its address from the photo each time, so they follow a Replace by themselves, and a photo one of them names is never deleted.

Four records keep a copy of a picture's whole address as it was that day, and nothing else of the photo: the lines of `purchaseInvoices`, `purchaseReturns` and `stockCounts`, and `stockAdjustments`. So does a text with a picture's address typed into it. These copies keep no file: when the photo is replaced, its old files go after seven days as above, and the record then shows the stand-in picture.

An order's line keeps both the photo's id and that address. Wherever an order is shown, in the shop, the admin and its emails, `OrderPictures` looks the photo up by the id: the kept address is shown while it is one of the photo's files, and the photo's present address after a Replace. The kept address also stays for a line without an id and for a photo that is gone. An email that has been sent keeps the address it was sent with.

What a photo's own record drops (a version taken off, a picture its new settings leave out, the original of a photo that was refused) goes on the photo's list of kept files, due at once, in the write that drops it. Its deletion is asked for right after. When the queue is away it stays on the list, and `kept-files-sweep` asks again.

The garbage collection saves twenty photos at a time (`COLLECT_TOGETHER`) in one step with their audit line (`media.gc.run`), so a run that stops has a line for all it did; one that finds nothing leaves a line too. It is a dry run, which changes nothing and reports what it would do, until `MEDIA_GC_LIVE` is true.

## Timed jobs

The worker registers these with the queue at every start (`MEDIA_SCHEDULES`); clock times are India time. Each run takes a lease, so one worker copy runs a job at a time however many copies there are ([Queues and the worker](./queues-and-worker.md#recurring-jobs-under-a-lease)).

| Job                    | When             | What it does                                                                                        |
| ---------------------- | ---------------- | --------------------------------------------------------------------------------------------------- |
| `reprocess-stale`      | Every 15 minutes | Queues a reprocess for up to 50 photos per role whose files were made under an earlier role version |
| `zip-sweep`            | Every hour       | Deletes .zip downloads past 24 hours, and cancelled or failed ones                                  |
| `youtube-refresh`      | 00:00            | Refreshes the channel's videos and Shorts and copies their pictures                                 |
| `gc`                   | 03:30            | The garbage collection                                                                              |
| `trash-purge`          | 03:45            | Removes for good what has been in Trash 30 days, up to 500 files a night                            |
| `upload-sweep`         | 03:50            | Removes uploads never finished, and gift card pictures never saved                                  |
| `cut-sweep`            | 03:52            | Deletes swatch cuts nothing uses                                                                    |
| `kept-files-sweep`     | 03:55            | Deletes files kept after a Replace whose 7 days are over                                            |
| `spaces-check`         | 04:15            | The nightly Spaces check, and a new count of the Media folders whose files or size are wrong        |
| `product-videos-check` | Mondays 04:30    | Marks product videos that YouTube stopped playing                                                   |

The same queue also carries jobs of other areas (search, stock alerts, Insights, exchange rates, Page Builder), listed in [Queues and the worker](./queues-and-worker.md).

### The nightly Spaces check

`checkSpaces` lists everything Spaces holds under `media/` and compares it with the records. Both are read in the order of their ids and gone through side by side, 500 records at a time, so neither is held whole however many photos there are. It changes nothing. It reports:

- **Missing pictures:** photos the website uses for which a file it shows is gone, each with where it is used (up to 50 by name). An email picture at the first layout's address, `email/{assetId}/…`, lies outside `media/` and is not counted as gone.
- **Files without a record:** how many, their bytes and a sample of 20 keys.

The result is stored in site settings under `media_nightly_check`, shown on the Media page and read with `GET /admin/media/library/nightly-check`.

### The safety net

Every five minutes one worker copy registers the schedules again and compares MongoDB with the queue (`reconcileMediaJobs`): a record that says work is waiting, while the queue holds no job for it, gets its job again under the same key. A photo or a Replace that a worker took five times without finishing, and a Replace still unfinished an hour after it was asked for, end with `worker_stopped`: a new photo as `failed`, one that was ready before as `ready` with its versions `failed`. From the second take on such a photo has the worker's whole room for photos to itself. Redis can therefore lose everything it holds without a photo being left waiting. [Queues and the worker](./queues-and-worker.md#the-redis-safety-net) gives the detail.

## The storage plan check

Every operation that adds stored data passes one check first (`decideStorage`): within the plan of 250 GiB it goes; past it, an Administrator is asked once per operation, another admin only when Administrators allow it, and otherwise it is refused. A running operation holds its bytes for up to an hour (`storageReservations`), so two admins uploading at once near the plan cannot both pass. A version's size is estimated from the photo's pixels, 0.75 bytes a pixel counted up to 2000 × 2667 px, because the original's file size says little about the sizes made from it. The Media page's storage bar is green under 60% of the plan, yellow from 60% and red from 85%.

## Video

The shop shows YouTube video; it hosts no video of its own.

- **The channel feed.** `refreshYouTubeFeed` reads the channel's newest uploads through `YouTubePort` and stores the 24 newest videos and 12 newest Shorts in site settings (`youtube.feed`). Private and non-embeddable uploads are left out. A failed fetch keeps the previous list and records the error for the settings screen.
- **Our own pictures.** After each refresh `copyYouTubePosters` renders each video's picture to WebP (960 × 540, or 540 × 960 for a Short) at `youtube/{videoId}-{hash8}.webp`. A changed picture gets a new key; keys that fall out of use are deleted and purged.
- **Product videos.** A product's videos are YouTube ids, checked when they are added (`POST /admin/youtube/validate`). The weekly `product-videos-check` asks YouTube about every one: a video that stopped playing gets `unavailableSince`, which hides it on the product page, and one that plays again is cleared. Nothing else of the product is written (`markVideos`).
- **Routes.** `GET /storefront/youtube/rail` (the rail for a placement) and `GET /storefront/youtube/videos` (everything the `/videos` page shows) are public; the admin's settings, status and **Refresh now** are under `/admin/youtube`.

Without `YOUTUBE_API_KEY` the refresh and the check are skipped and say so in the log.

## Jobs on the media queue

| Job               | Key                          | Queued by                                                      |
| ----------------- | ---------------------------- | -------------------------------------------------------------- |
| `process`         | `process-<asset>`            | Finalize                                                       |
| `reprocess`       | `reprocess-<asset>-<reason>` | Reprocess, added versions, a main photo, a role edit           |
| `replace`         | `replace-<asset>`            | Replace, focal point, new file name, bring versions up to date |
| `cut`             | `cut-<asset>`                | Save cut, and a Replace of the cut's photo                     |
| `drop-cut`        | none                         | A value saved without a cut it held                            |
| `zip`             | `zip-<zip>`                  | A folder download                                              |
| `delete-media`    | `delete-media-<its photos>`  | Nothing any more: jobs an older version left in the queue      |
| `delete-objects`  | none                         | Every removal of stored files, as far as nothing names them    |
| `purge`           | none                         | A CDN purge alone                                              |
| `youtube-refresh` | none                         | **Refresh now**                                                |

A keyed job folds a second request into the one waiting or running. A finished job keeps its key for a day, so a request a person can make again (`reprocess`, `replace`, `cut`, `delete-media`) clears a finished or failed job first. Jobs are tried five times with a growing wait; finished ones are kept a day and failed ones a week. The two deletions carry long lists of files, so they leave the queue as soon as they are done, and they are tried fifteen times, for nearly two days, because their records are gone by then.

## Settings

| Setting                                        | Read by     | Meaning                                                                                   |
| ---------------------------------------------- | ----------- | ----------------------------------------------------------------------------------------- |
| `SPACES_KEY`, `SPACES_SECRET`, `SPACES_BUCKET` | API, worker | The bucket and its key. All three or none; the worker does not start without them         |
| `SPACES_REGION`, `SPACES_ENDPOINT`             | API, worker | The region and its endpoint, without the bucket                                           |
| `SPACES_CDN_URL`                               | API, worker | The CDN address, with the bucket. A deployed server needs it, as an `https` address       |
| `MEDIA_WORKER_CONCURRENCY`                     | Worker      | Jobs one worker copy holds at once, 1 to 8 (default 2); photos among them wait for memory |
| `MEDIA_GC_LIVE`                                | Worker      | `true` lets the garbage collection delete                                                 |
| `CLOUDFLARE_ZONE_ID`, `CLOUDFLARE_PURGE_TOKEN` | Worker      | Both or neither; without them purges are logged only                                      |
| `YOUTUBE_API_KEY`                              | API, worker | The YouTube Data API key                                                                  |

## Permissions

| Permission           | Allows                                                                                     |
| -------------------- | ------------------------------------------------------------------------------------------ |
| `attachment.index`   | Browse, details, status, storage, the nightly check, downloads                             |
| `attachment.create`  | Upload, finalize, new folders, the storage check                                           |
| `attachment.edit`    | Rename, move, restore, text and slug, versions, Replace, focal point, visibility of a file |
| `attachment.destroy` | Trash, Delete for good, the library delete, deleting email pictures                        |
| `attachment.share`   | Share links                                                                                |
| `setting.edit`       | Roles and image profiles                                                                   |
| `product.edit`       | Swatch cuts, checking a YouTube link                                                       |
| `review.edit`        | Approving or rejecting a review and its photos                                             |

The [route inventory](../api/route-inventory) lists every route with its permission.

## Extending the pipeline

- **A new size family.** Add the role to `SEEDED_MEDIA_ROLES`; the next start inserts it. Add its key to the profiles that make it, or to `PER_PHOTO_ROLES` when it is made once per photo. Changing a seeded role's fixed fields in code raises its version on the next start, and the stale sweep makes the files again.
- **A new built-in profile.** Add it to `SEEDED_MEDIA_PROFILES` with `builtIn: true`; a start puts back a built-in profile that is missing and never overwrites an edited one.
- **A new job.** Add its type to `MediaJob` in the port, a handler in `media-worker.ts`, and a key in `jobIdFor` when a second request must fold into the first. A timed job is one more line in `MEDIA_SCHEDULES`; it runs under a lease without further code.
- **Another storage provider or image library.** Implement `StoragePort` or `ImageCodecPort` in a new adapter package and change the binding. Core, the API's services and the apps do not change.
- **A new place that uses a photo.** Add the collection and the field that holds the asset id to `MEDIA_OWNER_REGISTRY` (`packages/adapters-db-mongo/src/repositories/media-owner-registry.ts`). `countReferences`, `whereUsed` and `referencedIds` read that list; without the entry, Trash and the garbage collection do not know the photo is in use, and Clean up offers it as not used. An entry also says what **Used on** shows of the record (its name, or only its id for a paper of the office: whoever may open Media need not have the right to open the paper) and whether the shop shows the photo, so that its words are asked for in every language. A paper's field gets an index (`photoKey`), because the list is asked for every page of Media. `test/media-owner-registry.test.ts` reads every model and every contract, and fails on a field with a photo's name that is not in the list.

## Limitations

- A photo can hold an email picture at the first layout's address, `email/{assetId}/…`, inside the permanent folder. It is read from there and never written, changed or deleted by the app: **Clean up › Email pictures** lists such a record and leaves it and its file as they are when it is chosen for deletion, and deletes the others chosen with it. A Replace or a change of web file name writes the photo's email picture under `media/email/`.
- No adapter implements `VideoTranscodePort`. The video fields of an asset (`renditions`, `hlsPlaylistKey`, `durationSeconds`) stay empty, and a video file uploaded to the Media page is stored as a plain file.
- The garbage collection deletes nothing until `MEDIA_GC_LIVE` is set.
- The readiness probe does not check Spaces: an outage shows as failed uploads and failed jobs.
- The storage plan is a constant, `STORAGE_PLAN_BYTES`; a larger plan is a code change.

## Related pages

- [Media page](../admin/media-page.md), [Image profiles](../admin/image-profiles.md) and [Swatch cuts](../admin/swatch-cuts.md): the admin screens.
- [Videos](../admin/videos.md): the YouTube feed and product videos in the admin.
- [Queues and the worker](./queues-and-worker.md): the queues, leases, the safety net and the drain on stop.
- [Sharing and brand](../storefront/sharing-and-brand.md): the link preview, the story card and the Brand Kit strip.
- [Core domain, pricing, and ports](./core-domain-and-ports.md#media-pipeline): the seeded profiles and the rule functions by name.
