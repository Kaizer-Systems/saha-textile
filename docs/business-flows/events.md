---
title: Launch and sale events
description: How launches and sales are set up in the admin, armed by Publish, started and ended by the API clock, priced as an overlay and shown on the shop.
status: implemented
audience: [frontend, backend, operator]
last_verified: '2027-01-02'
source_of_truth:
    - packages/contracts/src/shop-event.ts
    - packages/core-domain/src/events
    - packages/adapters-db-mongo/src/models/shop-event.model.ts
    - packages/adapters-db-mongo/src/repositories/shop-event.repository.ts
    - apps/api/src/events
    - apps/admin/src/app/features/event
    - apps/storefront/src/app/core/events
    - apps/storefront/src/app/shared/ui/modal/event-modal
    - apps/storefront/src/app/core/navigation/quiet-pages.ts
---

# Launch and sale events

An event is one of two kinds:

- A **launch** puts draft categories and products live at its start time, also the draft products with a tag. It has no end.
- A **sale** gives products a sale price from its start time to its end time.

Nothing on the shop changes while an event is a draft. **Publish** arms it: the shop starts counting down, and the customer message starts going out within a minute. From then on the API clock acts at the start and end times without anyone in the admin.

## Lifecycle

```mermaid
stateDiagram-v2
    [*] --> draft
    draft --> scheduled: Publish
    scheduled --> draft: Unpublish
    scheduled --> live: start time
    live --> ended: a sale's end time, or End now
    scheduled --> cancelled: Cancel
    live --> cancelled: Cancel
```

| State       | Meaning                                                                                       |
| ----------- | --------------------------------------------------------------------------------------------- |
| `draft`     | Editable, invisible to shoppers. Only a draft can be deleted                                  |
| `scheduled` | Published. The shop shows the countdown; editing must still pass Publish's checks             |
| `live`      | Started. A launch stays `live` for good; a running sale may move its end and change its rules |
| `ended`     | A sale that reached its end, or was ended with **End now**. Read-only, keeps its sale record  |
| `cancelled` | Stopped for good. A running sale's prices go back at once; a launch's items stay on the shop  |

A launch that has started, an ended sale and a cancelled event are read-only. Taking a launched product off the shop is done per product.

## Changes made at the same time

An event is written whole once, when it is made. Every later change is one conditional write of its own fields (`transition`), so it can only meet the event as it stands:

- **Save** names the `revision` the form was opened at. When someone else saved the event since, or the clock started or ended it, the save is refused (`stale_revision`) and the form says to open the event again. **Publish** checks an event again when it was edited while it was being checked.
- **Cancel** stops the event whether it is scheduled or already running at that moment.
- The clock starts and ends only the event it read, so a start or an end moved in the meantime is kept.
- What takes a while leaves only its own note behind: `messageSentAt` when the message has gone to everyone, `launchReport` when a launch has gone through its items. A sale cancelled or corrected while its emails go out stays cancelled or corrected.

## Data

Events live in the `shopEvents` collection. Each document holds:

