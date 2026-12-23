---
title: Marketing Consent
description: How the shop collects, keeps and withdraws each person's consent to offers by email and SMS, the stop links in every offer, the newsletter for guests, activation of accounts staff create, and coupons only for people who get offers.
status: implemented
audience: [frontend, backend, operator]
last_verified: '2026-12-23'
source_of_truth:
    - packages/contracts/src/marketing-consent.ts
    - packages/core-domain/src/consent
    - packages/core-domain/src/templates/promotional-hours.ts
    - packages/adapters-db-mongo/src/models/marketing-consent.model.ts
    - packages/adapters-db-mongo/src/repositories/marketing-consent.repository.ts
    - apps/api/src/consent
    - apps/api/src/auth/activation.service.ts
    - apps/api/src/events/event-messenger.ts
    - apps/api/src/events/held-offer-sms.job.ts
    - packages/adapters-db-mongo/src/models/held-offer-sms.model.ts
    - packages/adapters-db-mongo/src/repositories/held-offer-sms.repository.ts
    - apps/storefront/src/app/core/consent
    - apps/storefront/src/app/features/page/offers-links
    - apps/storefront/src/app/features/auth/verify-email
---

# Marketing consent

The owner approved the consent brief on 23 Dec 2026. The shop keeps its own record of each person's yes and no to
offers, because DLT has no consent template for promotional SMS: our records are the consent. This page describes the
server side (build A) and the shop screens (build B, [below](#the-shop-screens)); the admin screens (build C: the customer's Offers tab with
"Stop at the customer's request", and the coupon builder's welcome switch and offers ticks, in
[Customers](/admin/customers) and [Coupons](/admin/coupons)) use the routes below.

## The record

- **One record per person** (`marketingConsents`): a customer, or a guest known only by a confirmed or waiting email,
  with an email switch (`off`, `waiting`, `on`) and an SMS switch (`off`, `on`). Each switch keeps since when, the
  address it is for and the history row that set it. Records are made on the first change; no record means both off.
- **One shared history** (`marketingConsentEvents`), added to and never changed: each action is one row naming the
  channels it changed, where it happened (`source`), the addresses, the exact words shown with their key, date and
  language, hashes of the IP and browser, staff details for a staff stop, and a request key (a double tap or a retry
  writes one row).
- **Terms ticks** (`termsAcceptances`), add-only: who ticked the terms box at sign-up or activation, when, and the
  versions of the Terms and Privacy pages agreed to.
- The cookie box's Marketing category is never read for messages. It stays a cookie category.

The words of every consent text live in `CONSENT_WORDINGS` (contracts), each with a key and a wording date. A screen
says which version it showed (`wording.date`); the server stores the text of that version. Changing the words means a
new dated entry.

## Who gets an offer

- Email offers go to active customers and confirmed guests whose email switch is on, at the address the yes was given
  for, which the customer has proven. A guest whose email now belongs to an account is left to the account's record.
- Offer SMS go only to Indian mobiles, proven, with the SMS switch on, inside the promotional hours of the dated rule
  data (`PROMOTIONAL_SMS_HOURS`, 09:00 to 21:00 India time). The MSG91 adapter checks the switch for the exact address
  and the hours again before anything leaves, and a marketing template must be approved.
- An event published outside those hours sends its emails at once and holds its SMS until the hours next open (see
  below).
- Every offer email carries the person's own Unsubscribe link (`unsubscribe_url`) and every offer SMS their own stop
  link (`stop_url`), both signed, never stored, naming no address, opening the shop's `/offers` page.

## Offer SMS held until the hours open

The owner asked on 23 Dec 2026 for offer SMS published outside the hours to wait for the morning instead of being
skipped.

- **At Publish**, outside the hours, each person whose SMS offers are on gets one row in `heldOfferSms`: the event,
  their consent record, and when the hours next open. That is the same day's opening before it, or the next day's
  after it, read from the rule data entry in force on that day (`nextPromotionalHoursStart`). The row's key is the key
  the SMS would have carried at once (`event:<eventId>:sms:<consentRecordId>`), and it is unique, so the same SMS is
  held once however often Publish runs. The row keeps no phone number. Emails go at once as before, and the Publish
  count includes the held SMS.
- **The timed job `held-offer-sms`** runs every minute in one API copy at a time (a lease), and only inside the hours.
  It takes each due row in one conditional write, so two copies never take the same row. Then it reads everything
  again:
    - the event must still be published (scheduled or running) and not past its end; otherwise the row is dropped as
      `event_ended` or `event_not_published`;
    - the person's record must still pass the senders' checks (`recipientById`: SMS switch on for their proven Indian
      mobile, account active); otherwise it is dropped as `no_consent`;
    - the SMS then goes through the MSG91 adapter under the held key, which checks the kill switches, the switch for
      that number, the hours and the template once more, and claims the key in the outbox, so it goes at most once.
      The event link and the stop link are read at that moment.
- A row ends as `sent` with the sender's answer (the outbox status and row), or `dropped` with its reason, and stays as
  the record. A copy that stops mid-send leaves its row `sending`; after five minutes another run takes it over and
  sends under the same key, so the outbox answers instead of a second SMS. A run that cannot start before 21:00 leaves
  its rows for the next morning.
- **Where to see it:** each run that sent or dropped something writes a run row on the Release Console's Schedules page
  ("Offer SMS held for the morning"), for example `Held offer SMS: sent 12, dropped no_consent 1`. The held SMS
  themselves are the `heldOfferSms` rows; each send is also in the notification outbox under its key.

## Routes

| Route                                   | Who                         | What                                                                                            |
| --------------------------------------- | --------------------------- | ----------------------------------------------------------------------------------------------- |
| `GET /storefront/account/offers`        | signed-in customer          | Both switches (`AccountOffersResponse`)                                                         |
| `PUT /storefront/account/offers`        | signed-in customer (CSRF)   | One switch on or off (`AccountOffersUpdateRequest`), saved at once                              |
| `POST /offers/link`                     | public, limited             | What a stop link would stop: `choose`, `confirm` or `already_off`, with the address part-hidden |
| `POST /offers/stop`                     | public, limited             | Confirm: this channel or all offers; answers the channels stopped and a signed Undo token       |
| `POST /offers/undo`                     | public, limited             | Undo: turns back on exactly what that stop turned off                                           |
| `POST /offers/resume`                   | public, limited             | Turn back on, for a link whose channel is already off                                           |
| `POST /offers/one-click?token=`         | public, limited             | RFC 8058 one-click Unsubscribe from a mail app (form body); stops email offers                  |
| `POST /newsletter/subscribe`            | public, limited per address | Guest: always `check_email` and a confirm email. Signed in: `subscribed` at once                |
| `POST /newsletter/confirm`              | public, limited             | The confirm link: `confirmed` or `already`, the welcome coupon read now, `couponEnded`          |
| `POST /auth/storefront/activate/read`   | public, limited             | The activation form's values, which address the link proves, the current terms versions         |
| `POST /auth/storefront/activate`        | public, limited             | Terms (needed), offers (optional), optional password typed twice; signs in                      |
| `POST /auth/storefront/email/verify`    | public, limited             | Marks the email proven; signs in an active account                                              |
| `POST /auth/storefront/signup/finalise` | signup cookie               | Now needs `termsAccepted: true`; takes `offers` and the wording and terms versions shown        |
| `GET /admin/customers/:id/offers`       | `customer.index`            | Both switches, how each was set, and the history                                                |
| `POST /admin/customers/:id/offers/stop` | `customer.update`           | Stop at the customer's request (how they asked, a note); staff never start offers               |

Refusals travel as issue codes (`ConsentErrorCode`, `AccountLinkErrorCode`, the coupon refusal `needsOffers`).

## Links that say why they did nothing

Activation links (one per channel, 48 hours) and "verify your email" links (24 hours) keep their row 30 days after they
stop working, so a late tap is told `link_expired` rather than `link_invalid`; a spent link is `link_used`. Activating
claims the link and ends the account's other activation links in one transaction, turns the account active only if it
was waiting (an account staff blocked stays blocked), marks only the address the link came to as proven, and writes the
terms row and, when ticked, both offer switches. Staff-created accounts always start waiting for activation.

## Coupons

- `newsletterWelcome`: at most one coupon holds the welcome mark (a unique index); saving another with it moves the
  mark in one transaction. It is offered while the coupon is on, inside its dates and not used up.
- `onlyForOffersBy`: Email and SMS ticks; the code works only for a person whose ticked switch is on, read live when the
  code is applied and again at Pay (both checkouts rebuild the quote); both ticked, either is enough; never for a
  business. The refusal is `needsOffers` ("{{code}} isn't valid for your account.").

## The shop screens

- **Sign-up** shows a plain line (account and order messages need no consent) and one optional, unticked box, "Send
  me offers by email and SMS.". Sign Up sends the terms box (needed), the offers box as it is at that moment, the page's
  language and a request key; never an address.
- **Activation** (`/auth/activate?token=`) is the sign-up page in an activation mode (its page file sets
  `data.activation`). After it opens in the browser it reads the link (`activate/read`, which changes nothing), fills
  every field and disables it, shows the address the link came to as Verified, and asks for the terms box, the offers
  box and, if the customer wants, a password typed twice (optional; the same 12-character rule as sign-up). Activate
  Account signs the customer in and lands on the home page with "Your account is ready. Welcome to Saha Textile.". The
  other address's Verify button shows but cannot be pressed: no code can be sent for an account still waiting.
- **The "verify your email" link** (`/auth/verify-email?token=`) has no screen: the page sends the token after it opens
  and lands on the home page with "Your email address is confirmed." (signed in when the account is active).
- **Any account link that did nothing** lands on the home page with the shop's error toast: "This link has already been
  used.", "This link has expired." or "This link isn't valid.".
- **Account › Notifications** shows both switches with where they go and since when; each saves at once and says
  "Saved. …". The switch rows are the cookie settings' rows (`cookie-group`, `cookie-switch`), shared since this build.
- **`/offers?stop=`** (no sign-in) reads the link after it opens, names the part-hidden address, offers "this channel
  only" (picked) or "all offers" when both are on, and stops nothing until Confirm; the done card has Undo, which turns
  back on exactly what that stop turned off. A link whose channel is off offers Turn back on; a link for a changed
  address, or a broken one, is refused (`offers_link_invalid`) and the page offers the account's Notifications instead.
- **`/offers?confirm=`** shows "You're on the list", the welcome coupon read from the coupon itself (or the line that the
  promised one has ended) and "Create your account to shop"; a run-out link shows the newsletter box again. `/offers` is
  a private path (never indexed) and the newsletter popup stays off it.
- **The newsletter box and popup** send the typed address for a guest ("Check your email…", the same line for every
  address) or, signed in, turn email offers on at once ("Done. You'll get offers by email at …").
- **The footer** has "Stop or manage offers", which opens Account › Notifications (sign in first).
- The consent texts are shown from the shop's `ofr_*` words, which a test keeps equal to the newest `CONSENT_WORDINGS`
  version; requests leave the wording date out, so the server stores that same newest text.

## Contact changes and closed accounts

A changed email or mobile turns that channel's offers off in the same transaction as the change (the yes named the old
address). A blocked or deleted account turns both off.
