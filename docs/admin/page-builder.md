---
title: Page Builder
wide: true
description: Store Front › Page Builder arranges the shop's pages from layouts stored as data — page types, sections, pieces, append-only revisions and a schedule — drawn by the shop's server with section kinds shipped ahead of time. Home is the registered page type.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2026-12-31'
source_of_truth:
    - packages/contracts/src/page-builder.ts
    - packages/core-domain/src/page-builder/registry.ts
    - packages/core-domain/src/page-builder/schedule.ts
    - packages/core-domain/src/page-builder/checks.ts
    - packages/core-domain/src/page-builder/todays-home.ts
    - packages/core-domain/src/ports/page-layout.repository.ts
    - packages/adapters-db-mongo/src/models/page-layout.model.ts
    - packages/adapters-db-mongo/src/repositories/page-layout.repository.ts
    - packages/adapters-db-mongo/src/migrations/todays-home-page.ts
    - apps/api/src/page-builder/page-builder.service.ts
    - apps/api/src/page-builder/page-row-notes.ts
    - apps/api/src/page-builder/page-builder.controller.ts
---

# Page Builder

The Page Builder arranges the shop's pages. Each page shows one layout at a time; another layout can be scheduled to take over and hand back. A layout is a list of sections (a banner arrangement, promo banners, a product row, and so on); a banner section is made of pieces, and each piece holds up to 10 pictures, which make it a slider when there is more than one.

Layouts are data, never stored HTML. The shop's server draws a page from its live layout with section kinds shipped ahead of time in a normal release, so a layout change or a Go Live needs no build or deploy.

## The model

| Part        | What it is                                                                                                                                                                                    | Where                                                 |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Page type   | A kind of page the builder may arrange, registered in code: its slots, the section types each slot takes, where its one main heading comes from, and its budget. Home is the registered type. | `PageTypeKey` in contracts, `pageTypeRules()` in core |
| Page        | A page type and a target (Home has one target, the whole page) with its schedule                                                                                                              | `builderPages`                                        |
| Layout      | One arrangement of a page, named for admins only, pointing at its draft and last live revision                                                                                                | `pageLayouts`                                         |
| Revision    | A saved state of a layout that never changes once written: its sections, pieces and pictures                                                                                                  | `pageLayoutRevisions`                                 |
| Saved block | A section kept on its own, copied or linked into layouts                                                                                                                                      | `savedBlocks`                                         |

Every setting is a choice or a bounded number (spacing steps, widths, alignment, backgrounds, 3–15 seconds a slide), so the server knows every box's size before it draws. Links are shop paths or https addresses; words are drawn as text.

## The schedule

The schedule is data on the page, read on every request: `liveEntry()` picks the entry showing now, and when entries overlap the later start wins, so a switch with an end hands back to what showed before it by itself. An end is a moment; one set for 11:59 pm counts through that minute, to midnight (`endMoment` in `packages/core-domain/src/days/days.ts`, the same rule as for sales, coupons and delivery prices). `nextSwitchAt()` names the next moment the page may change, which is where its cache ends. `layoutStatus()` gives each layout card its status: live, scheduled, ended or draft.

## Go Live checks

`layoutProblems()` lists what holds a revision's Go Live, each with the section, piece and picture so the builder can open it:

- at least one shown section, and only section types the page's slot takes;
- every word written in every language the shop shows (or the languages a section is limited to): section titles, alt text unless the picture is decorative, and a heading, subheading or button text written in one language must be written in all;
- every picture ready in the version it stores;
- one shape per piece, within 5%, so slides never move the page;
- a phone picture when Main's art carries its own words.

