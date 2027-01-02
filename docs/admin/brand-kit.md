---
title: Brand Kit
wide: true
description: The Settings › Brand Kit screen, what each field stores, how the admin's own logos and theme colour work, and how the values reach the API and the shop.
status: implemented
audience: [beginner, frontend, backend]
last_verified: '2027-01-02'
source_of_truth:
    - apps/admin/src/app/features/setting/brand-kit
    - apps/admin/src/app/features/setting/brand-kit/brand-loaders
    - packages/core-domain/src/media/loader-file.ts
    - apps/admin/src/app/shared/ui/image-upload
    - apps/admin/src/app/core/brand/theme-color.ts
    - apps/admin/public/assets/scss/utils/_theme-color.scss
    - packages/contracts/src/site-settings.ts
    - apps/api/src/media/brand.service.ts
    - apps/api/src/media/app-link-check.ts
    - apps/api/src/media/admin-content.controller.ts
---

# Brand Kit

Settings › Brand Kit (`/setting/brand`) holds everything that names and draws the shop: its name, logos, browser icons, link preview picture, social profiles, app store links, colours and loading animations. It is one stored value, `brand` in site settings, validated by `BrandSettings` in `packages/contracts/src/site-settings.ts`. Pictures go through the media pipeline, so another shop built from this code uploads its own after deployment.

Reading needs `setting.index`; saving needs `setting.edit`. The routes are `GET` and `PUT /admin/settings/brand`, `POST /admin/settings/brand/app-link` and `POST /admin/settings/brand/loader-files`. `GET` returns `BrandKitView`: the stored value, `loaderUrls`, the CDN address of each loader file for the previews, and `updatedAt`, when the kit was last saved. The page saves the kit whole, so **Save** stays off until the stored kit has been read. A picture that can't be loaded keeps its place in the kit and shows the library's placeholder.

## Logo sets

A logo set has four pictures and a browser icon choice:

| Field             | Shown as                        | Use                                                             |
| ----------------- | ------------------------------- | --------------------------------------------------------------- |
| `logoAssetId`     | Computer logo                   | The wide logo with the shop's name, for headers and footers     |
| `logoDarkAssetId` | Computer logo, dark             | Optional; used on dark backgrounds instead of a white band      |
| `sealAssetId`     | Phone logo                      | The small square logo, for phones and the collapsed admin menu  |
| `sealDarkAssetId` | Phone logo, dark                | Optional dark version                                           |
| `sealAsFavicon`   | Also use it as the browser icon | On by default. Off shows a Browser icon slot (`faviconAssetId`) |

Each slot takes one picture. The uploader's `oneOnly` mode hides the add button while a picture is set, so it has to be removed before another is chosen. Dark slots preview on a dark tile (`tone="dark"`). Logo slots use the `logo_keep_shape` image profile, which keeps a clear background, and the browser icon uses `browser_icon_1x1`. The kit stores the version each picture shows in `imageVersions`, keyed by photo id; with none stored, the shop's own pick is used.

**The admin uses its own logos** (`adminOwnLogos`) shows a second set for the admin, for a shop whose admin carries another company's brand. Each empty slot in the admin set falls back to the shop's picture; the API resolves the fallback, so the admin reads one finished set.

## Sharing and profiles

- **Link preview picture** (`shareImageAssetId`): the picture chat apps show for pages without their own. It is made at 1200 × 630 with a 12% white margin. With none set, the computer logo is used the same way. See [Sharing and brand](../storefront/sharing-and-brand.md).
- **Social profiles** (`socials`): Facebook, Instagram, X, Pinterest, LinkedIn and Threads addresses. This is the only place they are stored. The X box under Storefront settings › Sharing reads and writes the same value, and YouTube comes from the YouTube setting.
- **App store links** (`apps.android`, `apps.ios`): Google Play and App Store addresses. Validate asks Google Play, or Apple's lookup service, whether the app exists and shows its name. Only store hosts are contacted. A changed link must be validated before Save is accepted. The shop shows a store's badge only when its link is saved.
- **Show the light/dark switch in the shop** (`modeSwitch`, on by default): shoppers can switch the shop between light and dark from the top bar. Off, every shopper sees the site mode.
- **Browser bar colour** (`themeColor`): the shop's `theme-color` and web manifest colour.

