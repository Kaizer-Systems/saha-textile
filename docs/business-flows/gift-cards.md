---
title: Gift cards
description: How gift cards are bought, sent, added and spent, how their dated lots expire and come back on a refund, what the books post, and how the gift card product's occasions and designs are kept.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2027-01-02'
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
    - packages/adapters-db-mongo/src/models/guarded-indexes.ts
    - packages/adapters-db-mongo/src/release/gift-card-line-key.ts
    - apps/api/src/returns/gift-card-buyer-refund.ts
    - apps/api/src/shop-checkout/shop-checkout.service.ts
    - apps/api/src/returns/refund-vouchers.service.ts
    - apps/api/src/returns/returns.service.ts
    - apps/api/src/ledger/books-posting.ts
    - apps/storefront/src/app/pages/gift-cards/index.page.ts
    - apps/storefront/src/app/pages/account/gift-cards.page.ts
    - apps/storefront/src/app/pages/gift-cards/add/[link].page.ts
    - apps/storefront/src/app/features/shop/checkout/checkout-gift-cards/checkout-gift-cards.ts
    - e2e/gift-cards.admin.spec.ts
    - apps/admin/src/app/features/gift-cards/gift-cards-list.ts
    - apps/admin/src/app/features/product/gift-card/gift-card-product.ts
    - apps/admin/src/app/features/product/gift-card/gift-card-tabs.ts
    - apps/admin/src/app/shared/ui/gift-card-preview/gift-card-preview.ts
    - apps/storefront/src/app/shared/ui/gift-card-preview/gift-card-preview.ts
    - apps/storefront/src/app/features/shop/gift-cards/gift-card-page.ts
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
- **Promotional cards** are issued only by people with **Issue promotional gift cards** (`gift_card.promo`), each with a reason in the edit log. The last day is picked in the calendar: today or later in India, and at most 36 months ahead, which is the longest validity a sold card can have. The API judges it again (`giftCard.expiresOn`, see [Date rules](../admin/date-rules.md)). A card issued before with a later last day keeps it. When used they are a discount on the goods, never a payment, and they get no grace.
- **A buyer may have the money back** on a card they bought until it goes to the person it is for and for 7 days after, only while nobody has added it. A card for the buyer to give counts from the day it was bought. The gift card page says so before paying.
- **An order of gift cards alone** has nothing to pack. It stays Placed until its last card has gone, then it is Delivered. When every card's money goes back before any stands, it is Cancelled. A card stopped before it went is still owed, so its order waits. The order is left out of To pack, of orders waiting for a place and of customer money held.
- **Reminders** go to the holder by email 30 and 7 days before a lot lapses. A reminder whose day was missed still goes on a later day, until the next reminder takes its place or the lot ends; money that came to the account after a reminder's own day skips that one. A lot is marked only when its reminder went. When none could go, the lot keeps the day and the reason (`reminderHeld`: the holder has no address, the message is switched off, or the provider did not take it) and is tried again the next day.
- **The card always goes by email and by SMS.** The buyer types the recipient's email address and mobile number, both required. The email always goes, and the SMS goes too, to a mobile in any country. The reminders go by email, and by SMS to the holder's account mobile, in India or abroad. The SMS carries the card's link, never its code. An SMS goes only once its template has an MSG91 ID in Settings › Notifications; without one the card goes by email only (see [Issuing and sending](#issuing-and-sending)).

## Codes

A code has 16 characters in four groups of four (`K9TM-4WQ2-HX7B-3PRS`), from `23456789ABCDEFGHJKMNPQRSTVWXYZ`: no 0, 1, I, L, O or U. A typed code may have dashes and spaces and any case. The server keeps only the code's keyed hash (`TokenHasher`, the server's token key) for adding, and a sealed copy (AES-256-GCM with a key drawn from the token key) for Resend and the card's picture. The admin shows only the last four (`•••• 7Q4R`); no log carries a code.

