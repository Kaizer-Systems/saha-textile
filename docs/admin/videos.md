---
title: Videos
wide: true
description: The shop's YouTube channel feed and the videos on a product, with the Storefront settings that control them, the nightly refresh, the weekly product-video check, the poster copies and what the shop shows.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2026-12-23'
search_keywords: youtube videos shorts channel handle home rail refresh now product videos validate poster thumbnail weekly check no longer on youtube storefront settings
source_of_truth:
    - apps/admin/src/app/features/storefront-setting
    - apps/admin/src/app/shared/ui/youtube-videos-field
    - apps/api/src/media/youtube.service.ts
    - apps/api/src/media/admin-content.controller.ts
    - apps/api/src/media/storefront-media.controller.ts
    - apps/api/src/infra/unavailable-youtube.adapter.ts
    - apps/api/src/worker/media-worker.ts
    - packages/adapters-youtube/src/youtube-data-api.ts
    - packages/adapters-queue-bullmq/src/bullmq-media-queue.ts
    - packages/core-domain/src/ports/youtube.port.ts
    - packages/core-domain/src/media/youtube-feed.ts
    - packages/core-domain/src/media/youtube-posters.ts
    - packages/core-domain/src/media/product-video-check.ts
    - packages/contracts/src/site-settings.ts
    - apps/storefront/src/app/features/page/videos
    - apps/storefront/src/app/data-access/queries/youtube.queries.ts
---

# Videos

The shop shows YouTube videos in two ways. The **channel feed** is the shop's own YouTube channel, read once a night and shown on the home page rail and on the `/videos` page. **Product videos** are up to five videos attached to one product and shown in its gallery. No video file is stored: YouTube plays every video, and the shop keeps only titles, lengths and poster pictures.

This page is for staff who manage the channel settings and product videos, and for developers who work on the YouTube adapter, the worker jobs or the shop's video pages.

## Concepts

| Word           | Meaning                                                                                                                                 |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Channel handle | The channel's public name, starting with `@`. It is resolved once to the channel's uploads playlist.                                    |
| Video, Short   | YouTube's two kinds. A Short is at most three minutes long and plays upright; everything else is a video. YouTube decides, never staff. |
| Feed           | The cached list of the channel's 24 newest videos and 12 newest Shorts, stored in the `youtube.feed` site setting.                      |
| Rail           | The row of the newest videos on the home page.                                                                                          |
| Poster         | The picture shown before a video plays. The shop serves its own copy from its file storage.                                             |

## The channel feed

### Settings

**Store Front › Storefront settings › YouTube** (`/storefront-setting?tab=youtube`) holds the feed's settings. Reading needs `setting.index`; **Save** and **Refresh now** need `setting.edit`.

| Field                              | Rule                                                                                                                                                                           |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Channel**                        | The handle: `@` followed by 3 to 100 letters, digits, dots, hyphens or underscores. Changing it forgets the resolved playlist, so the next refresh looks the channel up again. |
| **Videos on the home rail**        | How many of the newest videos the rail shows. A save accepts 1 to 10.                                                                                                          |
| **Show the rail on the home page** | Off: the home page shows no rail. The `/videos` page is not affected.                                                                                                          |
| **Last refresh**                   | When the feed was last filled, with the number of videos and Shorts it holds, and the last error when a refresh failed.                                                        |
| **Refresh now**                    | Runs the nightly refresh at once, for a video that should show immediately or one that was made private. The list updates in about a minute.                                   |

The settings are stored in the `youtube` site setting. The channel's own page address, used by "See all on YouTube", is built from the handle.

### The nightly refresh

The worker runs the job `youtube-refresh` every night at 00:00 India time, and whenever **Refresh now** queues it. One copy of the worker runs it at a time, under the lease `worker-youtube-refresh`.

1. The handle is resolved to its uploads playlist, unless that is already stored. A handle no channel has ends the run with the error "No YouTube channel has the handle …" and keeps the lists as they were.
2. The 50 newest uploads are read, then their details. Private videos and videos that cannot be embedded are left out.
3. The 24 newest videos and the 12 newest Shorts are stored, newest first, with the time of the refresh.
4. Each video's poster is copied (below).

A refresh that fails leaves the previous lists in place and records the error, so the shop shows slightly old videos instead of none. A full refresh costs two units of the YouTube Data API quota.

### Poster copies

After each refresh the worker downloads every cached video's picture from YouTube, renders it as WebP (960 × 540 for a video, 540 × 960 for a Short) and stores it as `youtube/<video id>-<fingerprint>.webp` with a one-year cache lifetime. The fingerprint is taken from the picture, so a changed picture gets a different address and a cached old copy is never shown in its place; an unchanged picture keeps its file. Files that are not used any more, because the picture changed or the video left the list, are queued for deletion and a CDN purge. A picture that cannot be fetched keeps its previous copy, or falls back to YouTube's own address.

