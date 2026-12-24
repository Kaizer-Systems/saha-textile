---
title: Marketing consent
description: How the shop collects, keeps and withdraws each person's consent to offers by email and SMS, the stop links in every offer, the newsletter for guests, activation of accounts staff create, and coupons only for people who get offers.
status: implemented
audience: [frontend, backend, operator]
last_verified: '2026-12-24'
source_of_truth:
    - packages/contracts/src/marketing-consent.ts
    - packages/core-domain/src/consent
    - packages/core-domain/src/templates/promotional-hours.ts
    - packages/core-domain/src/templates/promotional-hours-by-country.ts
    - packages/core-domain/src/consent/sms-send-window.ts
    - packages/contracts/src/promotional-sms-hours.ts
    - packages/adapters-geo/src/phone-and-zones.adapter.ts
    - packages/adapters-db-mongo/src/models/sms-send-window.model.ts
    - packages/adapters-db-mongo/src/repositories/sms-send-window.repository.ts
    - apps/api/src/events/sms-send-window.setup.ts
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

The shop keeps its own record of each person's yes and no to offers by email and SMS. DLT has no consent template for
promotional SMS, so these records are the consent. This page describes the record, who gets an offer, the routes and
[the shop's screens](#the-shop-screens). The admin's screens use the same routes: the customer's Offers tab with
**Stop at the customer's request** is in [Customers](/admin/customers), and the coupon builder's welcome switch and
offers ticks are in [Coupons](/admin/coupons).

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
- Offer SMS go to a proven mobile of any country with the SMS switch on (owner, 24 Dec 2026: "Same goes for offer SMS
  as well, both to Indian and external countries"), each only inside the sending window of its own country (see
  [Offer SMS by each country's hours](#offer-sms-by-each-countrys-hours)). The MSG91 adapter checks the switch for the
  exact address and that number's window again before anything leaves, and a marketing template must be approved.
- An event's emails go out once Publish has asked for them, by the timed job `event-message` (see [Customer message](./events.md#customer-message)); each SMS is batched for its own window's opening (see
  [Offer SMS held until the hours open](#offer-sms-held-until-the-hours-open)).
- Every offer email carries the person's own Unsubscribe link (`unsubscribe_url`) and every offer SMS their own stop
  link (`stop_url`), both signed, never stored, naming no address, opening the shop's `/offers` page.

## Offer SMS by each country's hours

Owner, 24 Dec 2026: "Offer SMS should be 9 a.m. 9 p.m. Indian time, fine. But if we are sending other countries, then
basis on that country's time zone along with daylight computation time saving, if any, should be calculated, and those
SMS for those numbers should be triggered respectively in that particular window".

- **The number's country** comes from its calling code, and where several countries share a code, from its own digits
  (`LibphonenumberPhoneCountry`, libphonenumber's full data): +1 tells the USA, Canada and each Caribbean country apart
  by area code, +44 the UK from Guernsey, Jersey and the Isle of Man, +7 Russia from Kazakhstan. A number whose digits
  fit no country of its code counts as the code's main country (the USA for +1). A non-geographic code (+800) has none.
- **The country's zones** come from `countryTimeZones`: every country with its IANA zones, loaded at every start from the
  tz data inside Node's ICU (start-up task `country-time-zones`, safe twice as `versioned`: a row is written only where
  it is missing or of an older tz version, so a Node upgrade with newer tz data reloads the table by itself). Kosovo,
  Ascension and Tristan da Cunha, which the tz data has no zone row for, have rows added by hand (`origin: added`,
  `COUNTRY_TIME_ZONE_ADDITIONS`), which no reload overwrites. Daylight saving is worked out at the send by `Intl` from
  the same tz data.
- **The sending hours** are dated rule data in `promotionalSmsHours` (start-up task `promotional-sms-hours`, safe twice
  as `keyed`: the starting entries in core are added where their key is missing; a stored entry is never overwritten).
  Each entry is for one country, or with no country the default, from one date to another, with its windows of the
  local day by weekday, whether it allows nothing on the country's public holidays, whether its sources are uncertain
  (with a note), and its sources with their dates. Of a country's entries in force on a day, the one that started last
  applies, so a dated season (Saudi Arabia's Ramadan) can override the open-ended entry for its own dates.
    - India: 09:00–21:00 India time (TRAI, since 19 Jul 2018), marked uncertain: some vendors read 10:00, MSG91 wrote
      9:00 AM–9:00 PM IST and the owner kept 09:00.
    - Every other country: 09:00–21:00 local, every day (the default, owner, 24 Dec 2026).
    - 27 countries with rules of their own (research of 24 Dec 2026, `promotional-hours-by-country.ts`), each cut to the
      owner's 09:00–21:00: for example the USA Monday–Saturday 09:00–19:00 and no legal holidays; France, Italy and
      Brazil Monday–Saturday; Colombia weekdays 09:00–19:00 and Saturday 09:00–15:00; South Africa weekdays to 20:00 and
      Saturday to 13:00; Egypt and Jordan Sunday–Thursday; Qatar no Fridays; Taiwan not 12:30–13:30; Malawi to 17:00;
      Kenya to 19:00. Where sources conflict the stricter reading is used and the entry is marked `uncertain` (UAE
      09:00–18:00, Qatar, Malaysia, China Monday–Friday, Chile, Sri Lanka). No Ramadan row is added for Saudi Arabia: no
      source gave its dates.
- **Public holidays** come from `countryHolidays` (one row per country and date, with its name and source), for the
  entries that allow nothing on them. It is empty until the holidays are entered; no calendar is invented.
- **A country with several zones** gets an SMS only while every one of its zones is inside its hours (owner, 24 Dec
  2026: "send only while it's daytime in all of the countries' zones"). For the USA, with Alaska and Hawaii, the window
  is 14:00–19:00 New York time in winter and 15:00–19:00 in summer (Hawaii keeps no daylight saving), Monday to
  Saturday; every zone the tz data lists for a country counts, so customers in Alaska and Hawaii are never left out.
  Russia, with zones from Kaliningrad (UTC+2) to Kamchatka (UTC+12), gets about two hours a day: 07:00–09:00 UTC
  (10:00–12:00 Moscow time). That is expected under the rule. A day with no hours common to all zones is skipped and named in the log; a window that opens on no day of
  the next 14 (and the first days of any later entry) drops the SMS as `no_promotional_hours`.
- **A screen** to edit the hours by country is being briefed separately; until then they are changed as data in the
  collection.

## Offer SMS held until the hours open

Every offer SMS is batched for the opening of its own window; nobody is tried outside it (owner, 24 Dec 2026: "each
customer is put in a batch for their own next 9 AM. Nobody is tried.").

- **After Publish** the timed job `event-message` gives each person whose SMS offers are on one row in `heldOfferSms`: the event, their consent record,
  the number's country and zones (copied, kept as issued: the window the row was batched for), and when that window
  next opens: that moment itself when it is open then, else its next opening, each day's hours read from that
  day's entry. The row's key is the key the SMS carries (`event:<eventId>:sms:<consentRecordId>`), and it is unique, so
  the same SMS is batched once however often the job runs. The row keeps no phone number. A number with no known zone
  (`no_time_zone`), a window that never opens (`no_promotional_hours`), or a sale that ends before the window opens
  (`event_ended`) is written as dropped at once, with the reason. The emails go after the batches, and the job's count
  of messages includes the batched SMS. Each batch is logged with its country, due time and any skipped days.
- **The timed job `held-offer-sms`** runs every minute, all day, in one API copy at a time (a lease). It takes each due
  row in one conditional write, so two copies never take the same row. Then it reads everything again:
    - the event must still be published (scheduled or running) and not past its end; otherwise the row is dropped as
      `event_ended` or `event_not_published`;
    - the person's record must still pass the senders' checks (`recipientById`: SMS switch on for their proven mobile,
      account active); otherwise it is dropped as `no_consent`;
    - the number's window is worked out again with the hours in force now: shut (the run came after the window closed),
      the row goes back to wait for its next opening with the place it was worked out for; never opening, it is
      dropped as `no_promotional_hours`; a sale that ends before the next opening drops it as `event_ended`;
    - the SMS then goes through the MSG91 adapter under the batched key, which checks the kill switches, the switch for
      that number, its window and the template once more, and claims the key in the outbox, so it goes at most once.
      The event link and the stop link are read at that moment.
- A row ends as `sent` with the sender's answer (the outbox status and row), or `dropped` with its reason, and stays as
  the record. A copy that stops mid-send leaves its row `sending`; after five minutes another run takes it over and
  sends under the same key, so the outbox answers instead of a second SMS.
- **Example (a sale published on Thursday 24 Dec 2026 at 22:00 India time):** a UK number's window is open (16:30 in
  London), so its row is due at once and goes at the next run; a New York number waits for 19:00 UTC (14:00 in New
  York, 09:00 in Hawaii); an Indian number waits for 09:00 India time on 25 Dec.
- **Where to see it:** each run that sent, dropped or re-batched something writes a run row on the Release Console's
  Schedules page ("Offer SMS by each country's hours"), for example
  `Held offer SMS: sent 12, waiting for its window 2, dropped no_consent 1`. The batched SMS themselves are the
  `heldOfferSms` rows; each send is also in the notification outbox under its key.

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
| `POST /newsletter/confirm`              | public, limited             | The confirm link: `confirmed` or `already`, the welcome coupon as it stands then, `couponEnded` |
| `POST /auth/storefront/activate/read`   | public, limited             | The activation form's values, which address the link proves, the current terms versions         |
| `POST /auth/storefront/activate`        | public, limited             | Terms (needed), offers (optional), optional password typed twice; signs in                      |
| `POST /auth/storefront/email/verify`    | public, limited             | Marks the email proven; signs in an active account                                              |
| `POST /auth/storefront/signup/finalise` | signup cookie               | Needs `termsAccepted: true`; takes `offers` and the wording and terms versions shown            |
| `GET /admin/customers/:id/offers`       | `customer.index`            | Both switches, how each was set, and the history                                                |
| `POST /admin/customers/:id/offers/stop` | `customer.update`           | Stop at the customer's request (how they asked, a note); staff never start offers               |

Refusals travel as issue codes (`ConsentErrorCode`, `AccountLinkErrorCode`, the coupon refusal `needsOffers`).

## Activation and verification links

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
  business. The refusal is `needsOffers` (`{{code}} isn't valid for your account.`).

## The shop screens

- **Sign-up** shows a plain line (account and order messages need no consent) and one optional, unticked box, "Send
  me offers by email and SMS.". Sign Up sends the terms box (needed), the offers box as it is at that moment, the page's
  language and a request key; never an address.
- **Activation** (`/auth/activate?token=`) is the sign-up page in an activation mode (its page file sets
  `data.activation`). After it opens in the browser it reads the link (`activate/read`, which changes nothing), fills
  every field and disables it, shows the address the link came to as Verified, and asks for the terms box, the offers
  box and, if the customer wants, a password typed twice (optional; the same 12-character rule as sign-up). Activate
  Account signs the customer in and lands on the home page with "Your account is ready. Welcome to Saha Textile.". The
  other address shows as staff typed it, with no Verify button: no code can be sent for an account still waiting, so it
  stays unproven.
- **The "verify your email" link** (`/auth/verify-email?token=`) has no screen: the page sends the token after it opens
  and lands on the home page with "Your email address is confirmed." (signed in when the account is active).
- **Any account link that did nothing** lands on the home page with the shop's error toast: "This link has already been
  used.", "This link has expired." or "This link isn't valid.".
- **Account › Notifications** shows both switches with where they go, since when and where each was last set ("on since
  22 Dec 2026, at sign-up"), read live from the history row the switch follows; each saves at once and says
  "Saved. …". The switch rows are the cookie settings' rows (`cookie-group`, `cookie-switch`).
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
