---
title: Image profiles
wide: true
description: The profiles that tell the image worker what to make — shape, sizes per family, quality, smallest photo, fills, upload limit and types — how they are added, edited, switched off and deleted, and why an edit never changes a picture already made.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2026-12-31'
source_of_truth:
    - packages/contracts/src/media.ts
    - packages/core-domain/src/media/profiles.ts
    - packages/core-domain/src/media/profile-rules.ts
    - packages/core-domain/src/media/version-plan.ts
    - packages/adapters-db-mongo/src/repositories/media-profile.repository.ts
    - packages/adapters-db-mongo/src/migrations/media-versions.ts
    - apps/api/src/media/media-profiles.service.ts
    - apps/api/src/media/admin-media-profiles.controller.ts
    - apps/admin/src/app/features/setting/image-profiles
---

# Image profiles

An image profile tells the image worker what to make from a photo: its shape (or the photo's own), the sizes of each size family, the quality, the smallest photo it wants, the fills it offers when a photo's shape differs, the largest upload and the picture types it accepts. A photo holds one **version** per profile and fill, written once; see [Image profiles and versions](../backend/core-domain-and-ports.md#image-profiles-and-versions) for how versions are made. Profiles are kept on **Settings › Image profiles** (`/setting/image-profiles`).

## The list (`/setting/image-profiles`)

Built-in profiles come first, then the rest by name. Each row shows the name (a built-in one carries the **Built in** chip), the shape with a small box drawn at that shape, the sizes made across every family (`80 – 2000 px` for Product 3:4, whose image swatches start at 80 px), the smallest photo (`1600 px short side`, `2560 px wide` or —), the fills as a list in the reader's language, the upload limit, how many photos hold a version of it, a **Status** switch and the actions.

- **Status** switches a profile on or off at once (`PUT /admin/media/profiles/:key` with `{ enabled, expectedUpdatedAt }`). It is one choice, so it is taken on a list read earlier too. Off hides it from uploads and pickers; versions already made keep working.
- **Edit** opens the form.
- **Delete**: a built-in profile shows a lock instead (hover: “Built in, cannot be deleted”). A profile that photos use asks to **Turn it off** instead of deleting. An unused one asks once, then goes.

Changing anything needs `setting.edit`; seeing the list needs `attachment.index`. The menu entry sits under Settings and is found by the admin search.

## The form (`/setting/image-profiles/create`, `/setting/image-profiles/edit/:key`)

| Field                | What it does                                                                                                                                                                                       |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Name                 | Shown in upload, picker and reprocess lists. A built-in profile keeps its name, so every screen and language names it the same (its translation `profile_name_<key>`).                             |
| Shape                | Width : height, or **Keep the photo's own shape** (logos, banners).                                                                                                                                |
| Sizes made           | One row of size chips per size family (thumbnail, card, gallery, zoom, swatches… for Product 3:4); a profile added here has one row of its own. 16–8192 px, at most 12 per row; never enlarged.    |
| Formats and quality  | The website's format is shown (WebP; PNG for icons). Emails and link previews get JPEG by themselves. The worker does not produce AVIF. Quality empty keeps each family's own (80–86).             |
| Smallest photo       | px wide or on the short side, and **Warn only** or **Refuse**; empty for no limit.                                                                                                                 |
| Fills offered        | White padding, Blurred fill, Colour bars, Crop (focal point); icon profiles offer White background and Brand colour. Each card shows the fill at the profile's shape. Stretching is never offered. |
| Max upload           | 1–100 MB. Release step `0021-media-upload-100-mb` sets seeded profiles stored with a 25 MB limit to 100 MB; a limit an admin chose, and profiles an admin made, stay.                              |
| Accepted image types | Every type the worker reads (JPEG, PNG, WebP, AVIF, GIF, TIFF, SVG, JPEG XL, JPEG 2000, BMP, ICO, PSD); HEIC is turned into a JPEG in the browser. Changing the list keeps the profile's version.  |
| Status               | On or off.                                                                                                                                                                                         |

A new profile's key is made from its name (`Saree 2:3` → `saree_2x3`, a number added when taken) and never changes. A change to its shape, sizes or quality raises the profile's `version`; versions record the version they were made under, so such an edit applies to versions made afterwards and no live picture changes. Other changes (name, fills offered, smallest photo, largest upload, accepted types, on or off) are saved without raising it, so **Bring older versions up to date** does not count photos for them. Reprocess remakes older versions on purpose.

The form names the copy it was filled from (`expectedUpdatedAt`, `null` for a built-in profile nobody has saved yet). A form filled before somebody else saved the profile is refused (`409 stale_revision`): it says "Someone else saved this first. Reload to see their changes." and keeps what was typed.

## Rules the API keeps

`applyProfileUpdate`, `newProfile` and `profileDeleteRefusal` in `profile-rules.ts` refuse, with these codes (each has its own sentence on the form or as a toast):

| Code                  | When                                                   |
| --------------------- | ------------------------------------------------------ |
| `built_in_name`       | A built-in profile's name is changed.                  |
| `built_in`            | A built-in profile is deleted.                         |
| `in_use`              | A profile photos use is deleted.                       |
| `keep_shape_fills`    | A profile that keeps the photo's shape is given fills. |
| `fill_for_icons_only` | Brand colour on a profile that is not an icon profile. |
| `too_large`           | An upload limit over 100 MB.                           |
| `unknown_family`      | Sizes for a family the profile does not make.          |

Each add, edit and delete is audited (`media.profile.create`, `.update`, `.delete`, entity type `mediaProfile`). The built-in profiles are put back at every API start through the start-up task registry (task `media-image-profiles`), which gives the same result when two copies start together. Release migration `0002-media-profile-sizes` gives profiles stored without sizes their family sizes and “each family's own” quality.

## The product-card sizes

The card family (shop cards and the product page's thumbnail strip) has 200, 400, 600, 700 and 960 px. The 600 px size serves phones: a two-up card is shown 126–185 px wide, so at 2.6–3× a phone needs about 500–560 px and would otherwise take the 700 px file. Release step `0006-media-card-600` gives built-in profiles stored with exactly 200, 400, 700 and 960 px the 600 px size and a higher version, so **Bring older versions up to date** adds 600 px files to photos that lack them; card sizes an admin changed, and profiles an admin made, are left as they are. The step matches the stored list exactly with `$eq`: on a free-form field Mongoose turns a bare array into `$in`, which would also match an admin's own sizes. The shop's card `sizes` attribute is set to match (`product-box-horizontal.ts`).

The Image V2 swatch family (`swatch_image_v2`) has 120, 240 and 360 px, so the tile stays sharp on 3× phones. Release step `0012-media-swatch-v2-360` gives built-in profiles stored with exactly 120 and 240 px the 360 px size and a higher version, the same way. The built-in **Swatch cut 1:1** profile (`swatch_1x1`) holds only the two square swatch families: it is the version every swatch cut is made under (see [Swatch cuts](./swatch-cuts.md)).

## Tests

Rule tests in `core-domain/test/media-profile-rules.test.ts`, contract tests in `contracts/test/media-versions.test.ts`, API tests in `apps/api/test/media-profiles.test.ts`, the store and migrations on the test database in `adapters-db-mongo/test/media-profiles.persistence.test.ts`, the two screens in `image-profiles.spec.ts` and `image-profile-form.spec.ts`, and the real screens in `e2e/image-profiles.admin.spec.ts` (list, built-in form, add → edit → switch off → delete, a refused setting).
