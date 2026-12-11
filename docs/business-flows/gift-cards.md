---
title: Gift Cards
description: How gift cards are bought, sent, added and spent, how their dated lots expire and come back on a refund, what the books post, and how the gift card product's occasions and designs are kept.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2026-12-11'
source_of_truth:
    - packages/contracts/src/gift-cards.ts
    - packages/core-domain/src/gift-cards/gift-card-basics.ts
    - packages/core-domain/src/gift-cards/gift-card-rules.ts
    - packages/core-domain/src/ports/gift-card.repository.ts
    - packages/core-domain/src/ports/gift-card-art.port.ts
    - packages/core-domain/src/ports/gift-card-send-queue.port.ts
    - packages/adapters-db-mongo/src/models/gift-card.model.ts
    - packages/adapters-db-mongo/src/repositories/gift-card.repository.ts
    - packages/adapters-image-sharp/src/sharp-gift-card-art.ts
    - packages/adapters-queue-bullmq/src/bullmq-gift-card-queue.ts
    - apps/api/src/gift-cards/gift-cards.service.ts
    - apps/api/src/gift-cards/gift-card-catalogue.service.ts
    - apps/api/src/gift-cards/gift-card-pictures.service.ts
    - apps/api/src/gift-cards/gift-card-notices.ts
    - apps/api/src/gift-cards/gift-card-codes.ts
    - apps/api/src/gift-cards/gift-card-sweep.ts
    - apps/api/src/returns/gift-card-buyer-refund.ts
    - apps/api/src/shop-checkout/shop-checkout.service.ts
    - apps/api/src/returns/refund-vouchers.service.ts
    - apps/api/src/returns/returns.service.ts
    - apps/api/src/ledger/books-posting.ts
    - apps/storefront/src/app/pages/gift-cards/index.page.ts
    - apps/storefront/src/app/pages/account/gift-cards.page.ts
    - apps/admin/src/app/features/gift-cards/gift-cards-list.ts
    - apps/admin/src/app/features/product/gift-card/gift-card-product.ts
    - apps/admin/src/app/features/product/gift-card/gift-card-tabs.ts
    - apps/admin/src/app/shared/ui/gift-card-preview/gift-card-preview.ts
    - apps/storefront/src/app/shared/ui/gift-card-preview/gift-card-preview.ts
    - apps/api/src/gift-cards/gift-card-files.ts
    - scripts/check-gift-card-words-side.mjs
    - packages/email-templates/src/templates.mjs
---

# Gift cards

A gift card is money the shop owes until it is spent. Each customer has one gift card balance, kept apart from the [customer wallet](/business-flows/wallet-and-disputes), made of dated **lots**. A lot is an amount with its own last usable day. Spending always draws the lot that expires soonest, then the oldest.

## The rules

- **Several cards pay one order,** in part or in full. The gift card balance is used first, then the wallet, then the gateway for the rest.
- **Gift card balance never pays for a gift card.** With a gift card in the bag, the checkout switches the balance off and says: "Gift card balance can’t pay for a gift card. Remove the gift card from your bag to use your balance, or pay another way."
- **A sold card lasts 12 months** by default (Settings › Gift cards: 12, 24 or 36 months). Its last usable day is the day it was bought, that many months later. The card keeps working through that day.
- **Refunds split by how the order was paid.** The gift card share comes back as a **new lot**, usable until the later of its lot's own day and the refund day plus 90 days. The grace is given once per amount: money refunded again from a refund lot keeps that lot's day.
- **An order never paid** gives its gift card money back to the **same** lots, with their own days. No grace is given, so abandoning an order never stretches a day.
- **An expired lot's money stays in income.** It is never revived.
- **Promotional cards** are issued only by people with **Issue promotional gift cards** (`gift_card.promo`), each with a reason in the edit log. When used they are a discount on the goods, never a payment, and they get no grace.
- **A buyer may have the money back** on a card they bought within 7 days, only while nobody has added it. The gift card page says so before paying.
- **Reminders** go to the holder by email and text message 30 and 7 days before a lot lapses.

## Codes

A code has 16 characters in four groups of four (`K9TM-4WQ2-HX7B-3PRS`), from `23456789ABCDEFGHJKMNPQRSTVWXYZ`: no 0, 1, I, L, O or U. A typed code may have dashes and spaces and any case. The server keeps only the code's keyed hash (`TokenHasher`, the server's token key) for adding, and a sealed copy (AES-256-GCM with a key drawn from the token key) for Resend and the card's picture. The admin shows only the last four (`•••• 7Q4R`); no log carries a code.

