---
title: Currencies and payment method
wide: true
description: Exchange rates (PayPal's own rates or the stored rates), the PayPal markup, the daily rate fetch, and which payment gateway takes each currency.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2027-01-02'
source_of_truth:
    - packages/contracts/src/fx.ts
    - packages/core-domain/src/fx/rates.ts
    - packages/core-domain/src/shipping/gateway-route.ts
    - apps/api/src/fx/payment-routing.service.ts
    - packages/adapters-fx/src/exchangerate-api.ts
    - packages/adapters-db-mongo/src/migrations/fx-launch-symbols.ts
    - apps/api/src/fx
    - apps/api/src/worker/media-worker.ts
    - apps/admin/src/app/core/fx/fx.gateway.ts
    - apps/admin/src/app/features/currency/currency.ts
    - apps/admin/src/app/features/setting/payment-routing/payment-routing.ts
    - apps/api/src/common/coded-refusal.ts
---

# Currencies and payment method

Product prices are always stored in rupees. A shopper who picks another currency sees each price converted at the active rate, with the PayPal markup added and the result rounded to two decimals, half away from zero. The currency also chooses the payment gateway: rupees go to the active INR gateway, and every other currency goes to PayPal. The delivery country never changes the currency, and the currency never changes the shipping zone. The rates are kept on **Currencies** (`/currency`) in the sidebar, and the gateway for each currency on the **Online payment gateways** tab of **Settings › General**.

## Currencies page (`/currency`)

### Rate source

Two cards, one chosen at a time (`fx.source` in the site settings):

- **PayPal's own rates (FXaaS)**: PayPal quotes and locks a rate each day. The card stays greyed, with "Not approved yet — ask PayPal", until PayPal approves the account (`fx.paypalFxaas.approved`). When PayPal's rates are unavailable, down or empty, the stored rates are used at once, and a warning banner at the top of the page names the time and the fallback in use. The banner clears itself when PayPal answers again.
- **Stored rates**: the rates in the table, typed by staff and refreshed by the daily fetch when it is on.

The chosen card has the theme-coloured border.

### PayPal markup

One percentage for every currency (the stored default is 6), applied to the whole PayPal payment including shipping. PayPal's fixed fee per payment is absorbed. Only the super admin (an account holding the system Administrator role) can change it. Other admins see it read-only with a lock icon whose hover name says so, and the API refuses the change with `super_admin_only`. The rate source, the daily fetch and the rates follow the currency permission alone.

### Daily automatic fetch

A switch and a time, in India time, written as 24-hour `HH:MM` (for example `12:30`). When the switch is on, the worker checks every 15 minutes and fetches once a day after that time (`fx-fetch-due` job). **Fetch now** fetches straight away. A failed fetch keeps the stored rates and shows the reason under the switch; the worker tries again in 15 minutes. Rates are never adjusted from past payments.

The fetch uses ExchangeRate-API. Without a key it calls the open endpoint (`https://open.er-api.com/v6/latest/INR`); with `EXCHANGERATE_API_KEY` set on the server it calls the keyed endpoint. With the key the row reads "IST from ExchangeRate-API"; without one it says the open endpoint is in use and that pages showing the rates need its credit link. The fetch writes every launch currency (US$, £, €, C$, A$, S$, NZ$) and any other stored currency, and marks each rate "Daily fetch".

ExchangeRate-API publishes indicative mid-market rates, blended from central-bank and commercial sources and updated once a day on the free tiers. PayPal converts with its own rate, which is less favourable than mid-market; the PayPal markup covers that gap.

| Tier          | Key                    | Calls                                                        | Updates    | Attribution                                                                   |
| ------------- | ---------------------- | ------------------------------------------------------------ | ---------- | ----------------------------------------------------------------------------- |
| Open endpoint | none                   | rate limited (HTTP 429 for 20 minutes when called too often) | once a day | required: a "Rates By Exchange Rate API" link on every page showing the rates |
| Free plan     | `EXCHANGERATE_API_KEY` | 1,500 a month                                                | once a day | none                                                                          |
| Pro (paid)    | `EXCHANGERATE_API_KEY` | 30,000 a month                                               | every hour | none                                                                          |

The shop shows no attribution link, so staging and production set the free plan's key. The daily fetch plus occasional **Fetch now** presses use about 30 to 60 calls a month. On the free tiers a second press the same day returns the same rates.

### Save behaviour

The page has no Save button. Each change saves when it is made: a radio card or the switch on click, the markup and the time when the box is left. Saves go one at a time with the settings' revision; a change made while a save is on its way is sent right after it. A refused save puts the stored value back and shows the reason.

### Currencies table

One row per launch currency, then any other stored currency:

| Column                   | Shows                                                                                                                  |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| Currency                 | The symbol (US$, not a bare $)                                                                                         |
| Name                     | The name in the admin's language, from the browser; "Pound Sterling" for GBP                                           |
| ₹ per unit               | Rupees for one unit, two decimals                                                                                      |
| Last set by              | "Daily fetch", or "Typed by" and the first name of the admin who typed it                                              |
| When                     | Date and India time of the last change                                                                                 |
| Example price (incl. 6%) | What a ₹10,000 piece costs in that currency with the current markup, for example ₹10,000 → €104.13 at ₹101.80 per euro |
| Status                   | On, or Off when the currency has no rate or is switched off                                                            |

The pencil opens a popup to type the rate in rupees per unit and switch the currency on or off. A typed rate replaces the stored one until the next daily fetch, if the fetch is on. Rupees have no rate. A currency with no rate is hidden from the shop's currency picker.

## Settings › General › Online payment gateways

A table shows which gateway takes each currency: ₹ goes to the active INR gateway, chosen in the select (`ccavenue`, `razorpay` or "None", which stops rupee payments). Razorpay shows "not built yet" and cannot be chosen, because the API's `built` flag for it is false; CCAvenue and PayPal are built. Every other currency goes to PayPal. Shoppers never see a gateway name.

The choice is the whole company's, so it is changed by someone who may edit settings and works at every location. Anyone else who sees Settings reads it, with every box greyed.

Two switches turn the shopper popups on and off (`popups` in the settings). `paymentPopup` in `packages/core-domain/src/orders/shop-payment.ts` picks the popup after an unfinished payment and reads them; with its popup off, the shopper gets the line saying the payment didn't go through.

- **If a PayPal payment fails or comes back unpaid**: show "Choose your currency" on the checkout, so a payer inside India can switch to ₹.
- **If the INR gateway rejects a card from abroad**: show "Switch to your region's currency" when the gateway's reason says so and the shop sells another currency (not while PayPal's keys are missing).