- `name` (admin only), and the `title` and `message` per language. The message is rich-editor markup, cut down on every save by the blog's `sanitizeArticleHtml` allowlist.
- `startsAt` and `endsAt` in UTC. The admin enters India time; a launch's `endsAt` is always null. An end of 11:59 pm counts to midnight: the price, the countdown and the event's end are worked out with `endMoment`.
- `linkHref`: a shop path the top bar line, the popup button and the message lead to.
- `showCountdown`, `showPopup`, `nowLiveDays` (how long a launch keeps its "Now live" line, 0 to 60 days).
- `popupAssetIds`: up to five media library pictures (`MAX_POPUP_PICTURES`), in slide order, and `popupImageSide` (`right` or `left`). Pictures are optional.
- `launch`: `categoryIds`, `tagIds`, `productIds`, and `heldProductIds` (draft products inside a picked category or tag that stay draft).
- `sale`: category lines, tag lines and product lines, each with a rule (below).
- The lifecycle stamps (`publishedAt`, `startedAt`, `endedAt`, `cancelledAt`), when the message was asked for and had gone to everyone (`messageQueuedAt`, `messageSentAt`), a launch's items as they were at its start (`launchList`), the `launchReport` and the `saleRecord`.
- `revision`: goes up by one with every change (see [Changes made at the same time](#changes-made-at-the-same-time)).
- `previewTokenHash` and its expiry for the admin's preview link. Only the hash is kept.

Indexes cover `status` with `startsAt` (the clock's reads), `previewTokenHash` (sparse) and `popupAssetIds`. The media owner registry reads `popupAssetIds`, so garbage collection never removes a picture an event uses. A document that holds the single `popupAssetId` field reads as a one-picture list, and the next save moves it to `popupAssetIds` and unsets that field.

## Sale rules and pricing

A rule is one of three kinds:

| Kind      | `value`               | Result                                                                             |
| --------- | --------------------- | ---------------------------------------------------------------------------------- |
| `percent` | Percent off, 0 to 100 | `floor(normal × (100 − value) / 100)`                                              |
| `amount`  | Whole rupees off      | `normal − value`                                                                   |
| `fixed`   | A sale price          | `value`, or a per-SKU price from `skuPrices` for a product with several price rows |

A category line applies its rule to every product in the category and the categories under it. A tag line applies its rule to every product with that [tag](../admin/catalogue-setup.md#tags). Inside a category or tag line, an **exception** either holds a product back (`held`, no sale price) or gives it its own rule (`own`).

`resolveSaleRule` in core-domain picks the rule for a product in this order:

1. A product line for that product.
2. An `own` exception in any category or tag line that holds it.
3. A `held` exception in any category or tag line, which keeps the product out even when another line would discount it.
4. Every matching category and tag rule. When they disagree, `salePriceINR` keeps the lowest price.

A product that gets a category or a tag of a running sale joins the sale, and one that loses it leaves, as soon as the change is saved; every other API copy follows at once, and at the latest within 60 seconds.

**Sets.** A set (a product of type `bundle`) has no price rows of its own. The sale's **Sets (bundles)** switch (`sale.includeSets`, off by default) decides whether the sale reaches sets at all, whatever category they sit in, whatever tag they have or even when picked. When it is on, the rule a set resolves to applies to its set price, after the set's own price method and rules: `SalePriceBook.setRules` hands the running rules to the set reader, the core quote (`quoteBundle`, `eventSale`) keeps the lowest result, and the shop page, cards, cart and checkout all price the set that way. The Review tab shows a set as one row at its set price. When it is off, sets keep their own price and do not appear in Review.

`applySaleRule` refuses a rule that cannot apply to a SKU: a normal price of ₹ 0 or less, a result of ₹ 0 or less, a result at or above the normal price, or more rupees off than the price. Saving refuses rules that can never apply (`saleRuleProblem`). The Review tab warns, without refusing, when a SKU would be more than 60% off (`SALE_WARNING_PERCENT`), which catches a typed 90 meant as 9.

### The price overlay

Sale prices never touch a product. `SalePriceBook` holds every published sale's rules per product in memory. Each API copy reads it at start (the `sale-price-book` start-up task). An admin change, or a sale ending or cancelled, reads it again in that copy and raises the change record `sale-price-book`, so every other copy reads it again at once and the bag and checkout price the same item the same way in every copy. A copy that missed every signal reads it again on the first price after 60 seconds (`SALE_BOOK_MAX_AGE_MS`). A failed read keeps the last good book.

An entry applies from the sale's start to its end by the clock, whatever the stored status says, so the price changes on the second even before the clock writes `live`. `SaleAwareVariantRepository` wraps the variant repository: reads with the `public` audience get `salePriceINR` laid over them, while admin reads and every write go straight through. A sale price therefore cannot be saved onto a product, and nothing needs putting back when a sale ends.

The cart and checkout are priced by the server, so a cart re-prices on its next read when a sale starts or ends. Search, price filters and sorting follow by the [search change queue](../backend/search-index.md#change-queue): a sale's start, end, cancel or change while it runs asks for its products in the same transaction, those it had and those it has now, and they are sent right after it. Every search entry the worker writes meanwhile, for example after a piece is sold, holds the running sale's price. The product page reads `saleEndsAt` from the catalogue to show its "Hurry up! Sale ends in" timer for the soonest-ending sale on that product.

### What an order keeps of the sale

An order line keeps the sale that set its price: `pricing.saleUnitINR` and `pricing.saleEventId`, beside `pricing.regularUnitINR`, the price before the sale. The price and its event come from one answer of `SalePriceBook`, carried with the price from the product page or the staff's cart to the line, never read again when the order is placed. `saleOnLine` (`apps/api/src/orders/sale-on-line.ts`) writes the sale price and its event together, or neither: a line names a sale only when that sale's price is what was charged. A business's zone price, a price typed by staff, and a sale price no lower than the product's own name none.

Every way of making an order keeps it: the shop's checkout, Create order, items added to an open order, the counter, and what goes out in a counter exchange. It is kept as sold: a sale changed, ended or cancelled later changes no order.

A set's own line holds no money, so its pieces carry the sale:

| How the set came to its price                                             | What names the sale                                                                     |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| The sale lowers sets, and lowered this one                                | The set's line (`set.saleEventId`) and each piece at its share: ₹2,700 for a ₹3,000 set |
| The set costs what its pieces cost bought separately, one of them on sale | That piece alone, at its share                                                          |
| The set's own price is lower than its pieces, one of them on sale or not  | None: the sale had no part in the price                                                 |
| Free items, extras, and a piece whose share is ₹0                         | None                                                                                    |

Commission's sale event condition and its "leave out pieces on a sale event", the split by sale event in Insights, and the sale's own record all read these fields. Orders placed before lines kept them name no sale, and are not rewritten.

## Publish

`shopEventPublishProblems` in core-domain and the API's catalogue checks list everything that stops Publish, one problem per line:

| Code                              | Stops Publish when                                                                                                                                                         |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `missing_text`                    | A title or message is empty in any active language. An editor holding only an empty paragraph counts as empty                                                              |
| `missing_start`, `start_passed`   | No start time, or a start that has passed                                                                                                                                  |
| `missing_end`, `end_before_start` | A sale without an end, or an end at or before the start                                                                                                                    |
| `end_passed`                      | The end has passed                                                                                                                                                         |
| `too_far_ahead`                   | A start or an end past the planning horizon of [Date rules](../admin/date-rules.md); the row names its last day                                                            |
| `no_items`                        | No category, tag or product picked                                                                                                                                         |
| `not_ready`                       | A launch product fails Go Live; the row carries its Go Live gaps                                                                                                           |
| `overlap`                         | A product is in another published sale over the same time; the row names that sale                                                                                         |
| `bad_rule`, `unknown_item`        | A rule that can never apply, or an item that isn't there any more, such as a product deleted since it was picked. A category or a tag that an event names can't be deleted |
| `not_draft`                       | The event is already published                                                                                                                                             |

The times are judged by the [date rules](../admin/date-rules.md) when the event is published, not while it is a draft: a draft may hold any time. A start may be up to an hour old, so a sale can start at once. After Publish a changed time is judged on every save, and an unchanged one stays as it is, also after its start has passed or the horizon was shortened. **End now** needs no such check.

The problems travel as field issues, which the API's error filter passes to the admin form. Publish answers at once; the message is sent after it by the timed job `event-message`.

## The clock

`EventClock` runs in the API, not in the worker, as the timed job `event-clock`: one API copy at a time runs it every minute (`EVENT_SWEEP_MS`) under a lease. Each run looks for events whose moment has come, then waits for each start or end that falls before the next run, so the shop changes on time. A copy that stops lets the lease lapse and another copy takes the job within two minutes.

Each start and end is one conditional write (`scheduled → live`, `live → ended`). When two passes meet at the same moment (two API copies, or the clock and an admin change in another copy), only the one whose write succeeds runs the step.

- **Launch start.** The launch's draft categories go live in their canonical place on the shop menu. Every draft product in them or with one of the launch's tags, except the held ones, and every product picked alone is checked against Go Live again. The list is worked out once and saved with the start (`launchList`), together with the categories and the line in the edit log: a product that gets the tag later is not put live by it. The products then go live one after another. When the API copy stops part-way, the clock goes on with the rest on its next run, in whichever copy that is: each product is noted on the launch in the step that puts it live, so it goes live once. One put live or taken off the shop by hand since the start is left as it is. Once the launch is cancelled, nothing more goes live; what was live stays. A product edited since Publish so that it fails Go Live stays draft. A product someone put live by hand is left alone. `launchReport` lists what went live, what was skipped and what failed, with gaps; it is noted once.
- **Sale end.** `saleRecord` keeps each SKU's normal price, sale price, units sold, revenue and discount, with totals and the product's English title, from the paid order lines that name the sale (`saleRecordOf` in core-domain). Revenue is what those lines cost before coupons, and the discount is their price before the sale less their price in it. A cut of cloth is one unit; its prices are per metre. A set the sale lowered is one unit too, with its pieces' money. Pieces a stock-out note left out of the invoice were never sold, so they count for nothing, as in Insights: a line left out whole brings no money and no order, a cut that went shorter is still one unit, and as many sets are sold as had a piece that went. The record is worked out once, when the sale ends: pieces left out after that stay in it as recorded. A SKU of the sale that sold nothing has its row at 0, and one sold in the sale and taken out of it since has a row. The record holds the prices themselves, so it does not depend on the sale's rules. `listPaidLinesInSale` finds the orders through a partial index on `lines.pricing.saleEventId`, so it reads only orders with a line sold in the sale.

Every clock step and every admin write is saved in one transaction with its line in the edit log.

## Customer message

Publish asks for the event's message once, on the first Publish (`messageQueuedAt`), and the timed job `event-message` (`event-message.job.ts`) sends it. The job runs every minute in one API copy at a time under a lease and goes through the people one after another. It reads the event again before every email, so cancelling or unpublishing the event, or its end, stops the emails not sent yet. A run that is stopped leaves the event waiting and the next one finishes the list; an audit record says how many messages went: the SMS batched for their window and the emails MSG91 took. Unpublishing and publishing again does not send the message a second time: it only finishes one that had not reached everyone. `EventMessenger` sends it as the message of the event's kind (`sale_announcement` for a sale, `new_launch_announcement` for a launch; both emails use the MSG91 email template `saha_textile_email_shop_event_announcement`), by email and by SMS, to the people whose own switch for offers on that channel is on. The switches are read from the consent records at the moment of sending ([Marketing consent](./marketing-consent.md)); the cookie box is never read. Each person gets it in their own language. Every email carries that person's Unsubscribe link and every SMS their stop link, and each send carries a key made of the event and the person, so a repeat sends nothing. `NotificationPort` applies the marketing kill-switch.

The SMS carries the event's link and the stop link. It goes to a mobile of any country, only inside the sending window of that number's country (dated rule data in `promotionalSmsHours`, all of a country's zones; see [Offer SMS by each country's hours](marketing-consent.md#offer-sms-by-each-countrys-hours)), and only when the message's SMS template is approved at MSG91; without one the sender suppresses it. Before the emails each person's SMS is batched as a row due at their window's opening (at once when it is open). The timed job `held-offer-sms` (`held-offer-sms.job.ts`) runs every minute in one API copy at a time under a lease. It takes each due row in one conditional write and reads everything again: the event must still be published and running or to come, the person's SMS switch still on for their proven mobile, and the number's window open; otherwise the row is dropped with its reason, or waits for its next opening. There is no WhatsApp message.

The reach shown in Review and in the Publish confirmation counts each person once, whether the message reaches them by email, SMS or both. **Send me a test** sends the email in every language to the signed-in admin, and says **Test message sent to your email** only when each of them went.

## API

Admin routes are under `/admin/events` and use the `event.index`, `event.create`, `event.edit`, `event.publish`, `event.cancel` and `event.destroy` permissions. The [route inventory](../api/route-inventory.md) lists each one. Notable routes:

- `GET /admin/events`: every event in any state, with `search`, `type`, `status`, `ids` (up to 50), `missing` and sorting. It also opens for `payroll.edit` or `payroll.post`, because the Sale event condition of a commission rule picks from it.
- `GET /admin/events/:id/review`: the items, every SKU's final price with the rule it came from, what stops Publish, and the message's reach.
- `GET /admin/events/category-products/:categoryId`: a category's products and SKU prices, for the launch item list and the sale exceptions window.
- `GET /admin/events/tag-products/:tagId`: the same for the products with a tag.
- `POST /admin/events/:id/preview`: a preview link that works for 30 minutes.

Public reads take `?locale=`:

- `GET /catalog/events`: published events as the shop shows them, with `serverNow`.
- `GET /catalog/events/preview?token=`: one event's popup through a preview link, published or not, shown as if published. An unknown or expired token returns no events.

`publicShopEvent` turns a stored event into the shop's shape for one language at one moment:

| Field         | Sale                       | Launch                                        |
| ------------- | -------------------------- | --------------------------------------------- |
| `phase`       | `upcoming`, then `running` | `upcoming`, then `launched`                   |
| `countdownTo` | The start, then the end    | The start, then null                          |
| `stripUntil`  | The end                    | `nowLiveDays` after the start                 |
| `popupUntil`  | The end                    | 60 days after the start (`LAUNCH_POPUP_DAYS`) |

An ended sale, and a launch whose strip and popup are both over, are left out. `popupImages` holds the pictures that can be shown, in order; a deleted or unprocessed picture is skipped, and the list is empty when the popup is off.

## Admin

The admin menu's **Events** group holds **All events** (`/event`), **New launch** (`/event/create/launch`) and **New sale** (`/event/create/sale`). All events lists events with search, type and state filters, and sorts by name, start or end. Both create pages open the same form; the type is fixed by the first save. Opened by its address, the list asks for `event.index`, a create page for `event.create` and an edit page for `event.edit`.

The form's tabs:

- **General:** name, shop title per language through the shared Language switch, a sale's start and end picked in one box with their times (`app-range-box`) and a launch's start in the calendar (`app-date-box`), all in India time, the link picker, the countdown and popup switches, popup pictures and their side, and **Preview** at computer or phone width.
- **Items** (launch): categories, tags, products picked alone and held products, each with its Go Live gaps.
- **Discounts** (sale): category and tag lines with their exceptions window, and product lines.
- **Message:** the customer message per language in the rich editor, and **Send me a test**.
- **Review:** what stops Publish, the message's reach, every SKU's final price with the rule it came from and its refused or warned state, and the **Results**: a launch's report or an ended sale's record.

**Publish**, **Unpublish**, **Cancel** and **End now** show according to the state.

## Shop

`ShopEvents` (in `core/events`) reads `GET /catalog/events` during server rendering, so the first paint already holds the lines. In the browser it reads again and keeps the gap between the server's clock and the browser's. Every countdown ticks from server time, so a wrong phone clock cannot show a wrong time. The fixed moment beside a timer is always India time text, the same for every shopper.

- **Top bar and phone strip.** The top bar shows each event's line and countdown on computers; the minimal header's strip shows it on phones. While the event has a popup, tapping the phone strip opens that popup at once.
- **Product page.** A product in a running sale shows its sale price and the sale-ends timer.
- **Tab title.** While an event has a line, a hidden tab alternates its title with the event's title and time left.

### The event popup

`EventModal` shows one event per visit. `choosePopupEvent` picks it: the running sale that ends soonest, then a sale about to start, then the newest launch. Events whose popup is over or that the visitor answered are skipped.

It opens at the newsletter popup's engagement moments: half the page scrolled, 30 seconds on the site, or the pointer leaving towards the browser bar. It never opens on arrival, or on the quiet pages it shares with the newsletter popup (`QUIET_PATHS` in `core/navigation/quiet-pages.ts`: `/cart`, `/checkout`, `/pay`, `/account`, `/auth` and `/offers`, in either language). A moment that comes on a quiet page, or before the first navigation ends, waits and opens the popup on the next ordinary page. While an event popup can show, the newsletter popup waits for a later visit.

Layout:

- With pictures, the theme's 800px split (`modal-lg`), pictures on the side `popupImageSide` names and above the text on phones.
- With several pictures, an `ngb-carousel` with indicators and no arrows, sliding every 4 seconds and pausing on hover and focus. It stands still during server rendering and for visitors who ask for reduced motion.
- Without pictures, the 400px text half alone (`event-popup-text-only`), centred.

Answers live in the Functional `st_events` cookie, as `id~endTime` pairs. The cookie expires with its last entry.

- **✕** rests that event's popup for 3 days.
- **Don't show this again** stops it until its `popupUntil`.

Without Functional consent nothing is stored, and the session flag `st_events_shown` keeps the popup to once a visit.

A phone strip tap opens the popup whatever was answered before, and closing it stores nothing unless **Don't show this again** was ticked. The admin's preview opens the shop with `?event_preview=<token>`: the popup opens at once and closing it stores no cookie or visit flag.