A code works once: once added, the card and its lots belong to that account. After 5 wrong codes in an hour, adding waits 15 minutes for that account (`gift_card_adding_paused`, with the time).

Each card also has its own link, `<card id>.<signature>`, signed with the token key. The email's button and the text message open `/<lang>/gift-cards/add/<link>`, which shows the card and adds it after sign-in. The link never shows the code.

## Buying a card

The gift card page is `/<lang>/gift-cards`. The buyer chooses an **occasion**, then one of its **designs**, an amount, and either **Send it to someone** (a name, an email address or mobile number, a message, From, now or on a date and time) or **Give it yourself** (a printable card emailed to the buyer). The page shows a live preview of the card: the design's art with the words laid over it in the page.

The amount is any multiple of 100 in the shop's currency. Its rupee value must lie within Settings › Gift cards' **Other amount** range (₹500 to ₹50,000 by default). In another currency the card holds the rupee value at the day's rate, as every price does: the smallest rupee figure that converts back to the typed amount exactly. A typed amount that isn't a multiple of 100 is refused with the hundreds on either side.

The card goes in the bag as its own line: product `gift-card`, its design as the variation, quantity 1. At checkout it becomes one of the order's `giftCards`, kept apart from the order's lines, so no stock, parcel, tax invoice or return touches it. The order's total counts it (`OrderBalance.giftCardsINR`). A card set for a moment in the past is refused (`gift_card_send_time_past`).

## Issuing and sending

When the order is paid, each bought card is issued: its code, its loaded lot dated by the validity setting, and its sale journal. The shop's payment step issues the cards straight away; the gift card round issues any the shop missed. An order of gift cards alone is then delivered, since there is nothing to ship.

A card to send now goes at once. A card set for a moment goes by a delayed BullMQ job, one per card. The job is kept in Redis, so it survives restarts. Changing the moment replaces the job, and blocking or refunding the card cancels it. The round sends any card a job missed, and a card is never sent twice.

The messages go through the `NotificationPort` as transactional messages:

| Template                                      | To                     | What it carries                                                      |
| --------------------------------------------- | ---------------------- | -------------------------------------------------------------------- |
| `gift_card_received` (email)                  | the recipient          | the card's picture, Add to my account, the code as text, three facts |
| `gift_card_received` (text message)           | the recipient's mobile | who sent it, the amount, the card's link                             |
| `gift_card_to_give` (email)                   | the buyer              | the card's picture, the printable A5 PDF, the code                   |
| `gift_card_reminder` (email and text message) | the holder             | the amount, the last four, the day it ends                           |

### The card face

Every card shows the same face: the admin's previews, the shop's pages, the emailed picture and the printed card.

- **The woven label.** The Brand Kit's full logo sits on a pure white label with two thin gold lines and notched ends. The logo is fitted into the label whole, never cropped. Without a logo, the shop's name is written on the label.
- **"Gift card"** in a soft italic serif (Gelasio, self-hosted by `scripts/self-host-fonts.mjs`), in the card's language: "Gift card" in English, গিফট কার্ড in বাংলা. Bengali letters stay upright.
- **The amount**, and **"For Piya · from Shinjan"** in the same serif (বাংলা: "পাবেন … · দিচ্ছেন …").
- All of these sit inside one side's 42 %: from 7 % to 43 % of the width, or mirrored on the right (57 % to 93 %) when the design's **Words on the card** is Right.
- **The code band.** A frosted strip across the whole bottom shows CARD CODE, the code in four spaced groups, and **Valid till** with the card's last month ("Dec 2027"). Previews and shop pages always show `XXXX XXXX XXXX XXXX`; a card's admin page shows its masked code. Real codes appear only in the email and on the printed card.
- **No occasion name** is printed on the card.
- **Colours** follow the design's text colour. Light gives cream lettering (`#fff6e3`) and a dark band. Dark gives brown-black lettering (`#3b2412`) and a light band.