A code works once: once added, the card and its lots belong to that account. After 5 wrong codes in an hour, adding waits 15 minutes for that account (`gift_card_adding_paused`, with the time).

Each card also has its own link, `<card id>.<signature>`, signed with the token key. The email's button and the SMS's link open `/<lang>/gift-cards/add/<link>`, which shows the card and adds it after sign-in. The link never shows the code.

## Buying a card

The gift card page is `/<lang>/gift-cards`. The buyer chooses an **occasion**, then one of its **designs**, an amount, and either **Send it to someone** (a name, their email address, their mobile number, a message, From, now or on a date and time) or **Give it yourself** (a printable card emailed to the buyer). The page shows a live preview of the card: the design's art with the words laid over it in the page.

**Their email address and their mobile number, both required.** "Their email address" takes an email address only; a mobile number in its place is refused (`gift_card_recipient_contact_needed`). "Their mobile number" has the address form's country code picker (flag and code, India first, +91 chosen, without the [countries we don't offer](../admin/countries-not-offered.md)) and is kept as the address book keeps a mobile: calling code and number (`recipientMobile`, `PhoneNumberInput`). Under it, with +91: "10 digits. They also get an SMS with the link to their card."; with another code: "They also get an SMS with the link to their card." The page and the server check it: none typed (`gift_card_recipient_mobile_needed`), with +91 not 10 digits starting 6 to 9 (`gift_card_recipient_mobile_india`), with another code a length that country's numbers don't have, from the address book's country data (`gift_card_recipient_mobile_abroad`; a code the data doesn't know is let through, as the address book does). A number of a country we don't offer is refused with `country_not_offered` ("We don't offer San Marino."). The number is used only for this card's SMS.

At checkout the order's card keeps the mobile as E.164 (`+919830012345`), and the card copies it when it is issued. Both are kept as issued on purpose: nothing refreshes them. A stored card that holds only one of the two, a mobile number with no email address or an email address with no mobile number, still reads. A bag line without a mobile number, or with a mobile number in place of the email, shows as unavailable and blocks Pay until it is removed and chosen again, so no card is paid for that could never arrive.

The amount is any multiple of 100 in the shop's currency. Its rupee value must lie within Settings › Gift cards' **Other amount** range (₹500 to ₹50,000 by default). In another currency the card holds the rupee value at the day's rate, as every price does: the smallest rupee figure that converts back to the typed amount exactly. A typed amount that isn't a multiple of 100 is refused with the hundreds on either side.

The card goes in the bag as its own line: product `gift-card`, its design as the variation, quantity 1. At checkout it becomes one of the order's `giftCards`, kept apart from the order's lines, so no stock, parcel, tax invoice or return touches it. The order's total counts it (`OrderBalance.giftCardsINR`).