Tabs for PayPal, CCAvenue and Razorpay each show the same rows:

- **Status**: whether the gateway takes new payments. A gateway takes no payments, and its switch stays off, until keys are set on the server and a bank is chosen; the tab names the gateway in a warning. The API refuses to switch on a gateway without its keys (`pay_keys_needed`); one that is on already when its keys go keeps its saved state, and checkout doesn't offer it meanwhile.
- **Test mode**: a switch stored for each gateway (`testMode`).
- **Keys**: keys are never typed into the admin. The row only says whether they are set on the server.
- **Pays into (required)**: the bank account the gateway's payouts land in. A change takes effect from the day entered with it (`paysInto`, oldest first, each `from` later than the one before), so earlier payouts keep their bank. That day is picked from today on, or back to the last payout the old bank received, and no further than the planning horizon of the [date rules](./date-rules.md). A bank that a payout went into can't be taken off the list. A gateway with no bank also appears on the Worklist under **Setup to finish**, and the row opens that gateway's tab.
- **Money waits in**: the clearing account made for that gateway the first time its bank is chosen, so two gateways' money is never mixed in one account.
- **Charges we expect**: the agreed charge for each way of paying (**Credit and debit cards**, **UPI**, **Net banking**, **Wallets**): a percentage, a flat rupee amount and, when one is agreed, the GST percentage on it. It is stored for CCAvenue and Razorpay.

With the GST percentage left empty (the default), the GST is the rate the law gives a payment fee's service (SAC 997158) on the payment's day, from the installed GST rate list RS-HSN-RATES; no rate is kept in the settings or the code. A card machine's agreed charges on Payment methods follow the same rule. When a gateway's own record of a payment gives its charge, that figure is used instead; PayPal's record always does.

A switched-off gateway stops new payments only; refunds and payment updates for payments it took keep working.

This tab saves through the Settings page's own Save button, and only when something on it changed.

## API

| Route                             | Permission                        | Does                                                                                                   |
| --------------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `GET /admin/fx`                   | `currency.index`                  | Settings, the currency rows, whether the markup is editable for this admin                             |
| `POST /admin/fx/settings`         | `currency.edit` (+ super admin)   | Source, markup, daily fetch; refused when the revision is stale                                        |
| `POST /admin/fx/currencies/:code` | `currency.edit`                   | A typed rate in rupees per unit, and on/off                                                            |
| `POST /admin/fx/fetch-now`        | `currency.edit`                   | Fetches from ExchangeRate-API now                                                                      |
| `GET /admin/payments/routing`     | `setting.index`                   | Gateway routing settings, which gateways are built, whether keys are set                               |
| `POST /admin/payments/routing`    | `setting.edit`, at every location | Saves routing; refuses a gateway that isn't built, one switched on without a bank, and an unknown bank |

Every change is written to the audit log.

### Refusals

A refusal the page explains in its own words travels as `issues[0].code`: the envelope's own `code` is only the transport outcome (`validation_failed`), because the API's exception filter keeps nothing else from an exception (`apps/api/src/common/coded-refusal.ts`). The codes are `stale_revision` (409, someone else saved first; built with `staleSaveRefusal`, it carries `params.changedBy`, `params.changedAt` and `params.changedByYou`, so the toast reads "Manager changed these settings at 01:01" or "You changed these settings in another tab at 01:01"), `super_admin_only` (403), `fxaas_not_approved`, `rate_required`, `home_currency`, `unknown_currency`, `gateway_not_built`, `pay_bank_needed` (a gateway switched on without a bank), `pay_bank_unknown` (a bank account that does not exist), `pay_keys_needed` (a gateway switched on without its keys on the server) and `pay_bank_paid_into` (a bank taken off the list after a payout went into it), all 400. The admin reads them with `refusalCodes` and shows its own translated words, those of `unknown_currency` and the payment codes from the list every page shares (`shared/util/said-refusals.ts`); these saves are marked `QUIET_ERRORS`, so the global error toast doesn't add a second notice.

## Data

- Site settings keys `fx` and `payments.routing` hold the settings, each with a revision. `payments.routing` also holds `paysInto` and `expectedCharges`.
- The `currencies` collection holds one row per currency: `rateFromINR` (the multiplier pricing uses, 1 ÷ rupees per unit), `rateSetBy` (`fetch` or `staff`), `rateSetById` and `rateSetAt`.
- Data migration `0009-fx-launch-currency-symbols` writes the launch symbols over a stored bare "$".
