---
title: Styles, dark mode and fonts
description: How the storefront's global stylesheet is built and ordered, how the theme's dark mode loads only when it is switched on, and how every text font is served from the apps' own addresses.
status: implemented
audience: [beginner, frontend, operations]
last_verified: '2027-01-02'
source_of_truth:
    - apps/storefront/src/styles.css
    - apps/storefront/src/scss/app.scss
    - apps/storefront/src/scss/dark.scss
    - apps/storefront/src/app/core/brand/theme-mode.ts
    - apps/storefront/service-worker.vite.ts
    - apps/storefront/src/server/critical-css.ts
    - apps/storefront/src/server/plugins/critical-css.ts
    - apps/storefront/src/server/expect-link.ts
    - apps/storefront/src/server/plugins/expect-link.ts
    - apps/storefront/src/app/layout/layout.html
    - apps/storefront/vite.config.ts
    - apps/storefront/index.html
    - apps/admin/src/styles.scss
    - scripts/self-host-fonts.mjs
    - scripts/font-fallback-metrics.mjs
    - apps/storefront/src/font-fallbacks.css
    - apps/storefront/src/app/layout/header/widgets/language/language.scss
    - apps/storefront/src/scss/components/_gallery-before-start.scss
    - apps/storefront/src/app/features/shop/product-detail/product-gallery/product-gallery.ts
    - scripts/split-icon-font.mjs
    - apps/storefront/public/assets/css/remixicon-shop.css
    - apps/storefront/public/assets/css/remixicon.css
    - apps/admin/public/assets/scss/vendor/remixicon/remixicon.scss
    - apps/storefront/src/icon-font.spec.ts
    - scripts/build-fallback-pages.mjs
    - docker/production/nginx/edge.conf.template
---

# Styles, dark mode and fonts

The storefront keeps its template theme's look. Its styles reach the browser as one global stylesheet linked from `index.html`, plus Angular's component styles. The theme's dark mode and every text font are files of their own, so a page downloads them only when it needs them.

## The global stylesheet

`src/styles.css` is linked from `index.html`, so the server-rendered page is styled before it first paints. Importing it from `main.ts` instead would let the dev server add it from JavaScript, and the page would paint unstyled first. Its imports run in this order, and the order matters:

| Order | File                                   | What it holds                                                                       |
| ----- | -------------------------------------- | ----------------------------------------------------------------------------------- |
| 1     | `src/fonts.css`                        | The `@font-face` rules for the self-hosted text fonts                               |
| 2     | `src/font-fallbacks.css`               | The measured Public Sans fallback (see Fonts)                                       |
| 3     | `bootstrap/dist/css/bootstrap.min.css` | Bootstrap 5                                                                         |
| 4     | `@damjantonkli/ngx-toastr/toastr`      | Toast messages                                                                      |
| 5     | `swiper/swiper-bundle.css`             | Swiper's core rules plus arrows, dots and zoom, for the full-screen product gallery |
| 6     | `src/scss/app.gen.css`                 | The theme, compiled from `src/scss/app.scss`                                        |
| 7     | `src/scss/theme-color.css`             | The shop's theme colour, which overrides the theme's default                        |

`swiper-bundle.css` already contains every rule in `swiper/css`, so the core file is not imported separately.

### Compiling the theme

The Analog dev server cannot resolve the theme's relative SCSS imports, so dart-sass compiles them. `pnpm --filter @saha-textile/storefront styles` writes two files:

- `src/scss/app.gen.css` from `src/scss/app.scss`: the theme in light colours.
- `public/assets/css/theme-dark.gen.css`: the dark mode's colour changes, described below. Sass first compiles `src/scss/dark.scss` to `src/scss/dark-copy.gen.css`, then `scripts/build-dark-theme.mjs` reduces it.

The script runs before `dev`, `build` and `lint`. A running dev server does not recompile SCSS, so run `styles` after changing a theme file. `styles:watch` recompiles only the light theme; run `styles` once more to refresh the dark file. Both outputs are generated and ignored by git. The admin works the same way with its own `styles` script.

## Critical CSS

The theme stylesheet is about 1 MB (100 KB compressed). Linked normally it blocks the first paint until it has downloaded, which on a phone is about 4 s of the home page's first paint. The shop therefore inlines the CSS a page's first paint needs and loads the full stylesheets without blocking, as Google's guidance on critical CSS describes.