## Loading animations

**Loading animations** (`loaders`) holds up to 24 loaders. Each is a light file and a dark file, both required, plus a name, an **Active** switch, the screens it plays on and a **Default** switch.

| Field       | Rule                                                                                          |
| ----------- | --------------------------------------------------------------------------------------------- |
| `lightKey`  | An SVG or WebP file on the CDN under `brand/loaders/`, named by a hash of its content         |
| `darkKey`   | The same, for dark mode                                                                       |
| `active`    | Off keeps the loader in the Brand Kit and shows it nowhere                                    |
| `screens`   | Any of **Currency change**, **Page change**, **Account pages**, **Cart page**                 |
| `isDefault` | Plays on every screen no active loader has chosen. At most one loader, and only an active one |

A screen belongs to only one active loader at a time. The schema rejects a second active loader that takes the same screen (`loader_screen_taken`), a repeated id (`loader_id_twice`), a default that is not active (`loader_default_inactive`) and two defaults (`loader_default_twice`).

`POST /admin/settings/brand/loader-files` takes `{ type, data }`, with `type` set to `image/svg+xml` or `image/webp` and `data` a base64 file of up to 300 KB. The API checks the file with `checkLoaderFile`. An SVG is rebuilt from an allowlist, which removes scripts and outside links; a WebP is kept byte for byte. The file is stored with a one-year immutable cache header and the call returns its `key` and `url`. A refused file returns a `400` with one of `loader_file_too_big`, `loader_file_not_svg` or `loader_file_not_webp`.

`GET /storefront/brand` lists only the active loaders (`id`, `light`, `dark`, `screens`, `isDefault`). With none, the shop shows its small spinner.

## Admin theme colour

**Admin theme colour** (`adminThemeColor`) is the one colour every admin screen is drawn in, the sidebar included. `applyThemeColor()` in `core/brand/theme-color.ts` sets the CSS variable `--theme-color` on the page root and, in the same step, `--theme-deep`, the darker shade of it that carries white words (the fill of the toasts). The shade is worked out from the colour each time and never stored. The function also keeps the colour in the browser, so the next start paints in it without a flash of the default.

Picking a colour previews it at once. Leaving the page without saving puts the saved colour back.

Styles never type the theme's hex value. They read the variable through the helpers in `public/assets/scss/utils/_theme-color.scss`:

| Helper            | Gives                                                          |
| ----------------- | -------------------------------------------------------------- |
| `tc($c)`          | `var(--theme-color)`                                           |
| `tc-alpha($c, n)` | The theme colour at `n` percent, through `color-mix()`         |
| `tc-shade($c, n)` | The theme colour `n` points lighter or darker, keeping its hue |

Charts read the colour at run time through `themeColor()`.

## Saving

Save sends the whole value, so it stays off until the kit is read; when the reading failed, reload the page. A logo whose picture can't be read keeps a placeholder tile, and its picture, until someone takes it off. The API refuses any picture that has no ready logo or browser icon version (`not_a_brand_image`; the notice asks to choose the picture again), drops stored versions of pictures the kit does not point at, then stores the value together with its audit line (`settings.brand.update`). Each API copy keeps the shop's view of the kit in memory: the save bumps the change record `brand`, and every copy builds its view again on its next read. A changed computer logo redraws the logo strip on existing product link previews in the background. Every screen reading `['brand']` reloads after a save.

A save goes through only from the kit the page was filled from: it names that kit's `updatedAt` (`expectedUpdatedAt`, null before the first save), and an older one is refused with "Someone else saved this first. Reload to see their changes."; what was typed stays. A save under Storefront settings that changes the X account changes the kit, so it counts as a newer one. The answer carries the new `updatedAt`, which the page's next save names.

## Limitations

- An API copy that misses the change signal serves the earlier Brand Kit for up to 60 seconds (`BRAND_MAX_AGE_MS`).
- The shop's own theme colour is set in the shop theme, not here.