All measures are in units of 1 % of the card's width, so the face reads the same at any size. `cardFaceBoxes()` in `gift-card-files.ts` gives the label, the logo and the band in pixels for the composed picture. The admin's and the shop's `gift-card-preview.scss` use the same numbers. The safe-zone guides in Add a design draw these places. Their corner note reads "Corners are rounded (80 px); keep important things 120 px away": only the four corner arcs are rounded, and nothing is cut to the guides.

The card's picture (1600 wide) and its A5 PDF are put together when asked, from the art at the version the card was bought with. They are served behind the card's signed link at `GET /gift-cards/card/<link>.png` and `.pdf`, never at a public address. The shop serves the same addresses on its own origin for emails. The picture tool (`GiftCardArtPort.compose`, sharp) lays the face's SVG over the art. It blurs the art under the code band inside the band's rounded shape, and fits the Brand Kit logo (fetched by `DocumentFormatsService.brandLogo()`) into the label. The server draws text with the system's fonts. Georgia and DejaVu are the fallbacks.

## Spending

The checkout's **Your gift cards and wallet** step shows the balance, ticked by default, and each lot it draws ("Card ending 7Q4R … expires 10 Jan, in 34 days"). The step also has a field to add a code. What the lots take is a received payment of its own (method `giftCard`). It has a receipt and the draws it took, and is posted Gift cards outstanding to the order's customer advance. Promotional lots draw only up to the goods, never delivery. Their share is spread over the goods lines' coupon share, so the invoice shows it as a discount, and is kept on the order as `giftCardDiscounts`. Every lot is taken off with a conditional update inside the order's own transaction, so two orders can never spend the same rupee (`gift_card_balance_changed`).

## Refunds

| Refund                                        | How the gift card share comes back                                                                                                                                                                      |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cancel and refund (refund vouchers)           | each gift card payment gets its own voucher, `how: gift_card`, posted customer advance to Gift cards outstanding                                                                                        |
| Credit note Refund now                        | the share split by how the order was paid comes back on its own voucher (Sundry debtors to Gift cards outstanding); `refundSplit` shows each way's paid and back amounts and the new lots for the popup |
| An order never paid                           | the same lots, their own days; the payment is void and its receipt reversed                                                                                                                             |
| A bought card within 7 days (Refund to buyer) | the card's lot is emptied and its sale undone; the money goes back through the order's own payments with RF vouchers (`reason: gift_card_refunded`)                                                     |

A refund spreads over the payment's draws, the latest expiry first, never more than each draw paid less what came back before. Each part becomes a new lot on the card it came from, on its holder's account. The lot's "why" records the rule that set its day: `grace`, `card_date` or `once`.

## The books

| Event                                   | Posting                                                                                          |
| --------------------------------------- | ------------------------------------------------------------------------------------------------ |
| A card sold                             | Customer advances → **Gift cards outstanding** (no GST: a voucher is not a supply until used)    |
| A card used                             | the receipt: Gift cards outstanding → customer advance; the tax invoice is the sale with its GST |
| A refund back to a card                 | the voucher or credit note credits Gift cards outstanding again, as a new lot                    |
| A lot's last day passes with money left | Gift cards outstanding → **Gift cards lapsed** (indirect incomes), one journal per day           |
| A promotional card                      | nothing at issue; a discount on the invoice when used                                            |

The two ledgers come with **CH-COMMON v12**. Books set up earlier get each one the first time it is used, so no migration is needed. A whole-business balance sheet adds a check: the open lots on its day (promotional lots left out) against the Gift cards outstanding ledger, "agrees" or apart by how much. The GST and expiry questions are with the CA in round 2 (B4.1–B4.2, A1.8, A2.1–A2.2).

## The admin