Go Live adds the words-over-pictures check, the link check and the speed budget to this list (see [Go Live](#go-live)).

## Storage

`MongoPageLayoutRepository` writes revisions append-only, numbered per layout. A draft save names the draft the editor started from; a save over a newer draft (another admin, another tab) writes nothing, and the API answers `409 layout_moved_on` with who saved and when. Go Live writes the schedule entry, marks the revision and moves the layout's pointer in one transaction, and joins the one its caller has open. Pruning keeps the last 20 Go Live revisions of each layout, drafts from the last 30 days, and anything a schedule or a layout points at.

Each revision and saved block lists every photo it shows (`assetIds`), so Media counts them as uses and never deletes a picture a draft, scheduled or live layout needs.

Saving a draft, a Go Live and a saved block also hold each category and product tag that their product rows name (`claims` on the category or tag). One that is being deleted at that moment is either refused, because the page names it, or gone before the page is saved.

## Today's home page

Release step `0005-page-builder-todays-home` makes a layout named "Today's home page" (id `lay_home_today`) from the live home banners and the fixed home sections, in the order the shop shows them when the step runs, and puts it on Home's schedule. The step runs once: a database that holds the layout is left as it is. In the layout the hero's words are darker brand words and the two promos carry darker words on a soft light backing, the lightest change that makes every line readable on computer and phone. The banner records stay as they are. The shop draws its fixed home page until a switch made with Go Live or Put back is showing (see [The shop](#the-shop)).

## Admin screens

Store Front › Page Builder is the first item under Store Front (`/page-builder`, `theme_option.index`).

- **The list** shows the registered pages. Home is Ready, with the layout showing now, how many layouts it has and the next switch. Ten further pages (About, collection, product, blog list, blog post, Videos, Contact, FAQ, Offers and events) are listed without a builder: each row says how the page is drawn, what the builder would arrange there and what registering it needs. A note names the pages never arranged here.
- **Page Builder › Home** (`/page-builder/home`) shows what shoppers see and when (the live layout, each switch to come, and the hand-back), the page's address, and the page's layouts as cards: an outline picture drawn from the layout's sections, its status (Live, Scheduled, Draft, Ended), when, and Duplicate.
- **New layout** asks for a name only admins see and where to start: blank, or a copy of one of the page's layouts with its sections and pictures.
- **Coming up, across every page**, under the list, names every switch still ahead on every page, soonest first: a layout showing now with an end still to come, and each one still to start (`GET /admin/page-builder/coming-up`).
- **Page settings** (`/page-builder/home/settings`) hold the page's own search title, search description, main heading (shown above the sections, or for search engines and screen readers only) and share picture (the Link preview profile). They belong to the page, not to a layout, so a seasonal layout never changes how the page reads in search results. One Language switch changes the three word fields; a save needs all three in every language the shop shows, and a refusal lists each missing language and field (`400 page_settings_incomplete`). Settings that somebody else saved since the page was opened are not written over: the save is refused (`409 stale_revision`). Below the form, how a search result would read in the language shown: about 60 characters of the title and 160 of the description, cut at a word with "…". Page Builder › Home shows each language's to-dos and links here. The shop's Home uses them whichever page is drawn, the fixed one included, and falls back to its own words for a language without them.
- **The builder** (`/page-builder/home/layouts/:id`, Edit on a layout card) has three panes, which become tabs on a phone. The outline lists the sections in order: drag a row (on a touch screen after a short hold), use Move up and Move down in its ⋮ menu, or press Space on it, move it with ↑ ↓ and press Space again (Esc puts it back), each step read out to screen readers. The eye hides a section (a hidden section is not in the shop's HTML); the ⋮ menu also has Duplicate, Save as block and Delete (with an Undo toast). **Add section** offers only the sections this page allows, each with its outline picture and a line on what it is for, then the saved blocks, as a copy or linked. The settings pane has Content and Look: a banner section's arrangement and what phones held upright do with its side pictures, each piece's pictures from the Media picker (Banner keep shape, up to 10, in slide order; two or more make the piece a slider with its own seconds, controls and end), and each picture's words, alt text, link (a shop path or an https address), word spot (9), word colour and backing, decorative, and when it shows. Look is a few fixed steps: space above and below, width, alignment, background, which screens show the section, when it shows and which languages. Every change saves within a second over the revision it started from; a save that fails says "Not saved, retrying", keeps the changes in the tab and tries again, and a save over a newer revision says who saved it. ⌘/Ctrl + Z and ⌘/Ctrl + Shift + Z undo and redo every change. One admin edits a layout at a time: the builder takes the lock on opening and keeps it with a heartbeat every 30 seconds; another admin can look while it is held, and a closed laptop frees it within 2 minutes.
- **Saved blocks**: any section saved on its own (`/admin/page-builder/blocks`). A copy is an ordinary section; a linked section draws its block's current content, so a change to the block reaches every layout linked to it at that layout's next Go Live. A change names the copy of the block it was made from, and one made from an older copy is refused (`409 stale_revision`). A block a layout links to cannot be deleted (`409 block_in_use`).
- **Go Live…** (top bar of the builder) saves first, then opens the checks: one line saying what will change on the shop with "Compare" behind it; each shop language, either "everything is filled" or a red list with "Go to it" for each missing field (the page's search settings open Page settings); pictures and phone pictures; the summary line; design notes; linked blocks with every layout they reach; the speed budget table; search engines and access. Then when it goes live (now, or at an India time) and when it ends (when another layout goes live, or at an India time, then back to a layout that has been live), with a sentence saying what the shop will do and when. Both times are picked in the calendar: from now on, the end after the start, no further ahead than your planning horizon. The button stays off while anything holds it; the footer says how many and that the draft is saved. With only pictures still being made in the way, it asks: Wait, or "Go Live when it is ready". An admin without `page_builder.go_live` sees the same checks and "Ask for review" with an optional note.
- **History** (the clock button) lists this session's changes, newest first (repeated edits of one section show once; undo goes back through them), and the layout's saved versions with who saved each, when it went live and which one shows. Look opens a saved version on the shop in a new tab; Bring back makes it the draft again as a new revision, and Undo puts back what was there.
- **Home's schedule** shows Go Lives waiting for pictures too. Those who may go live cancel a switch still to come or a waiting Go Live, put back the layout that showed before, and switch safe mode (super admins only; a warning line says who switched it on and when). Each asks first with the admin's usual confirmation. A layout someone asked to review carries a "Review asked" chip.
- **The bell and the worklist** list each draft waiting for review and each Go Live waiting for its pictures (for those who may go live on that page; the person who asked sees them under "Asked by me"), and each live or scheduled layout the nightly check found something to fix in; each opens the layout.
- **Roles** shows the permission as "Page Builder · Go Live and schedule".

The outline picture (`app-pb-thumb`) and the card text around it are the only styles of their own (`pages/_page-builder.scss`); colours come from the Media screens' tokens, which carry their dark values.

## Preview

The builder never puts a pass in an address. It asks the API for a one-time code (`POST /admin/page-builder/layouts/:id/preview-code`, a minute); the shop's server swaps it once for a session (`POST /storefront/preview/exchange`, an hour) and keeps the session in a cookie limited to `/__preview`; the draft is drawn by the shop's own code from `GET /storefront/preview/layout` (never cached, `noindex`). Only hashes of codes and sessions are stored, on the layout's record; a used, expired or unknown code or session answers a plain 404, which no page may frame. The address is `/{locale}/__preview/{pageType}` (the language is the shop's own prefix). The shop's server middleware (`apps/storefront/src/server/middleware/preview.ts`) swaps the code, sets `st_preview` (HttpOnly, Secure, SameSite=None, limited to that language's `/__preview` path, an hour) and sends the browser to the address without the code; every preview answer carries `noindex`, `no-store`, `no-referrer` and `frame-ancestors` for the admin's origin (`ADMIN_ORIGIN` from `server/admin-origin.ts`: a deployment without a valid origin frames nothing, a local run without one allows the local admin on port 4300). The page (`PagePreview`) fetches the draft on the server only and draws it with the shop's own sections. In the builder the middle pane shows that page at six sizes (phone, phone on its side, tablet, tablet on its side, computer, large screen), scaled to fit and never enlarged, and loads again with a fresh code after every save.

The bundle builder uses the same exchange: `POST /admin/page-builder/bundles/:productId/preview-code` (`product.edit`) gives a one-time code, and the shop draws the set alone at `/__preview/bundle`. A bundle has no layout record, so its code's hash is stored as its own row in `previewCodes` (target `bundle:<productId>`, who asked, expiry, used at). The exchange uses it once with one conditional write, so it works whichever API copy the shop's server reaches, and two exchanges of the same code at once leave one session. A TTL index on `expiresAt` removes each row once its minute is over.

Choosing works both ways. Inside the frame each section carries its id (`data-pb-id`, preview only; the shop's own pages never have it). A click in a section chooses it in the outline, and a link or form inside the frame does nothing, so the frame never leaves the preview. The section chosen in the builder gets an outline in the frame and scrolls into view. Messages carry section ids only and are checked three ways on each side: the sending window (the frame, or the window that frames the preview), its origin (the shop's `siteUrl`, or the admin's origin handed to the page by its server), and the shape (`PreviewShopMessage` and `PreviewAdminMessage` in contracts; the admin's copies are checked against them in `preview-messages.spec.ts`).

## The shop

`GET /storefront/pages/:type/layout?locale=` answers the revision the schedule shows now, for one language. Until a switch someone made with Go Live or Put back is showing, the answer is empty and Home draws its fixed page, which is also the fallback and the super admin's safe mode; "Today's home page", put on the schedule by the release step, does not count until then. The `storefront.pageBuilder` setting switches a page on by hand (the shop's end-to-end tests use it). The answer's `refreshAt` is the next switch, so the change shows at its start.

With the switch on, Home draws `app-page-layout`: the first section at once, with the page's one early picture; every later section in its own `@defer (hydrate on viewport)` block. A piece with two or more pictures is the builder's slider: the browser's scroll-snap moves it, every picture is in the page once, and one control pill sits inside the picture with pause first, previous, a bar per picture and next (no arrows on phones; compact in the corner on short screens). It turns by itself only when the visitor has not asked for less motion, and stops while hovered or focused.

**Product rows.** Every source is drawn with the same row and cards:

| Products from                                | Cards come from                      | Which products                                                                                |
| -------------------------------------------- | ------------------------------------ | --------------------------------------------------------------------------------------------- |
| New arrivals, Bestsellers, On sale, Featured | `GET /catalog/home`, shared by pages | the home page's own rows                                                                      |
| A category                                   | the layout answer (`products`)       | live products shown on the shop, filed in the category or anywhere under it, newest first     |
| A tag                                        | the layout answer (`products`)       | live products shown on the shop that carry the tag, newest first                              |
| Products I choose                            | the layout answer (`products`)       | the products named, in the order they were given; one that is not on the shop now is left out |

`PageBuilderService.withRowCards` reads the cards of the last three kinds with `CatalogPublicService.rowCards`, in the page's language, so the shop asks once for the whole page and its server draws the rows. The preview of a draft goes the same way. A row by tag comes with its products only: the answer never names the tag, which is for staff. With **Leave out sold-out products** on, a row by category or tag looks through the newest 96 products, so it may show fewer cards than it asks for. The four shared rows leave their sold-out products out in the shop's own row (`pb-product-row.ts`), from the home page's 12 newest cards of that kind, so they may be shorter too. A row that can't be read is logged and left out while the rest of the page is answered.

**Nothing to show.** A product row, the videos, the blog posts and what the shopper viewed are not drawn while they have nothing in them, and neither is the space above and below them. One rule does it for every kind (`scss/components/_render-near-screen.scss`): a section component that has nothing to show draws no element, and a frame that holds only such a component has no space. A frame whose code is still on its way keeps its place, and so does a row that is still waiting for its products or posts. The empty frame stays in the page with no height, because the row of what the shopper viewed asks for its products when its frame comes near the screen. `empty-section.spec.ts` asks the rule of every kind.

The layout answer to the builder carries `rowNotes` (`PageRowNotes`, `rowNoteFor` in the admin): one note for each visible product row of the saved draft with something to say. They only show; they never hold Go Live and are not counted in the number to fix.

- **The outline** says beneath the row's name why the shop does not draw it: nothing is chosen for it, what it names does not exist any more, there are no orders to pick bestsellers from, it has no product to show, or all of it is sold out while **Leave out sold-out products** is on. A row that is drawn but names something missing says how many.
- **The settings** say it for each one, under the IDs: nothing has that ID (deleted, or typed wrong), or the product or category is off the shop. A product off the shop is left out of the row; a category off the shop still gives its products that are on it.

A note belongs to the saved draft, so a row whose source, IDs or sold-out switch was just changed has none until the change is saved. A tag that a layout's row uses can't be deleted ([Tags](./catalogue-setup.md#tags)). A category or product can be deleted, or taken off the shop, while a row names it: then these notes say so.

## API

| Method   | Route                                               | Access                                       |
| -------- | --------------------------------------------------- | -------------------------------------------- |
| `GET`    | `/admin/page-builder/pages`                         | `theme_option.index`                         |
| `GET`    | `/admin/page-builder/pages/:type`                   | `theme_option.index`                         |
| `POST`   | `/admin/page-builder/pages/:type/layouts`           | draft code (below)                           |
| `GET`    | `/admin/page-builder/layouts/:id`                   | `theme_option.index`                         |
| `PUT`    | `/admin/page-builder/layouts/:id/draft`             | draft code                                   |
| `PATCH`  | `/admin/page-builder/layouts/:id`                   | draft code                                   |
| `PUT`    | `/admin/page-builder/pages/:type/settings`          | draft code                                   |
| `GET`    | `/admin/page-builder/coming-up`                     | `theme_option.index`                         |
| `POST`   | `/admin/page-builder/layouts/:id/lock`              | draft code                                   |
| `DELETE` | `/admin/page-builder/layouts/:id/lock`              | draft code                                   |
| `GET`    | `/admin/page-builder/blocks`                        | `theme_option.index`                         |
| `POST`   | `/admin/page-builder/blocks`                        | `theme_option.edit`                          |
| `PUT`    | `/admin/page-builder/blocks/:id`                    | `theme_option.edit`                          |
| `DELETE` | `/admin/page-builder/blocks/:id`                    | `theme_option.edit`                          |
| `GET`    | `/admin/page-builder/layouts/:id/go-live`           | `theme_option.index`                         |
| `POST`   | `/admin/page-builder/layouts/:id/go-live`           | Go Live code                                 |
| `GET`    | `/admin/page-builder/layouts/:id/history`           | `theme_option.index`                         |
| `POST`   | `/admin/page-builder/layouts/:id/bring-back`        | draft code                                   |
| `POST`   | `/admin/page-builder/layouts/:id/review-request`    | draft code                                   |
| `DELETE` | `/admin/page-builder/layouts/:id/review-request`    | Go Live code                                 |
| `POST`   | `/admin/page-builder/pages/:type/cancel-switch`     | Go Live code                                 |
| `DELETE` | `/admin/page-builder/pages/:type/waiting/:layoutId` | Go Live code                                 |
| `POST`   | `/admin/page-builder/pages/:type/put-back`          | Go Live code                                 |
| `PUT`    | `/admin/page-builder/pages/:type/safe-mode`         | `page_builder.go_live` and a super admin     |
| `GET`    | `/admin/page-builder/alerts`                        | `theme_option.index`                         |
| `GET`    | `/admin/page-builder/words-map`                     | `theme_option.index`                         |
| `POST`   | `/admin/page-builder/layouts/:id/preview-code`      | `theme_option.index`                         |
| `GET`    | `/admin/page-builder/layouts/:id/export`            | `theme_option.index`                         |
| `POST`   | `/admin/page-builder/pages/:type/import`            | draft code                                   |
| `GET`    | `/admin/page-builder/pages/:type/sales`             | `theme_option.index` and `dashboard.revenue` |

## Go Live

Go Live changes what shoppers see, so it has its own permission, `page_builder.go_live`. The Administrator role holds every code (run `seed:system-roles` after pulling a release that adds codes); an Administrator gives it to any other role in Roles. Everyone with Store Front access builds drafts and asks for review.

**Who may change each page.** Two codes cover every page: `theme_option.edit` builds drafts and `page_builder.go_live` goes live. These are the two a role or a person can be given. The rules also know one code of each kind per page type, `page_builder.draft_<page>` and `page_builder.go_live_<page>` (core `mayDraftPage`, `mayGoLivePage`), and the routes marked "draft code" and "Go Live code" above need `theme_option.index` at the door, then either code for the page in question; a layout's page is looked up from the layout. Home's own pair, `page_builder.draft_home` and `page_builder.go_live_home`, is listed in `PERMISSIONS_NOT_IN_USE` (`packages/contracts/src/permission-codes.ts`): the Roles screen shows both greyed, and the server refuses to add either to a role, to a person as an extra or to an invitation (`permission_not_in_use`). Saved blocks are shared by every page and stay on `theme_option.edit`; safe mode stays with super admins. Go Live's checks say whether this admin may go live on this page, and the bell shows each reviewer only the requests on pages they may go live on.

**The checks** (`GET …/layouts/:id/go-live`) run on what would go live: the draft with every linked block's current content. They are the builder's own list (every language filled, every picture ready and of one shape per piece, a phone picture for wide art with words) plus:

- **Links.** Every picture link that is a shop path must open a live page: a fixed page (the list is `SHOP_FIXED_PATHS` in core, checked against the shop's page files by `go-live-paths.spec.ts`), a live product, a live collection or a published blog post. The language prefix, query and hash are ignored. Outside `https` addresses are not fetched.
- **Linked blocks.** A section shown from a saved block that has been deleted (`block_gone`) holds Go Live until it is unlinked or removed. It is asked again when a switch waiting for its pictures goes.
- **The days a section or a picture shows** (`show_days`). A draft may hold any **Dates**. When the layout goes live they run from now on, end after they start and lie within your planning horizon. A day the section was last live with stays as it is.
- **The main heading.** Home's one H1 comes from Page settings, so Go Live waits until the title, description and main heading are filled in every shop language; "Go to it" opens Page settings.
- **The speed budget.** One picture loads with the page (the first section's, when it is a banner); builder code at first load stays within 10 KB (the slider's 2.1 KB when the first section has a slider); the page's HTML, counted from each section's allowance plus the 16 KB around the sections, stays within the page type's limit (Home: 100 KB; Today's home page comes to about 83). Code each section loads near the screen is shown, never counted. Nobody can override a budget.

The same answer carries "What will change on the shop" (sections added, removed, moved, changed, hidden or shown, and new pictures, against the layout showing now; "moved" names the fewest sections that explain the new order), the summary line, design notes that warn and never block (more than 15 sections, more than 3 sliders, two dark sections in a row), the linked blocks with every layout that links them and the layouts an ending switch may hand back to.

**Going live** (`POST …/layouts/:id/go-live`) names the draft the admin checked; a newer one is refused with `409 layout_moved_on`, so nothing goes live unseen. Anything that holds it is answered as `400` with one issue for each problem (`issues[].code` is the problem's kind, `path` its section, `params` the values), so the screen names each one. When linked blocks change the content, that content is saved as a revision of its own first, and that revision goes live. Now, or at a time (a start more than an hour in the past is refused; one within the hour was "now" when it was picked, and starts now); ending when another layout goes live, or at a time, then handing back to a chosen layout's last live revision. The draft is compared, and the blocks' revision, the schedule entry, the revision's Go Live mark, the layout's pointer, the answered review request and the audit line are saved in one transaction, so a draft saved meanwhile is never live unseen. The same Go Live sent again changes nothing. The shop draws the page from its layouts from the moment a switch someone made with Go Live or Put back starts, so a Go Live scheduled for later changes nothing before then. The audit log keeps the revision, start, end and hand-back.

**A refused step says why**, once, in the reader's language (`pageProblem` with `PAGE_BUILDER_PAGES`): who saved a newer copy and when, who holds the layout, how many places a saved block is used in, or that the person's role may not publish this page.

**Pictures still being made.** When the only thing holding Go Live is a picture still being made, "Go Live when it is ready" stores the switch on the page as waiting. The worker checks waiting switches every minute: one goes live once nothing holds it (a start already past becomes now), stays while pictures are still being made, and is dropped (and audited) if something else now holds it. Each one leaves the list in the same transaction that puts it on the schedule or records that it was dropped, so two workers let it go live once, and one asked for meanwhile stays on the list. "Wait" takes it off.

**The schedule.** A switch still to come can be cancelled; the one showing cannot. **Put back** brings back, in one step, the layout that showed before the one showing now. The request names the revision the page offered (`revisionId`): sent again it changes nothing, and when another layout has gone live meanwhile it is refused with `409 put_back_changed`. **Safe mode** is for super admins only: the page goes back to the shop's fixed code, and Go Live never undoes it; only a super admin takes it off.

**History.** A layout's revisions, newest first, with who saved each, when it went live and which one shoppers see. Bring back makes a saved revision the draft again as a new revision; nothing is overwritten. The worker keeps the last 20 Go Live revisions of each layout and drafts for 30 days, never what a schedule or a layout points at.

**Ask for review** stores who asked, when and their note on the layout. The bell shows it to everyone who may go live; Go Live or "Close review" clears it.

**Export and import.** A layout card's download button saves the layout (its draft) as a file (`saha-textile.page-layout`, version 1); Import a layout on the page's screen makes it a new layout of the same page in another environment. The same section schema checks it on the way in, and a file for another page is refused. Pictures are named by their Media ids, so a picture the other environment lacks shows in that layout's Go Live checks until it is chosen again there.

**Sales by schedule** on Page Builder › Home, for those who also hold `dashboard.revenue`: the timeline of who was live when (cut at every start and end; the later start wins), newest first, each stretch with the paid orders placed during it and their total in INR, from the shop's own orders. Nothing tracks shoppers on the shop.

**Words over pictures.** Lighthouse and the shop's contrast test can't see words drawn over a photo, so the builder measures them. The image worker cuts each photo version into nine spots (three rows of three, the word spots of the picture fields) and keeps a luminance histogram of each on the version (`wordSpots`, job `word-spots`, `SharpImageAnalysis`; asked for the first time the builder or Go Live meets an unmeasured version, which waits meanwhile). Go Live then checks every line of live words (heading and the line under it; not art with words in it) on every band against the version that band shows, in the shop's own colours (`inkColours`: brand, darker brand, dark ink, white; soft light and soft dark backings), with the Brand Kit colour: a line passes when 95% of the picture under it reaches 4.5 : 1, or 3 : 1 for the heading on computers and tablets, where it is drawn large. A failing line lists the fixes that pass on that picture (other colours first, then a backing) with the ratio each reaches. A photo stored without a version is left out.

**The words map.** A picture's own fields show how its words read before Go Live: for the computer version and the phone version (the computer one when the picture has no phone version of its own), a small file of that version with the nine spots drawn over it. A shaded box is where the lines written (in any language) would not reach the ratio with the colours chosen; the ringed box is where they sit, and a line under each picture says whether they read there, with each line's ratio. When they don't, **Fix it with** lists up to three colour choices that read on every band at that spot (other colours first, then a backing, as Go Live lists them), and **Or move the words to** lists the spots that read with the colours as they are; a click applies either. The map is one call, `GET /admin/page-builder/words-map?desktop=&desktopVersion=&phone=&phoneVersion=` (`theme_option.index`), answering every colour choice for every spot at once (core `wordsMap`, the same rule as the Go Live check), so the popup redraws instantly. A version not measured yet is sent to the worker and the popup asks again every 4 seconds, eight times at most; a photo stored without a version says it can't be measured.

**Cache warming at a switch.** The schedule decides what the shop shows at every request, so a switch never waits for a job. To spare the first shopper after a switch the time it takes to draw the new layout and resolve its pictures, each Go Live, waiting Go Live that goes live and Put back queues a `page-warm` job just after every start and end on that page in the next 26 hours (`switchesWithin`, two seconds after the moment), plus one at once when the change shows now. The requests are written down in the step that saves the change, so [Redis being away](../backend/queues-and-worker.md#while-redis-is-away) only delays them. The worker asks `SHOP_ORIGIN/{language}/` for every shop language and logs what answered (`warmPage`); without `SHOP_ORIGIN` it logs a skip. Jobs are one per page and moment (`page-warm-<page>-<time>`), however often the schedule is saved, and the nightly check queues the next day's again in case the queue lost one. Only a page type with a single address is warmed; for any other the job logs a skip (`no_single_address`).

**The nightly check** runs every live and scheduled revision through the same checks again (a collection that went off the shop, a photo gone, a language switched on) and keeps the result for the bell (`page_builder_nightly_check`).

## Adding a page type

A page joins the builder by being registered in core (`registerPageType` in `packages/core-domain/src/page-builder/registry.ts`): its key, kind, slots and the sections each takes, where its one main heading comes from, whether search engines list it, and its budget. The contract only checks a key's shape; the API answers 404 for a key the registry does not know. Nothing else is made per page: the same collections, routes, screens, checks, schedules, History and the `page_builder.go_live` permission serve every type. The shop then draws `app-page-layout` in the page's slots. `apps/api/test/page-builder-new-type.test.ts` proves it on every run with a test-only type (list, layouts, draft and its slot rules, preview, Go Live, the shop's answer, History), and the database test stores it in the same collections.

## The speed gate in CI

`scripts/speed-gate.mjs` runs Lighthouse 12.6.1 on the shop's Home in English and বাংলা, on a 390 × 844 phone and a 1440 × 900 computer, three runs each, and compares the medians with the floor: Performance 97 or more, Accessibility, Best Practices and SEO 100, layout shift 0. `pnpm e2e:stack -- --speed` starts the production builds on a throwaway database and runs it; the CI job **Speed gate** does that on every pull request and writes the table into the job summary. It only reports while the repository variable `SPEED_GATE_ENFORCE` is not `true`; with it set to `true` the gate fails a pull request below the floor. CI's stack has no edge compression, so its numbers sit a little below the production edge's. Other pages go in through `SPEED_GATE_PAGES`.

- **Layouts.** On pull requests the gate measures Home as seeded, then with each template and a stress layout (every section type, 15 sections, sliders of 10 pictures), each made live in turn on the stack's own database by `pnpm --filter @saha-textile/api speed:layouts live <case>` (`apps/api/src/speed-layouts.ts`, which refuses any database but `…_e2e`). The table names the layout in its first column.
- **Seven parts in parallel.** The pull-request job runs as seven parallel parts, **Speed gate (… part 1)** to **part 7**, each on its own runner with its own stack. Part _n_ measures every layout whose place in `speed:layouts list` is _n_, _n_ + 7, …, set by `SPEED_GATE_PART` and `SPEED_GATE_PARTS` (from the job's matrix), so every layout is measured by exactly one part and a new layout is never left out. The measurements and the floor are the same as one long job's; the run takes about 10 minutes. A part with no layout says so in its summary. A name in `SPEED_GATE_LAYOUT_CASES` that is not a layout stops the gate instead of measuring nothing.
- **Every night** (`.github/workflows/speed-nightly.yml`, 03:00 India time, also runnable by hand) the same stack measures the full size table: phones 360, 390 and 430 wide, tablets 768 and 820, laptops 1366 and 1440, 1920, 2560 and 3840, each upright and on its side, in light and dark mode (the `st_theme` cookie), one run each, for Home as seeded and the stress layout (`SPEED_GATE_FULL=1`, `SPEED_GATE_RUNS=1`, `SPEED_GATE_LAYOUT_CASES=current,stress`). Report only.
- **Before a release**, **PageSpeed Insights (before a release)** (`.github/workflows/speed-release.yml`, run by hand) asks Google's own service for each address given, on phone and computer, with the same floor and the real-shopper verdict when Google has one (`scripts/psi-check.mjs`; the optional repository secret `PSI_API_KEY` raises Google's limit; "enforce" fails it below the floor). The floor itself lives in `scripts/speed-floor.mjs`, shared by both scripts.

## How Home keeps its first load small

The builder adds nothing before the first paint. What the page does to keep layout shift at 0 and the first load small:

- The header's cart and account load their code after the first paint, and the count still follows the cart.
- Search loads with the page rather than on the first tap, so the box takes the cursor and lists its full suggestions at once (`e2e/search.spec.ts`).
- বাংলা pages preload their Bengali text font (`core/i18n/locale-fonts.ts`), so the cookie box's heading stays still when it arrives.
- The video cards' date and title use the blog card's heading markup (`p.h6`, `h3.h5`), so headings stay in order.

## Limitations

- Home is the only registered page type. The ten other pages in the list cannot be arranged; each row says what registering it needs.
- A role cannot be limited to Home alone: the two Home-only permission codes cannot be given (see [Go Live](#go-live)).
- The speed gate reports without failing a pull request until the repository variable `SPEED_GATE_ENFORCE` is `true`.