**The day it goes.** A card can be set to go at any moment still to come, up to the end of the ninetieth day from today in India. Where the company's **Planning horizon** ([Settings › Date rules](../admin/date-rules.md)) ends sooner, that day holds. The day and the time are picked, never typed, from the shop's own calendar and time list. The calendar ends on that day (`sendUntil` on the page's own answer) and names its first and last day under the month, with "up to 90 days ahead" when that is what ends it (`sendWithinDays`); the times are India's, every 15 minutes. Today's list starts at the next one still to come, by the server's clock, and in the last quarter hour of a day the calendar starts at tomorrow. A time that passes while the page is open is said at once ("That time has passed. Pick a time to come.") and the card stays out of the bag until another is picked. The server asks the same rule (`giftCard.sendAt`) when the card goes in the bag, each time the bag is read and again at the checkout, so a card that lay in the bag is judged by the day of its order. A moment gone is refused with `gift_card_send_time_past`, one past the ninetieth day with `date_beyond_own_limit`, and one past a shorter planning horizon with `date_beyond_horizon`. An order that is placed keeps its moment, and its card goes then.

## Issuing and sending

When the order is paid, each bought card is issued: its code, its loaded lot dated by the validity setting, and its sale journal. The shop's payment step issues the cards straight away; the gift card round issues any the shop missed. An order of gift cards alone is delivered once its last card has gone, since there is nothing to ship; the round closes one the shop missed.

**One card per bought line.** A card is issued once, however many callers reach the order at the same moment: the payment that placed it, or the round in any API copy. An issuer first claims the order for two minutes (`giftCardIssueClaimUntil` on the order) and gives the claim back when it is done; an issuer that finds the order claimed leaves it. The unique key `sold_card_order_line` (order and line, for live sold cards: neither blocked nor refunded) holds even if two issuers meet. Each card is written inside its issue's transaction. An issuer that finds the line's card already made, or that the key refuses, returns that card and marks, sends and books nothing. So there is one code, one message and one sale journal per line. The `gift-card-line-key` release step builds the key once no order line holds two live cards. Until then it lists each such line, with the card the order keeps, in the release's output and in Governance › Audit (`giftCard.issued_twice`). Block the extra card and reverse its sale journal, and the next release builds the key ([Release steps](../deployment/release-steps.md#gift-cards-and-coupon-counts)).

A card to send now goes at once. A card set for a moment goes by a delayed BullMQ job, one per card. The job is kept in Redis, so it survives restarts. Changing the moment replaces the job. When it is due the card is read again, and one that was blocked or refunded meanwhile isn't sent. The round sends any card a job missed, also one the queue couldn't take while Redis was away, and a card is never sent twice.

The messages go through the `NotificationPort` as transactional messages:

| Template                     | To                                       | What it carries                                                      |
| ---------------------------- | ---------------------------------------- | -------------------------------------------------------------------- |
| `gift_card_received` (email) | the recipient                            | the card's picture, Add to my account, the code as text, three facts |
| `gift_card_received` (SMS)   | the recipient's mobile, any country      | the sender's first name, the amount, the card's link                 |
| `gift_card_to_give` (email)  | the buyer                                | the card's picture, the printable A5 PDF, the code                   |
| `gift_card_reminder` (email) | the holder                               | the amount, the last four, the day it ends                           |
| `gift_card_reminder` (SMS)   | the holder's account mobile, any country | the amount, the day it ends, the link to My account › Gift cards     |

The SMS follow their DLT templates word for word (Service Implicit, header SAHAT): `gift_card_received` (DLT 1777179800789709626) reads `Saha Textile: {#var#} has bought you a gift card of Rs {#var#}. See your card: {#var#} It is also in your email.` and gets `from_name`, `amount`, `link`; `gift_card_reminder` (DLT 1777179800802148133) reads `Saha Textile: Rs {#var#} of your gift card balance expires on {#var#}. See your balance: {#var#} You added this card to your account.` and gets `amount`, `until`, `link`.

- **The sender's name** (`smsName`) is the first word of the card's From name in English letters and digits only, up to 30 characters (DLT's letters-and-digits variable takes no spaces, and a Bengali name would make the SMS Unicode). With none left it is the buyer's name done the same way; with none left again no SMS goes, and the email still does.
- **Amounts** are whole rupees (DLT's numeric variable). **The day** is written without spaces, `10Jan2027` (`smsDay`); the email keeps `10 Jan 2027`.
- **The link** is the whole address; MSG91 shortens it (`short_url`).
- **The email decides.** A card counts as sent when its email went; the SMS goes beside it and a failed SMS changes nothing. A reminder counts when either went. Each message has its own key (`giftCard:<id>:sms:first`, `giftCardLot:<id>:remind:<days>:sms`), so it is never sent twice. **Resend** has a key for each press: the card goes again every time staff ask for it, and once for one press.
- **Switching the SMS on.** Migration 0031 creates both SMS rows in Settings › Notifications with their DLT IDs and no MSG91 ID. A send from a row without an MSG91 ID fails as "Provider template id missing", so every gift card goes by email only until each template is added to MSG91 and its MSG91 ID is entered on its row.

A card with no email address to go to is not sent. The round leaves it out of the cards due (`dueToSend`), so it never takes another card's place, and Resend says it could not be sent, and writes nothing in the edit log. No status marks such a card.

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

The card's picture (1600 wide) and its A5 PDF are put together when asked, from the art at the version the card was bought with. They are served behind the card's signed link at `GET /gift-cards/card/<link>.png` and `.pdf`, never at a public address. The shop serves the same addresses on its own origin for emails. The picture tool (`GiftCardArtPort.compose`, sharp) lays the face's SVG over the art. It blurs the art under the code band inside the band's rounded shape, and fits the Brand Kit logo (fetched by `DocumentFormatsService.brandLogo()`) into the label. The server draws text with the system's fonts, and the image installs the documents' own for it: Public Sans, Noto Sans Bengali and Gelasio (which stands in for Georgia), with DejaVu Sans Mono for the code. Each copy of the API puts one card together at a time, and has one A5 print drawn at a time; an email's picture never waits for a print's drawing. Of twenty emails opened at the same moment the last has its picture after 5 seconds, and each print takes about one. The shop's server waits 15 seconds and then answers "This gift card is not available."; a card whose reader has gone by then isn't made any more. Opening it again makes it.

## Spending

The checkout's **Your gift cards and wallet** step shows the balance, ticked by default, and each lot it draws ("Card ending 7Q4R … expires 10 Jan, in 34 days"). The step also has a field to add a code. What the lots take is a received payment of its own (method `giftCard`). It has a receipt and the draws it took (the receipt's number is counted in the series of the GST registration of the place the order goes from, or the home registration when it has none), and is posted Gift cards outstanding to the order's customer advance. Promotional lots draw only up to the goods, never delivery. Their share is spread over the goods lines' coupon share, so the invoice shows it as a discount, and is kept on the order as `giftCardDiscounts`. Every lot is taken off with a conditional update inside the order's own transaction, so two orders can never spend the same rupee (`gift_card_balance_changed`). What the shopper's own unpaid shop order drew still counts as theirs at the next checkout ([The balance the shopper already used](/business-flows/checkout#the-balance-the-shopper-already-used)).

## Refunds

| Refund                                                      | How the gift card share comes back                                                                                                                                                                                                                                                                                                         |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Cancel and refund (refund vouchers)                         | each gift card payment gets its own voucher, `how: gift_card`, posted customer advance to Gift cards outstanding                                                                                                                                                                                                                           |
| Credit note Refund now                                      | the share split by how the order was paid comes back on its own voucher (Sundry debtors to Gift cards outstanding); `refundSplit` shows each way's paid and back amounts and the new lots for the popup                                                                                                                                    |
| An order never paid                                         | the same lots, their own days; the payment is void and its receipt reversed                                                                                                                                                                                                                                                                |
| A bought card, up to 7 days after it goes (Refund to buyer) | the card's lot is emptied and its sale undone; the money goes back through the order's own payments with RF vouchers (`reason: gift_card_refunded`)                                                                                                                                                                                        |
| The order that bought a card is cancelled                   | a card nobody has added and with all its money still on it is undone, whatever its age, and its money goes back with the order's refund; a card someone has added, or with any money spent, stays with its holder and its money is not refunded (`giftCardUndoneOnCancel`; undoing such a card is refused with `gift_card_kept_on_cancel`) |

A refund spreads over the payment's draws, the latest expiry first, never more than each draw paid less what came back before. Each part becomes a new lot on the card it came from, on its holder's account, with its own line in the card's history, also when two parts end on the same day. The lot's "why" records the rule that set its day: `grace`, `card_date` or `once`.

**Promotional money on a cancel or a return.** Promotional money spent at checkout is a discount on the goods (`giftCardDiscounts`), never a payment, so no refund voucher carries it. It comes back to the **same** card as a new **promotional** lot, usable until the date of the lot it was drawn from (`why: promotional`), never a fresh year and never the 90-day grace. When that date has already passed on the day, nothing usable can come back, and the share is recorded as ended. Nothing is posted: the books never held it. Each part is kept on the order (`promoBacks`, with each draw's `refundedINR`) in the same transaction as the lot, and its statement entry is marked promotional, so the balance sheet's gift card check leaves it out.

| When                                                               | What comes back                                                                                                                                                                          |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The whole order cancelled (the status menu, or Cancel and refund)  | all of the promotional money still out, in the cancel's own transaction                                                                                                                  |
| Cancel pieces still waiting                                        | the share of every piece cancelled, in the cancel's own transaction; for pieces on a tax invoice it is named for their credit note                                                       |
| Money held for pieces a stock-out note left out, given back        | the share of those pieces (never supplied, so as on a cancel); they stay on the order's lines with their value                                                                           |
| A credit note's refund                                             | the share of its pieces (returned, never delivered, lost or damaged); pieces cancelled before they left got theirs from the cancel, and a price agreed lower gives none                  |
| A credit note of ₹0 is issued (a discount paid the pieces in full) | the share of its pieces, with the note itself, as no refund follows it                                                                                                                   |
| Reverse this refund                                                | its promotional lots taken back while unspent; refused with `gift_card_spent` once any of it is spent; the share of pieces cancelled before they left stays back, as they stay cancelled |
| A debit note undoes the credit note, or the note is cancelled      | what is still on its promotional lots taken back, the share a cancel gave for the note's pieces included; never refused, what was spent stays with the buyer                             |
| The same pieces credited again after a debit note                  | their share less what the buyer had spent of it: with the refund, or with the note itself when no money is left to refund                                                                |

When only a part could be taken back, its row in `promoBacks` becomes two: the part taken, marked undone, and the part that was spent, which stands. The card's `refund_undone` entry carries what was missing in `notTakenINR`, its history reads "…; ₹400.00 could not be taken back", and the edit log of the credit note names both amounts. An entry that took nothing is on the card's history only, not on its holder's statement.

A part's share is what promotional money paid of its pieces. Checkout spreads that money over the lines in proportion to what each costs after its coupons, and keeps each line's part on it (`promoINR`, a part of the line's `couponINR`), 0 where it paid nothing. So a piece a coupon paid in full gives no promotional money back, also when nothing was left to pay on the order. A cancel shrinks the figure with its line, and a set's figure stands on its pieces. The order page's Summary adds it up for the lines as they stand, as its Subtotal and its coupons do, and shows beneath what has been given back (`promoOfLinesINR`; where the lines have no such figure, what was used less the shares of the pieces cancelled). An order whose lines have no such figure, placed before lines carried it, is measured by what its pieces cost the buyer instead (`promoMeasure`). Either way the share is the promotional money still out in proportion to what the order's lines still carry. A line's pieces are counted on from those whose share went back before (`promoBefore`), and the last pieces promotional money paid anything of take all that is out (`promoSharePaise`), so once every piece is back nothing is left behind, not even a paisa. Cancelled pieces are measured on the lines as they were before the cancel. What a debit note takes back for cancelled pieces is out again, but the pieces still on the order never get it (`promoCarryingPaise`), so whatever is cancelled, returned and undone, never more comes back than was used. A credit note for cancelled pieces that has no share on record (made before the cancel gave it) gives it with its refund.

Gift card and wallet refund vouchers are never paid by bank transfer or tried again at a gateway (`refund_voucher_to_balance`).

**Cancel and refund on the order page.** The admin order (`AdminOrderDetail.giftCardRefunds`) carries, for each received gift card payment, the new lots a full refund would make today, each with its day and why. Update status › Cancelled shows the refund as the table of the credit note's Refund now (Paid by · Paid · Back · Goes to), one row per payment: a row per card, "Back to the card, usable until …" with the reason; one row for each rupee payment, back its own way for its own share, its underlined **Change** link offering a bank transfer, cash, or the shop wallet when the buyer asked ([Refund vouchers](../accounts/refund-vouchers.md#the-refund-table-each-payment-back-its-own-way)); a row for the wallet's own share, back to the wallet; and a row for PayPal money, to the customer's wallet in rupees. Card, wallet and PayPal rows have no Change. A line under it gives each way's share ("Each method gets back the share it paid: ₹750 of ₹750 is 100%"). Cancelling waiting pieces shows the same table with the pieces' share, and Start a return's Refund to shows it with the picked pieces' value, the card's row saying the money comes back when the credit note is refunded. The gift card share is never shown as paid by hand and never asks for a bank or a UTR.

The write names each rupee payment's way back (`refund: { how: 'each', payments }`). When there is no rupee money (gift cards paid all of it, with any wallet share), the popup sends `refund: { how: 'gift_card' }`. The API refuses any other way then (`refund_gift_card_goes_back_to_card`), and refuses `gift_card` while rupee money still needs a way (`refund_gift_card_rest_needs_a_way`), both before anything is cancelled. Start a return offers a choice only in the rupee row.

## The books

| Event                                    | Posting                                                                                                                                                                              |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A card sold                              | Customer advances → **Gift cards outstanding** (no GST: a voucher is not a supply until used)                                                                                        |
| A card used                              | the receipt: Gift cards outstanding → customer advance; the tax invoice is the sale with its GST                                                                                     |
| A refund back to a card                  | the voucher or credit note credits Gift cards outstanding again, as a new lot                                                                                                        |
| A lot's last day passes with money left  | Gift cards outstanding → **Gift cards lapsed** (indirect incomes), one journal per day; what lapses for a day later (an unpaid order's money given back after it) gets a further one |
| A promotional card                       | nothing at issue; a discount on the invoice when used                                                                                                                                |
| Promotional money given back on a cancel | nothing: a promotional lot on the card, never money                                                                                                                                  |

The two ledgers come with **CH-COMMON v12**. Books set up from an earlier chart version get each one the first time it is used, without a migration. A whole-business balance sheet adds a check: the open lots on its day (promotional lots left out) against the Gift cards outstanding ledger, "agrees" or apart by how much.

## On the shop

**The gift card page** (`/<lang>/gift-cards`) draws the card beside the form, with the face described above. Until the buyer types, the card reads **"For Piya · from Shinjan"**, and the name and From boxes show Piya and Shinjan as their placeholders. Each letter typed replaces the sample on the card at once; clearing a box brings the sample back. The code band always shows `XXXX XXXX XXXX XXXX` and the month a card bought today lasts until. On a বাংলা page the card reads "পাবেন Piya · দিচ্ছেন Shinjan" in Bengali letters drawn upright. **Add to Cart** opens the bag; **Buy Now** goes straight to checkout.

**The bag** shows a card as its own line, worded by how it goes: "Gift card · ₹2,500 for Megha, sent once paid", or with the day it is sent, or for the buyer to give. A bag of gift cards alone has no delivery charge, and the balance never pays it, so it is paid at the gateway like any order.

**Adding a card.** The card's link opens `/<lang>/gift-cards/add/<link>`: the card with who sent it, their message and the day it lasts until, and **Add ₹… to my account**. A guest who presses it signs in and comes back to the same page, where the card is added without a second press ("₹2,500 added, usable until 12 Dec 2027"). A card already added, stopped or expired says so instead of the button. A code can also be typed in the account page's **Add a gift card** box or in the checkout's gift card step.

**Paying with cards.** The checkout's gift card step (see Spending) lists the cards it draws. When the gift card balance, with the wallet, pays the whole order, Pay places it at once with no gateway and shows the paid view. The order page then lists what the balance paid and from which cards ("Gift card balance · cards ending 7Q4R ₹750"), what any refund gave back and until when, and the cards bought on the order.

**Gift cards and wallet** (`/<lang>/account/gift-cards`) shows the gift card balance with the next lapse ("₹1,750 expires 12 Dec, in 365 days") beside the wallet. **My gift cards** lists every lot: a card ("Card ending 7Q4R · from Harsh") or a refund lot ("Refund from order ST-…"), a bar of what is left, and its chip: amber "expires …", green "usable until …" for a refund lot, grey once used up, expired or stopped. **Statement** lists every move with the balance after it, can be narrowed to one card, and downloads as PDF or Excel.

## The admin

| Screen                                                                                                              | Where                                  | Permission                                                                            |
| ------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------- |
| Gift cards list: tiles (outstanding, expiring in 30 days, lapsed this year, sold this month), filters, masked codes | Customers › Gift cards (`/gift-cards`) | `customer.index`                                                                      |
| One card: its lots with "why that date", its statement with vouchers, Resend, Block, Refund to buyer                | `/gift-cards/:id`                      | `customer.index`; Resend and Block `customer.update`; Refund to buyer `refund.action` |
| Issue a promotional card                                                                                            | on the list                            | `gift_card.promo`                                                                     |
| Settings › Gift cards                                                                                               | `/setting/gift-cards`                  | `setting.index` / `setting.edit`                                                      |
| Products › Gift card: Occasions and designs, Add an occasion (with the season), Add a design, Add designs in bulk   | `/product/gift-card/occasions`         | `product.index` / `product.edit`                                                      |
| Products › Gift card › Amounts and rules (Settings › Gift cards' form)                                              | `/product/gift-card/amounts`           | `setting.index` / `setting.edit`                                                      |
| Products › Gift card › Sold cards (Customers › Gift cards' list)                                                    | `/product/gift-card/sold`              | `customer.index`                                                                      |

**Products › Gift card tabs.** Each tab opens inside the page, under the tab bar, at its own address, so refresh, Back and links land on the tab. A section exists once and is shown in both places: the Amounts and rules tab is Settings › Gift cards' own form, and the Sold cards tab is Customers › Gift cards' own list. Those two menu entries open the same components on their own pages. A tab is hidden from a person without its permission. `/product/gift-card` opens the first tab the person may open.

**Settings › Gift cards.**

- **Valid for** is a full-width choice of 12, 24 or 36 months.
- **Amounts offered** is a chip field. Each amount is a chip with × to remove it. Add amount takes a typed amount on Enter or when the box loses focus; "20,000" is one amount. There are at most 8 amounts, and Save checks the hundreds rule and the range.
- **Reminders** (30 and 7 days before a card lapses) and **Refund grace** (90 days) are fixed rules, shown as plain text.
- **Who may issue promotional cards** names the permission, Issue promotional gift cards, and links to Roles.
- **Save** goes through only from the settings the page was filled from: `PUT /admin/gift-cards/settings` names their `updatedAt` (`expectedUpdatedAt`, null before the first Save), and an older one is refused with "Someone else saved this first. Reload to see their changes." What was typed stays on the page.

**The holder's name.** Customers › Gift cards and a card's page show the name the holder's account has now, and the search finds a card by it. The card itself keeps the name of the day it was added (`heldBy.name`): it is shown once the account is deleted, and the search still finds the card by it.

**Occasions and designs.** The gift card product has two levels. An **occasion** has its names in English and বাংলা, its kind (festival, life event or any time), its **First in the shop** window (a first and last day, and **Every year**: without it the two days lie no further ahead than the planning horizon, `occasionSeason.from` and `occasionSeason.to`; with it only their day and month count, so any day is right), its order and whether it is live. A **design** belongs to an occasion. It has its art, an optional name of its own, light or dark text, the side its words sit on (**Words on the card**: Left, the default, or Right for art whose calm space is on the right), its order and whether it is live. The side goes with the design to the shop's page, the bag, the order and the sold card. Edit the design picks the occasion with the theme's search-select. A change of an occasion, a design or their order names the copy it was made from, and is refused (`409 stale_revision`) when somebody else has saved it since. `node scripts/check-gift-card-words-side.mjs [folder] [--all]` reads each design picture's words area on both sides. It lists the designs whose words would sit on busy art (a luminance spread of 0.18 or more, the same rule as Add a design, or dense edges), with the other side's reading. It changes nothing. The shop lists live occasions that have at least one live design with art: those in season first, then the rest, each in the admin's order.

**A design's art** is saved with the design. `POST /admin/gift-card-designs/art/upload` gives a private upload address, the browser puts the file there, and the design's own save (`POST` or `PUT …/designs`) names it as `artKey`. The API checks the file, makes its sizes and saves the design and its art in one database step, so a design is never saved without the picture chosen for it. A change names the copy it was made from, and an older one is refused (`stale_revision`). When a save fails, the files made for it are deleted; the upload stays, and Save pressed again uses it. A save takes an upload for 23 hours after it was stored, and the nightly clean-up deletes one that no save took once it is a day old. The checks are: a real PNG or JPG, at most 10 MB, at least 2048 wide, and the card's shape (2048 × 1292, 1.585 : 1) within 1%. The API makes the sizes in its own memory, so a picture must fit there: at most 50 megapixels. One written in passes (a progressive JPEG, an interlaced PNG) can only be unpacked whole and may take 48 MB unpacked: 16 megapixels of a JPEG as cameras write it (4:2:0), 8 of one saved with all its colour (4:4:4), or 12 of a PNG with transparency. Anything more is refused as too large, as a file over 10 MB is, and such a file isn't read at all. Each copy of the API makes one picture at a time; the others wait their turn. A larger picture is scaled down to exactly 2048 × 1292. The original is kept privately and the master at full quality. Sizes are made at once: 1024, 512 and 256 wide in AVIF and WebP, and a 1600-wide JPEG for emails. Each picture is a new version, kept at an address of its own. A card keeps the version it was bought with. **Add designs in bulk** files pictures named like `saha-textile-gift-card-01-durga-puja-2.png` under the occasion whose English name matches (`durga-puja`), in that order. A picture that could not be added says why on its row, and **Add** pressed again tries only those. Apostrophes and anything in brackets are left out of the match: `mothers-day` is "Mother's Day", `holi` is "Holi (Dol)".

**A refused step.** Each gift card page, and the admin's error notice, says in the reader's language why a step was refused: a card already blocked or refunded, a refund to the buyer whose days are over or whose payments can't carry it, a last day that has passed, a picture that is no PNG or JPG, too large or not the card's shape. The words are `gc_refusal_<code>`, read by `giftCardRefusal` (`apps/admin/src/app/core/gift-cards/gift-card-refusal.ts`); a refusal of the books (a locked month) keeps the books' words.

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

## Tests

The shop's gift card code is covered by its unit specs (`apps/storefront/src/app/**/gift-card*.spec.ts`, the checkout, cart, order page and account specs) as part of `pnpm coverage -- storefront`. The browser test `e2e/gift-cards.admin.spec.ts` runs the whole life of one card on the shop and the admin: the page's sample names in English and বাংলা, buying a card for someone and paying at the gateway, the card issued and listed in Customers › Gift cards, the recipient adding it from its link as a guest, spending it on an order the balance pays in full, and staff cancelling that order so the money comes back as a refund lot.

The paid steps need the gateway simulator (`packages/gateway-simulator`): start it with the API's address, start the API with the settings it prints, and give the browser test its address as `E2E_GATEWAY_SIMULATOR_URL`. Without it those steps are skipped with that reason, and only the page's own checks run. The test sets up what it needs through the admin API, each step checked first: the books, a warehouse that ships online orders, a bank for the gateway, CCAvenue switched on, and an occasion with one design. The design's art is a stand-in row, since the test stack has no media storage. The card's link is signed as the API signs it, so the test reads the stack's `CSRF_SECRET` from its environment.

## Routes

The routes and their permissions are listed under **Gift card routes** in the [route inventory](/api/route-inventory).