- **What works it out.** Beasties (the successor of Google's Critters, used by Angular and Nuxt) reads a page's own HTML and keeps the rules its elements need, media queries included, so one answer serves phones and computers.
- **When.** Working it out takes about 5 s on this stylesheet, so it never runs on a shopper's request. A page with no answer yet is sent as drawn; a worker thread then works out its critical CSS, and later visits get it. After five minutes with nothing to work out the thread ends and gives its memory back (`WORKER_QUIET_MS`); the next page with something new starts another. An answer lasts as long as the build: its key holds the stylesheets' hashed names, and content the answer has not seen is handled by the shape check below.
- **Shared by every copy.** With `SHOP_SERVER_TOKEN` set, the answers live in the API's store instead of each copy's memory: a copy uses a stored answer at once, and one copy at a time works an answer out for all of them. Without it, each copy keeps its own, as below. See [Page server under load](./page-server-under-load.md#critical-css-shared-by-every-copy).
- **Warmed at every start.** The answers a copy holds in memory are its own, so each copy warms them right after it starts (`src/server/plugins/critical-css.ts`). A second and a half after starting it reads its own sitemap (retrying for two minutes while the API starts), then opens, in process through Nitro's `localFetch` and 0.2 s apart, every language's Home in light and dark mode, waits up to a minute for those answers, then opens up to 16 category pages and 40 product pages per language spread over the sitemap (`warmPaths`, `WARM_COLLECTIONS`, `WARM_PRODUCTS`). When the sitemap is an index of several files, it reads the first and up to three others spread over the index (`warmSitemapFiles`). Opening a page is cheap; only a page with a new shape costs a Beasties run. A copy that never gets its sitemap writes one warning and leaves the pages to their first visits; `ST_CRITICAL_CSS_WARM=off` switches the warm-up off. Without the warm-up, the first visitor after a release or restart would get Home without its critical CSS, which on a very slow line is a first paint of about 14 s instead of 1.4 s.
- **Pages that arrive mid-run wait and join the next run together.** Each run reads every sample of its answer, so one run per new page would make the work grow with the square of the samples. A page with a new shape that arrives while its answer is being worked out waits, unless that run or another waiting page already holds everything on it, and all waiting pages join the next run at once, up to `MAX_SAMPLES` (16). The whole warm-up takes a few minutes of one core per copy, off the request path.
- **A visitor's page goes first.** The worker gets one run at a time from a list kept beside it, and a run a visitor waits for goes before the warm-up's. The warm-up's own requests carry the `x-st-warm-up` header (`WARM_HEADER`); a page without it is a visitor's, and a visitor's page that a planned warm-up run already holds moves that run ahead. A visitor's page therefore waits for the run in progress at most, never for the warm-up's backlog (a saree page's run with 16 samples takes about 35 s on a laptop, Home's about 8 s, and both take several times longer while the machine is busy). `e2e/critical-css.spec.ts` gives Home up to three minutes after a start for that reason.
- **One answer for every page of a type.** Every product page shares one answer, and so does every category page, so an answer must hold the rules of whatever those pages draw. Each answer keeps the shape of the pages it was made from: every tag, class and attribute name on them (`pageShape`; ids and values are left out, as they differ from product to product). A page whose shape adds nothing new gets the answer (`covers`). A page with something new, such as the first fabric-by-the-metre product after a sari, is sent as drawn with its blocking stylesheets (so nothing on it moves), and its body joins the answer's samples; the answer is then worked out again from all the samples in one document (`samplesDocument`), so its rules stay in the stylesheets' own order and the cascade is exactly theirs. At most `MAX_SAMPLES` (16) shapes join one answer; a page beyond them keeps its blocking stylesheets (`x-st-critical: uncovered`). A handful of shapes covers a catalogue, so the work grows with templates, not with products.
- **Fonts.** The first paint must draw text in the room it will finally take, or the header moves when the fonts apply (a layout shift). So the inlined block declares the faces whose file the page already preloads (`index.html` preloads Public Sans' English letters and the shop's icons) and the measured Public Sans fallback below; every other face (বাংলা, italic, the subset with the ₹ sign) is left to the full stylesheets, so the critical CSS never starts a font download of its own (`preloadedFontsOnly`). Two details: Beasties 0.5.4 drops a selector made of one bare attribute test, such as the icon font's `[class^='ri-']`, so `allowRules` keeps the shop's three such selectors (a unit test lists them); and the inlined icon-font address resolves to the same file `index.html` preloads.
- **Two bracketed pseudo-classes.** Beasties 0.5.4 strips pseudo-classes before matching with a greedy pattern that runs from the first bracket to the last, so a selector with two of them becomes another selector and is usually dropped. The product gallery's rule that shows only the first photo before the carousel starts, `.product-left-box:not(.st-gallery-started) .product-main-1 .owl-item:not(.cloned) ~ .owl-item`, would be dropped this way: phones would paint every photo one under another and the buy box would jump when the full stylesheet arrived. `allowRules` therefore keeps every selector with two or more bracketed pseudo-classes (about 29 short rules, mostly Bootstrap's input groups and buttons). The options are `BEASTIES_OPTIONS` in `src/server/critical-css.ts`.
- **Which pages.** Pages are grouped by type and language: Home, category pages (`/{lang}/collections/…`) and product pages (`/{lang}/product/{slug}`), each in English and বাংলা (`PAGE_TYPES`). The key also holds the stylesheets the page links and the page's Page Builder section outline, so a new build, dark mode (which links its own stylesheet) or another layout never reuses an answer made for something else.
- **What the first paint never shows.** A page's sample leaves out the cart's 150 confetti pieces (`sampleBody`). They sit inside a wrapper that stays hidden until a free-shipping celebration, long after the full stylesheets have loaded; their rules and keyframes would be about a fifth of every answer. The wrapper stays in the sample, so the rule that hides it is kept.
- **Shoppers' pages go first.** On Linux the worker thread lowers its own priority to the lowest there is (`WORKER_NICENESS`, 19), so a copy's page draws get the CPU first and the runs use the time left over. The warm-up also opens its next page only while no shopper's page is being drawn or waiting in the page queue (it looks again every `WARM_QUIET_MS`, 250 ms); a busy copy's shoppers start the runs their own pages need, visitor runs first. Linux gives each thread its own priority, so only the worker is affected; on other systems the call would lower the whole process, so it is skipped there. See [Page server under load](./page-server-under-load.md#after-a-crowd).
- **How the page changes.** A `<style data-st-critical>` block goes before the first stylesheet, and each local stylesheet becomes `media="print"` switched to `all` once it has loaded, with a `<noscript>` link for browsers without JavaScript. The shop's CSP allows both.
- **Seeing it.** The page answer carries `x-st-critical: pending`, `inlined` or `uncovered`. `ST_CRITICAL_CSS=off` turns it off.

`ST_BUILD_DIR=<folder> pnpm build` builds the shop into that folder instead of `dist/`, so a build can be measured beside a running shop without replacing the files it serves.

## The header draws once, whole

A page reaches a phone in pieces, and Chrome draws what it has read so far. The header sits about 133–180 KB into the page (its menu holds every category for the flyouts), so without a hold Chrome draws it in several steps on a slow phone: the centred menu widens item by item and the icons on the right push in, moving the whole header sideways while the page loads (a layout shift of about 0.008, measured with Chrome slowed four times on a 400 KB/s line).

`index.html` therefore asks Chrome to hold the first paint until the tag after the header has been read: `<link rel="expect" href="#page-content" blocking="render">`, where `page-content` is the layout's `router-outlet` (`layout/layout.html`). Three details:

- **The tag after the header, not the header.** Chrome lifts the hold when the named element's opening tag is read, not its end, so naming the header would lift it at once.
- **The page's own address.** The shop's `<base href="/">` turns a bare `#page-content` into the home page's address, and Chrome ignores an expect link that points at another page. A server plugin writes each page's own path and query in front of it (`src/server/expect-link.ts`, `src/server/plugins/expect-link.ts`), on pages answered with 200. Other answers keep the bare link, which Chrome ignores.
- **What it costs.** On the same slowed phone the main content (Largest Contentful Paint) appears at the same moment with and without the hold; the first paint comes 0.3–0.7 s later, because it is the whole header instead of a partial one. On a fast connection nothing changes. Browsers without `rel="expect"` ignore it, and a page without the tag stops waiting at its end.

`e2e/header-and-fonts.spec.ts` checks that nothing moves on a বাংলা page while it loads.

**The header keeps its room.** Past 150 px of scroll, on a screen wider than 400 px, the header's bar is fixed to the top of the screen, outside the page's flow. While it is, the header holds the height it had before (`room` in `layout/header/minimal-header`), so everything under it stays in place and a button on a form stays under the finger that presses it. The same spec measures it on desktop and phone.

## The icon font

The theme's icons are Remix Icon 4.9.1, one font of about 3,200 icons (189 KB as WOFF2), while the shop's templates use about a hundred. A preload of the whole font at high priority would compete with the page's first picture on a phone, so the font is split by `unicode-range`, the technique Google Fonts uses for large fonts: the same family is declared twice, each declaration covering different characters, and a browser downloads a file only when the page shows one of its characters.

- `remixicon-shop.woff` holds the icons the shop names (templates, code and demo data) and the code points the theme's own styles draw: 126 icons, about 11 KB. `index.html` preloads it, so icons never reflow text.
- Every other icon is declared from the vendor's own `remixicon.woff2`, unchanged, for the other characters only, so a page fetches it only if it ever shows one of them. Every icon of the font stays available.
- The small file is the family's default face (no `unicode-range`), declared first, and the vendor font follows with its range: a browser tries the later face first for the characters it covers, so each icon comes from exactly one file. Icons are drawn from CSS `content`, not page text, so a `unicode-range` on the small face would make Beasties judge it unused and leave it out of the critical CSS; the header icons would then draw in a fallback on the first paint and the header would move when the stylesheets arrive. This order avoids that.
- `index.html` links `public/assets/css/remixicon-shop.css`, which is the vendor's `remixicon.css` with only its `@font-face` replaced; every icon rule is the vendor's, byte for byte. The vendor stylesheet stays in the repository as the source, and the service worker does not precache it.

`node scripts/split-icon-font.mjs` writes the WOFF, the stylesheet and the preload's `?v=` version. It needs HarfBuzz's `hb-subset` (`brew install harfbuzz`), cuts the subset from the vendor's `remixicon.woff` (unpacked with Node's zlib) and packs it as WOFF 1.0 the same way. Run it after adding an icon to a template: `src/icon-font.spec.ts` fails until then, and also checks that the stylesheet matches the vendor file, that every icon belongs to exactly one file and that `index.html` preloads the right address. `e2e/critical-css.spec.ts` checks that Home fetches only the small file and that every icon on it draws.

### Version, files and licence

The shop and the admin use the same Remix Icon version, taken from the `remixicon` package on npm and served from each app's own address:

| App   | Stylesheet                                                                 | Font files                                                        |
| ----- | -------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Shop  | `public/assets/css/remixicon.css` (source of `remixicon-shop.css`)         | `public/assets/fonts/remixicon/remixicon.woff2`, `remixicon.woff` |
| Admin | `public/assets/scss/vendor/remixicon/remixicon.scss` (in the global sheet) | `public/assets/fonts/remixicon/remixicon.woff2`, `remixicon.woff` |

Each stylesheet is the package's `remixicon.css` with only its `@font-face` changed: it names the two formats browsers load, WOFF2 and then WOFF, at the app's path. The package's other formats (EOT, TTF, SVG) and its glyph, LESS and symbol files are not kept, since no supported browser loads them. The admin's copy stays exactly as the package writes it apart from that rule (Prettier skips `scss/vendor/`); the shop's copy is formatted by Prettier.

To move to a newer version: `npm pack remixicon@<version>` in an empty folder, replace both stylesheets (keeping each app's `@font-face`) and both font files in both apps, check that every `ri-` name the apps use (templates, code, demo data, `{{ icon }}-line` / `-fill` pairs) is in that version's stylesheet, check that the code points the theme's styles name directly (`content: '\ea4e'` and the like) draw the same icon, then run `node scripts/split-icon-font.mjs`. The font file's `?t=` stamp changes with each version, so browsers and the CDN fetch the new file.

Remix Icon 4.9 and later are published under the Remix Icon License v1.0: free for use in websites and apps, with no notice required on the pages; the icons may not be used as a logo or brand mark, or sold as an icon pack. The licence notice stays in each stylesheet's header comment.

## The language menu's flags

The page-language menu shows a flag beside each language (`languageFlag` in core: `us` for English, `in` for every other language). The theme draws `.iti-flag` from intl-tel-input's country sprite on cdnjs, which is 5,630 px wide and 161 KB at double density, too heavy for two 20 px flags. The language widget's own stylesheet points those two at `public/assets/images/flags/us.svg` and `in.svg` (2 to 7 KB, drawn to the flags' official proportions); the theme's box, shadow and grey backing are unchanged. Any other flag code draws from the sprite, and the phone-number field on the sign-in pages keeps it, since it lists every country. `e2e/languages.spec.ts` checks that Home requests no sprite.

## Heading levels and heading classes

Screen readers and search engines read a page's headings as an outline, and Lighthouse fails a page whose headings skip a level. The theme chooses heading tags for their look, so the shop uses the right tag for each level and gives the look through a heading class (`h3`–`h6`), or uses plain text where the line is not a heading. The table lists where the tag and the class differ.

| Where                                                                             | Tag and class                                                       |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Home hero: the small line above a heading                                         | `div.h6`                                                            |
| Product card name                                                                 | `h3.h6` (`h4.h6` under the product page's "Trending Products" `h3`) |
| Product card price and stock line                                                 | `div.h5`, `div.h6`                                                  |
| Blog card date and title                                                          | `p.h6`, `h3.h5`                                                     |
| Category page: children's names and counts                                        | `h2.h4`, `p.h6`                                                     |
| Category page: "Sort By"                                                          | `p.h5`                                                              |
| Product page: price, "Please hurry! Only 4 left", the sticky bar's name and price | `p.h3`, `p.h6`, `p.h5`                                              |
| Product options: "Attributes", each option's label, add-on and bundle headings    | `h2.h4`                                                             |
| Product options: a bundle part's name, the order summary, the measurements title  | `h3.h6`, `h3.h5`                                                    |
| Product page: "Product Information", "Delivery Details"                           | `h2.h4`                                                             |
| Product page: "Review this product", "Have doubts…?"                              | `h3.h4`                                                             |
| Product page: rating counts, star rows, review dates, the Q and A labels          | `div.h5`, `div.h6`                                                  |
| Product page: a question                                                          | `h4.h6`                                                             |
| Phone menu: "Menu"                                                                | `h2.h5`                                                             |
| Footer column titles                                                              | `h3.h4`                                                             |
| Footer contact labels and values                                                  | `p.h6`, `p.h5`                                                      |
| Footer "Stay connected" and copyright                                             | `div.h6`                                                            |
| Newsletter subtitle; cookie box text                                              | `p.h5` (`p.h4`)                                                     |

Text that is not a heading is a `p`, or a `div` where the theme styles `p` in that area (`.home-detail p`, `.product-box .product-detail p { display: none }`, `.sub-footer p`), so no theme rule reaches it. Where a class rule and a theme rule weigh the same and the theme's should win (the hero's `.ls-expanded` letter spacing and its `margin-right: -12px`), the theme's rule comes after the heading rules. An `h1` or `h2` that takes a smaller look drops the theme's capitalising of `h1`/`h2`.

The look comes from the heading classes `.h3`–`.h6` (Bootstrap's names). `scss/components/_heading-classes.scss` builds them the way Bootstrap's own Sass does, with `@extend`, so a class gets every theme rule written for its tag, in every context: `.home-detail h6` also styles `.home-detail .h6`, and the Bengali line height and the dark colours follow. It is imported at the top level of `app.scss` and of `dark.scss` (after `shop-dark.scss`), so the dark copy and the shop's own `html.dark` rules get the classes too. Bootstrap's compiled CSS gives `.h1`–`.h6` only its own sizes, which is why the theme's look has to be extended here. Component styles are compiled on their own, so a component rule that names a tag (the card name's two-line rule) names the class instead. The classes add about 34 KB to the theme stylesheet before compression and nothing to the critical CSS of a page that does not use them. A section that needs a heading level that differs from its look uses the tag for the level and the class for the look.

Home's hero dots have a 24 px tap area each (WCAG 2.5.8): the dot is drawn in the middle of its button, two tap areas may not overlap, so the dots sit 24 px apart, and the row sits 7.5 px lower so each dot stays where the design puts it.

## The product page's photo gallery

The gallery (main photo carousel and thumbnail strip) is drawn by the server too, so hydration keeps the same picture: the buy box does not jump and the main photo is found before the scripts run. Owl cannot measure on the server, so it writes every slide and the loop's copies at no width; `scss/components/_gallery-before-start.scss` lays that HTML out as the started carousels do (only the first real slide, as a full-width block so the photo's width and height attributes keep its box before the file arrives; three thumbnails, each (strip − 20 px) / 3 wide, with owl's own 10 px margin), until `ProductGallery` adds `.st-gallery-started` once every slide carries a pixel width. The first photo is preloaded from the head, as Home's first picture is. The thumbnail strip draws the small `card` files: the product-page answer carries them with each gallery photo (`GALLERY_FRAME_ROLES`); a photo sent without them falls back to the gallery's own smallest size. The slider library's arrow buttons hold no words (`shared/data/owl-carousel.ts`), so their accessible names ("Previous Slide", "Next Slide") are the only text they carry.

## Content pictures in place of CSS backgrounds

The theme's `bg-size` pattern sets a picture as an element's `background-image`. A CSS background cannot load lazily or choose a size, so the shop does not use it for content pictures. Home's blog rail (`features/themes/widgets/blog`) therefore draws each card as an `<img>` with the post's `srcset`, `sizes` for one, two or three cards per row, `loading="lazy"` and `decoding="async"`, placed in the theme's own ratio box (the link's `:before`) with Bootstrap utilities (`position-relative` on the link; `position-absolute top-0 start-0 object-fit-cover` on the picture). The theme already sizes `.blog-image img` to the box, so the card keeps its hover zoom and the link keeps its name. Any other `bg-size` content picture takes the same treatment; decorative theme shapes stay backgrounds.

## Dark mode

The theme builds dark mode by compiling the whole theme a second time with dark variables, with every rule under `.dark`. Loaded as it is, that copy repeats every size, spacing and font rule, and because `.dark x` outranks `x` it undoes the shop's own layout work wherever that differs from the original theme (logo sizes, the hero's padding, the footer's logo plate).

So `scripts/build-dark-theme.mjs` keeps only what dark mode is meant to change. It walks the dark copy rule by rule, matches each rule to the light rule with the same selector in the same media query (the n-th occurrence to the n-th, because the theme repeats some selectors), and keeps a declaration only when:

- its value differs from the light value, and
- it is a colour property: `color`, backgrounds, border colours, shadows, `fill`, `stroke`, outline colour or a custom property.

Border and outline shorthands are rewritten to their colour longhand (`border: 1px solid #333` becomes `border-color: #333`), so dark mode can never add a border width the light theme does not have. Keyframes, font faces and the theme's random demo confetti are dropped. The script prints what it kept and how many non-colour declarations it left out. The result is about 1,170 declarations, about 110 KB raw and 12 KB compressed, instead of a 1 MB copy.

Light and dark pages therefore have identical layout: dark mode changes colours only.

### The shop colour as text

The shop colour (`--theme-color`, `#417394`) reads well on white but not on the dark theme's charcoal. The dark build therefore gives every light rule that colours text or an icon with `var(--theme-color)` a dark twin using `--theme-text-on-dark`, defined on `html.dark` as `color-mix(in srgb, var(--theme-color) 55%, #ffffff)`, which is about 6.6 : 1. The tint is worked out from the colour, so it follows any Brand Kit colour. Two kinds of rule keep the true colour: text over photographs (`home-contain`, `banner-contain`) and blue text on its own white background. Buttons and other filled areas always keep the true colour; white text on it already passes.

### Named colours

The shop's own screens use named colours instead of typed values, so they work in both modes:

| Name                                          | Light                           | Dark                            | Used for                                                                 |
| --------------------------------------------- | ------------------------------- | ------------------------------- | ------------------------------------------------------------------------ |
| `--st-surface`                                | `#ffffff`                       | `#1d1d22`                       | Cards, tables, the search box                                            |
| `--st-surface-soft`, `--st-surface-subtle`    | `#f8f8f8`, `#fafafa`            | `#1d1d22`                       | Pills, table heads, form panels                                          |
| `--st-surface-hover`                          | `#f5f5f5`                       | `#33373a`                       | Hover rows                                                               |
| `--st-text`, `--st-text-body`                 | `#222222`, `#4a5568`            | `#ffffff`, `#dddddd`            | Headings and body text                                                   |
| `--st-text-muted` … `--st-text-faint-2`       | `#666666` … `#999999`           | `#b8b8b8` … `#a8a8a8`           | Helper and secondary text                                                |
| `--st-border` and variants                    | `#eeeeee` …                     | white at 12–30 %                | Borders and lines                                                        |
| `--st-success`, `--st-warning`, `--st-danger` | `#237032`, `#e8590c`, `#e03131` | `#51cf66`, `#ff922b`, `#ff6b6b` | Stock and status text                                                    |
| `--st-accent-text`                            | `var(--theme-color)`            | `var(--theme-text-on-dark)`     | The shop colour as text in the shop's own components                     |
| `--st-text-unavailable`                       | `#6b6b6b`                       | `#a8a8a8`                       | Words on an option that can't be chosen                                  |
| `--st-danger-text`                            | `#d32f2f`                       | `#ff8a80`                       | Red words such as "Out of Stock"                                         |
| `--st-danger-on-tint`                         | `#c62828`                       | `#ff8a80`                       | Red words on a pale red tint: the "% off" label, the "Out of Stock" chip |
| `--st-warning-text`                           | `#b54708`                       | the dark amber mix              | Amber words on a pale amber tint, such as "Only 2 left"                  |

Light values live in `scss/utils/_shop-colours.scss` (part of the light theme) and dark values in `scss/shop-dark.scss`, which `dark.scss` imports, so they load only in dark mode. `shop-dark.scss` also holds the few dark colours the theme itself lacks: Bootstrap tables, form labels, status pills, stock chips, the gallery arrows, the words of every popup (`.theme-modal`), the greys of the cookie settings popup and of Account › Notifications, Bootstrap's grey helper, green success and red error words, select boxes, and hero text that keeps its light colours. Every rule in it is a colour.

### Contrast in both modes

Every visible piece of text on the shop reaches WCAG AA (4.5 : 1) in both modes. The theme colours below carry that:

- The red buttons (`btn-animation`, the sign-in tabs, the account buttons): `#c62828` in light mode, `#d32f2f` in dark.
- Badges: dark text `#1d1d22` on the yellow "New" and "Featured" labels; `#c62828` for "Sale", the menu "New" label and the cart count.
- Order and refund statuses darker in light mode, lighter in dark mode.
- Grey hint text `#666` and `#6b6b6b`; the Facebook button `#166fe5`.
- The phone's bottom bar labels (Category, Search, My Wish, Cart): full white over the shop blue, 5.1 : 1.
- The product page's out-of-stock option row: `--st-text-unavailable` (5.3 : 1) for its name and `--st-danger-text` (4.98 : 1) for its "Out of Stock" label. In dark mode the grey is the shop's dark grey `#a8a8a8` (5.9 : 1) and the red is `#ff8a80`.
- The product page: the "% off" label and the "Out of Stock" chip use `--st-danger-on-tint` (4.8–5.0 : 1 on their tints, 5.1 in dark mode); "Only 2 left" uses `--st-warning-text` (4.7 : 1); a set's piece count uses `--st-text-muted` (5.7 : 1); a sold-out option keeps its name in `--st-text-unavailable` at full strength while its box, the line across it and a picture stay faint (5.0 : 1, 7.1 in dark mode); and in dark mode the chosen option's words stay white on the shop blue (5.1 : 1). The dark buttons' white words (`html.dark .btn-animation`, `!important`) also reach options drawn as shop buttons, so the dark sold-out rule is `!important` too.

`e2e/dark-mode.spec.ts` checks it (see [Quality and Definition of Done](../frontend/quality-and-definition-of-done.md)).

### Buttons reached with the Tab key

A button reached with the Tab key wears the ring the product options wear, 2 px in `--st-accent-text` and 2 px away from it, so it shows on dark surfaces too; the mouse never shows it (`components/_button.scss`). It keeps its fill and its words. Bootstrap draws such a button in its `hover` colours, and a kind that names none loses its fill: Buy now stood in white words on a white page. So `btn bg-theme`, `btn-theme-outline` and `st-measure-btn` repeat their colours in a `:focus-visible:not(:hover)` rule, and a new filled kind does the same. The saving button of the product's sheets (`st-sheet-save`) lost its fill under the cursor too, so its rule covers both. `src/scss/button-focus.spec.ts` reads the compiled rules; `e2e/dark-mode.spec.ts` reaches Buy now and the sign-in button with the real Tab key in both modes.

### How the mode is chosen

- **When it applies.** `ThemeModeStore` (`core/brand/theme-mode.ts`), created by `App`, decides the mode: the shopper's choice from the `st_theme` cookie, or, without a choice, `general.mode` in `site-config.json` (the site mode). When the Brand Kit's **Show the light/dark switch in the shop** is off, the cookie is ignored and everyone gets the site mode. `applyThemeMode`, run by the store whenever the mode changes, adds the `dark` class to `<html>` and appends a stylesheet link with the id `theme-dark` that loads `theme-dark.gen.css` when the mode is `dark`, and removes both otherwise.
- **No flash.** The function also runs during server rendering, so a dark page arrives with the stylesheet already linked. In the browser it finds the server's link by its id and does not add a second one.
- **No cost in light mode.** Light pages never request the file, so search engines and Lighthouse see the same page as without it. The service worker stores no files, so light-mode shoppers do not download it in the background either; the list of files its build marker is made from (`injectManifest.globIgnores` in `service-worker.vite.ts`) leaves it out.
- **Scoping.** `dark.scss` imports the base variables inside `.dark`, so the theme's default `--theme-color` lands under `.dark` and never overrides `theme-color.css`.

The admin has its own dark mode, built the same colour-only way from its own theme rules; see [Admin styles and dark mode](../admin/styles-and-dark-mode.md).

### The light/dark switch

`app-mode` (`layout/header/widgets/mode`) is a moon/sun button in the top bar, after Language and Currency, at every width. When the top bar is turned off it sits in the menu panel's heading instead. The icon shows the mode a press gives, and its translated hover name says "Switch to dark" or "Switch to light". The Brand Kit's `modeSwitch` setting (on by default) shows or hides it.

Pressing it calls `ThemeModeStore.toggle()`, which writes `st_theme=dark|light`:

| Cookie consent     | `st_theme` is kept                             |
| ------------------ | ---------------------------------------------- |
| Functional allowed | One year                                       |
| Functional refused | Until the browser closes (a visit-only cookie) |

A later refusal shortens an existing `st_theme` to the visit instead of deleting it (`VISIT_ONLY_WHEN_REFUSED` in `cookie-catalogue.ts`), so the switch never undoes itself on the next page. Cookie settings list it under Functional.

The server reads the cookie from the request, so the page arrives in the chosen mode with no flash. Because pages differ by this cookie, a cache placed in front of the storefront's HTML must vary on it or skip pages that carry it. The edge Nginx keeps a page drawn for a visitor who is not signed in for 60 seconds, and its cache key holds the address, the colour mode (`st_theme`: `light` or `dark`) and the currency cookie; a signed-in shopper's pages and the Page Builder's preview skip the cache.

### Dark pictures

In dark mode, `ThemeModeStore.pick(light, dark)` returns the Brand Kit's dark picture where one is set:

| Place                       | Light mode                        | Dark mode, dark picture set |
| --------------------------- | --------------------------------- | --------------------------- |
| Header (wide screens)       | Logo                              | Dark logo                   |
| Header (phones)             | Seal                              | Dark seal                   |
| Footer                      | Logo on a white plate             | Dark logo, no plate         |
| Newsletter and event popups | Logo                              | Dark logo                   |
| Browser tab icon            | Follows the browser's own setting | Dark icon                   |

Where no dark picture is set, the light one stays. With no shopper choice and a light site mode, the tab icon keeps following the browser's light or dark setting (`applyBrandHead` in `core/brand/brand-head.ts`).

## Fonts

Every text font is served from the app's own address. No page contacts Google Fonts, so a page never waits for a connection to a second host before it can draw, and visitors' addresses are not sent to a third party.

| App             | Families                                                                           | Files                          | Rules                                          |
| --------------- | ---------------------------------------------------------------------------------- | ------------------------------ | ---------------------------------------------- |
| Storefront      | Public Sans (100–900, upright and italic), Noto Sans Bengali (400, 600), Russo One | `public/assets/fonts/text/`    | `src/fonts.css`, first import of `styles.css`  |
| Admin           | Public Sans, Noto Sans Bengali                                                     | `public/assets/fonts/text/`    | `src/fonts.css`, first import of `styles.scss` |
| Release Console | Chakra Petch, IBM Plex Sans, IBM Plex Sans Condensed, IBM Plex Mono                | `public/fonts/`                | `src/fonts.css`, first import of `kit.css`     |
| Fallback pages  | The fonts the storefront's and admin's built stylesheets ask for                   | copied to `/__fallback/fonts/` | the copied stylesheet                          |

Each `@font-face` rule names one language subset through `unicode-range`. A browser downloads a file only when the page shows a character in that range in that family and style, so the Bengali files load only on pages with Bengali text, and Russo One loads only where something uses it. Public Sans is a variable font: one file per subset and style covers all nine weights.

The storefront and the admin preload `public-sans-normal-100-900-latin.woff2`, the face every page draws first, so text does not reflow when the font arrives.

The storefront's বাংলা pages also preload Noto Sans Bengali's বাংলা letters (`noto-sans-bengali-normal-400-600-bengali.woff2`, listed in `core/i18n/locale-fonts.ts`). Those two faces use `font-display: optional` instead of `swap`. When the file is ready at the first paint, the page draws in it. When it is not, the page keeps the device's বাংলা font until the next page, which finds the file in the cache, so no word moves. The language switcher is a plain link, so every বাংলা page starts fresh with the preload. The admin changes language without reloading and preloads nothing, so its Bengali faces keep `swap`. `self-host-fonts.mjs` writes these values.

### The measured fallback (storefront)

Until Public Sans has arrived, a browser draws text in the next font of the stack, and a plain fallback is wider or narrower and sits higher or lower, so the text moves when Public Sans swaps in. The storefront's stack is `'Public Sans', 'Public Sans Fallback', 'Noto Sans Bengali', sans-serif`. `Public Sans Fallback` (`src/font-fallbacks.css`, imported right after `fonts.css`) is the Arial every computer has, scaled with `size-adjust` to Public Sans' average letter width and given Public Sans' ascent, descent and line gap with `ascent-override`, `descent-override` and `line-gap-override`. This is what Next.js (`next/font`) and Nuxt (fontaine) generate. There are four faces (regular and bold, upright and italic, each over the matching Arial face), for Latin letters only, so বাংলা text still goes on to Noto Sans Bengali. Safari applies `size-adjust` but not the three overrides, so there only the widths match.

`node scripts/font-fallback-metrics.mjs` writes the file. It measures the shop's own Public Sans files and the installed Arial in Chrome, the way the browser reads them: average width per character over a sample of the shop's kind of English, ascent, descent and line gap. Size-adjust is Public Sans' average width divided by Arial's; each override is Public Sans' metric divided by size-adjust (Capsize's formulas). Run it on a Mac after taking a newer Public Sans release with `self-host-fonts.mjs`, and commit the result. `e2e/critical-css.spec.ts` loads Home with Public Sans blocked and again with it, and checks that every text box keeps its height and the words keep their total width within 3%.

### Updating the fonts

`node scripts/self-host-fonts.mjs` (or `node scripts/self-host-fonts.mjs storefront` for one app) asks Google Fonts for the same stylesheet a current Chrome receives. It saves every WOFF2 file with a readable name (`<family>-<style>-<weights>-<subset>.woff2`), saves each family's SIL Open Font License beside the files, and rewrites the app's `fonts.css`. The families and weights each app needs are listed at the top of the script. Run it only to add a family or weight, or to take a newer release, and commit the fonts, the licences and `fonts.css` together. `fonts.css` is generated and is never edited by hand.

### Fallback pages

The "back in a moment" pages that Nginx shows when an app is down copy that app's built stylesheet (`scripts/build-fallback-pages.mjs`). A read whose try never reached a copy is asked once more before the page shows, and a cached page past its minute is never served in place of it. Because `/assets/` belongs to the app that is down, the script copies every font file the stylesheet asks for into the fallback folder and points the stylesheet at `/__fallback/fonts/`.

### Content Security Policy

`font-src` and `style-src` in `docker/production/nginx/edge.conf.template` do not allow the Google Fonts hosts. A page that links Google Fonts is blocked in production.

## The display font

The theme's `.text-russo` class sets Russo One, a squared display face with one weight and Latin and Cyrillic letters only (no Bengali). Only the reset stylesheet (`scss/base/_reset.scss`) defines the class, and no template uses it, so the font file is never downloaded.