The API builds each poster's address from the stored key and its own bucket, so a database copied to another environment shows that environment's files.

### On the shop

| Place          | Shows                                                                                                                                                                     |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Home page rail | The newest videos, as many as the setting says, when the rail is switched on for the home page. The Page Builder's videos section reads the same rail.                    |
| `/videos`      | A **Videos** and **Shorts** switch. Videos: one large player with the newest video and the next four beside it. `?tab=shorts` opens on Shorts and `?v=<id>` on one video. |
| Footer         | The YouTube icon links to the channel.                                                                                                                                    |

The shop reads only the API's cache and never calls YouTube for a shopper. Only posters load with the page; the player loads from `youtube-nocookie.com` when a shopper presses play. With nothing cached, `/videos` says so and asks search engines not to index it. The page describes its featured video to search engines as a `VideoObject`.

## Product videos

A product carries up to five videos, long videos and Shorts together, each once, in the order staff set. They are added on the product form's **Images** tab under **Product videos (YouTube)**; see [Products](./products.md#videos).

### The check on adding

`POST /admin/youtube/validate` (`product.edit`) takes whatever was pasted: a `watch?v=`, `youtu.be`, `/shorts/`, `/embed/` or `/live/` address, or a bare 11-character id. It answers with the video's id, title, picture, kind, length and publish time. The form adds only a video that passed this check, so an unchecked video is never saved.

| Answer                    | Meaning                                                 |
| ------------------------- | ------------------------------------------------------- |
| `422 not_a_youtube_video` | The text is not a YouTube address or id                 |
| `404 video_not_found`     | No public video that can be embedded has that id        |
| `503`                     | The API has no YouTube key, so videos cannot be checked |

### The weekly check

Every Monday at 04:30 India time the worker job `product-videos-check` asks YouTube about every video on every product, 50 at a time. A video YouTube does not play any more (made private, deleted, or embedding switched off) is stamped with the day it was found. The shop then leaves it out of the product page, and the form shows it with the badge `No longer on YouTube`. A video that plays again loses the stamp and returns. Only products whose stamps changed are saved.

### On the product page

Product videos are tiled after the photos in the gallery. A video opens a wide popup player; a Short opens an upright one that steps through the product's Shorts.

## API

| Method | Path                         | Permission      | What it does                                                  |
| ------ | ---------------------------- | --------------- | ------------------------------------------------------------- |
| `POST` | `/admin/youtube/validate`    | `product.edit`  | Checks a pasted link or id and returns the video              |
| `GET`  | `/admin/youtube/settings`    | `setting.index` | The channel, the rail count and where the rail shows          |
| `PUT`  | `/admin/youtube/settings`    | `setting.edit`  | Saves them                                                    |
| `GET`  | `/admin/youtube/status`      | `setting.index` | When the feed was last filled, its counts and its last error  |
| `POST` | `/admin/youtube/refresh`     | `setting.edit`  | Queues the refresh; answers `202`                             |
| `GET`  | `/storefront/youtube/rail`   | Public          | The rail for `?placement=home`; empty when it is switched off |
| `GET`  | `/storefront/youtube/videos` | Public          | The cached videos and Shorts, and the channel's address       |

The shapes are `YouTubeSettings`, `YouTubeSettingsUpdate`, `YouTubeFeedCache`, `YouTubeFeedStatus`, `YouTubeVideoSummary` and `ProductVideo` in `packages/contracts/src/site-settings.ts`.

## The YouTube adapter

`YouTubePort` in core-domain is the only way the code reaches YouTube. `YouTubeDataApi` in `packages/adapters-youtube` implements it against the YouTube Data API v3 and is bound when the server setting `YOUTUBE_API_KEY` is present. The key stays on the server and never appears in a logged address or an error.

- Without the key the API binds an adapter that answers every call `503`, the worker skips both jobs with a warning, and the shop keeps showing whatever the feed holds.
- The Data API has no field that says a video is a Short. A video of three minutes or less is a Short when `youtube.com/shorts/<id>` answers `200`; when that cannot be asked, a player taller than it is wide is a Short.

The worker, its queue and the other timed jobs are on [Queues and the worker](../backend/queues-and-worker.md); how posters and photos are stored is on [Media pipeline](../backend/media-pipeline.md).

## Limitations

- The **Videos on the home rail** box accepts up to 24, the number of videos the feed holds, but a save with more than 10 is refused by the API and the page reports that the YouTube settings were not saved.
- The rail has one placement, the home page.