| Screen                                                                                                              | Where                                  | Permission                                  |
| ------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | ------------------------------------------- |
| Gift cards list: tiles (outstanding, expiring in 30 days, lapsed this year, sold this month), filters, masked codes | Customers › Gift cards (`/gift-cards`) | `customer.index`                            |
| One card: its lots with "why that date", its statement with vouchers, Resend, Block, Refund to buyer                | `/gift-cards/:id`                      | `customer.index`; actions `customer.update` |
| Issue a promotional card                                                                                            | on the list                            | `gift_card.promo`                           |
| Settings › Gift cards                                                                                               | `/setting/gift-cards`                  | `setting.index` / `setting.edit`            |
| Products › Gift card: Occasions and designs, Add an occasion (with the season), Add a design, Add designs in bulk   | `/product/gift-card/occasions`         | `product.index` / `product.edit`            |
| Products › Gift card › Amounts and rules (Settings › Gift cards' form)                                              | `/product/gift-card/amounts`           | `setting.index` / `setting.edit`            |
| Products › Gift card › Sold cards (Customers › Gift cards' list)                                                    | `/product/gift-card/sold`              | `customer.index`                            |

**Products › Gift card has real tabs.** The tab bar stays, and each tab opens inside the page at its own address, so refresh, Back and links land on the tab. Each tab shows a section built once: the Amounts and rules tab is Settings › Gift cards' own form, and the Sold cards tab is Customers › Gift cards' own list. Those two menu entries still open the same components on their own pages. A tab is hidden from a person without its permission. `/product/gift-card` opens the first tab the person may open.

**Settings › Gift cards.**

- **Valid for** is a full-width choice of 12, 24 or 36 months.
- **Amounts offered** is a chip field. Each amount is a chip with × to remove it. Add amount takes a typed amount on Enter or when the box loses focus; "20,000" is one amount. There are at most 8 amounts, and Save checks the hundreds rule and the range.
- **Reminders** (30 and 7 days before a card lapses) and **Refund grace** (90 days, the owner's rule) are fixed rules, shown as plain text.
- **Who may issue promotional cards** names the permission, Issue promotional gift cards, and links to Roles.

**Occasions and designs.** The gift card product has two levels. An **occasion** has its names in English and বাংলা, its kind (festival, life event or any time), its **First in the shop** window (a first and last day, and **Every year**), its order and whether it is live. A **design** belongs to an occasion. It has its art, an optional name of its own, light or dark text, the side its words sit on (**Words on the card**: Left, the default, or Right for art whose calm space is on the right), its order and whether it is live. The side goes with the design to the shop's page, the bag, the order and the sold card. Edit the design picks the occasion with the theme's search-select. `node scripts/check-gift-card-words-side.mjs [folder] [--all]` reads each design picture's words area on both sides. It lists the designs whose words would sit on busy art (a luminance spread of 0.18 or more, the same rule as Add a design, or dense edges), with the other side's reading. It changes nothing; on 11 Dec 2026 none of the 240 Codex designs was busy on the left. The shop lists live occasions that have at least one live design with art: those in season first, then the rest, each in the admin's order.

**A design's art** goes in two steps: `POST /admin/gift-card-designs/designs/:id/art/upload` gives a private upload address, and `POST …/art` checks the file and makes it the design's new art. The checks are: a real PNG or JPG, at most 10 MB, at least 2048 wide, and the card's shape (2048 × 1292, 1.585 : 1) within 1%. A larger picture is scaled down to exactly 2048 × 1292. The original is kept privately and the master at full quality. Sizes are made at once: 1024, 512 and 256 wide in AVIF and WebP, and a 1600-wide JPEG for emails. Each save is a new version. A card keeps the version it was bought with. **Add designs in bulk** files pictures named like `saha-textile-gift-card-01-durga-puja-2.png` under the occasion whose English name matches (`durga-puja`), in that order. Apostrophes and anything in brackets are left out of the match: `mothers-day` is "Mother's Day", `holi` is "Holi (Dol)".

## The data

| Collection                             | One document                                                                                                                                |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `giftCards`                            | a card: code hash and sealed copy (never returned), buyer, holder, design version, status, days, money left in paise                        |
| `giftCardLots`                         | a dated lot (loaded, refund or promotional), money in paise, why its day, reminders sent                                                    |
| `giftCardEntries`                      | every move (sold, added, spent, given back, refund, expired, blocked, refunded to its buyer, promotional issued), one per document and kind |
| `giftCardOccasions`, `giftCardDesigns` | the gift card product's two levels                                                                                                          |
| `giftCardSettings`                     | Settings › Gift cards                                                                                                                       |
| `giftCardWrongCodes`                   | wrong codes tried, removed by themselves after two hours                                                                                    |

The gift card round runs every five minutes. It issues cards for orders paid any other way, sends cards whose moment has come, lapses lots past their last day, sends the 30- and 7-day reminders, and brings card chips that passed their day up to date. Every step is safe to repeat.

## Routes

The routes and their permissions are listed under **Gift card routes** in the [route inventory](/api/route-inventory).
