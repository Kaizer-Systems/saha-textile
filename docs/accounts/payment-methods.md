---
title: Payment methods
description: Settings › Payment methods, where every way a customer pays is set up as rows of a fixed kind holding card machines, QR codes and couriers at any depth, each with its own bank; the lists payment screens offer from it, payouts matched by terminal ID, and the clearing accounts in Money on its way to the bank.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2027-01-02'
search_keywords: location where was this payment taken store manager default machine move store day-end by machine payments report fee invoices from charges go to payment methods instruments card machine pos terminal id tid merchant id mid pine labs mswipe upi qr code google pay phonepe courier cash on delivery shiprocket pays into bank clearing money on its way to the bank record payment business receipt counter take payment which settlements payout file setup to finish
source_of_truth:
    - packages/contracts/src/payment-methods.ts
    - packages/core-domain/src/payments/payment-methods.ts
    - apps/api/src/payment-methods
    - apps/admin/src/app/features/setting/payment-methods
    - apps/admin/src/app/core/accounts/payment-methods.gateway.ts
---

# Payment methods

Settings › Payment methods lists every way a customer pays. A **method** (Cash, UPI, Card, or one staff add) has a **kind** and can hold **instruments**: each card machine, QR code or courier. Rows can sit inside rows as deep as needed (Card › Pine Labs › Plutus 1). A setting left empty on a row comes from the nearest level above that has it. A bank chosen at a deeper level wins over the one above it.

## The kind

The kind is the only thing the code decides, because it decides how the money reaches the bank and how the books post it. Everything else (names, machines, providers, stores, banks, charges) is set up on the page.

| Kind                     | How the money reaches the bank                            | Its instruments                                                 | Needs a bank   |
| ------------------------ | --------------------------------------------------------- | --------------------------------------------------------------- | -------------- |
| Cash                     | Counted into the store's cash sheet and deposited         | None: each store's cash box                                     | No             |
| Straight into our bank   | Lands in the bank account named                           | The bank accounts of Accounts › Banks, listed by themselves     | It is the bank |
| UPI or QR code           | Waits in its clearing account until the bank line arrives | QR codes and UPI IDs                                            | Yes            |
| Card machine             | Waits in its clearing account until the provider's payout | Machines, grouped under a provider or not                       | Yes            |
| Courier cash on delivery | Waits with the courier until its remittance               | Couriers and aggregators                                        | Yes            |
| Online payment gateway   | Its own clearing, cleared by its payouts                  | CCAvenue, PayPal, Razorpay (Settings › Online payment gateways) | Yes            |

A row inside a method has the method's kind. A method's kind is fixed once a payment used it (`payment_method_kind_fixed`), and from the start on a method that arrives set up (`payment_method_kind_built_in`).

The wallet, on account and set-off are made by the app and are not rows here.

## Rows that arrive set up

On first use the page seeds Cash, UPI (with "UPI ID on our invoices" for online orders), Card, Bank transfer, Cheque, Cash on delivery (off, with Shiprocket inside) and Online payment gateways, with a row each for CCAvenue and PayPal inside it (`gateway` set; their keys, bank and currency routing stay on Settings › Online payment gateways). Each gateway's row is the provider its monthly fee invoice and charges belong to. Where money lands' UPI bank becomes UPI's Pays into, and its cash-on-delivery bank becomes Shiprocket's, from the day of seeding. A row with payments is switched off, never deleted, and its kind is fixed.

## A row's settings

| Setting            | Where it lives                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Name               | A method's name is printed ("Paid by Card"), so it has English and বাংলা under the form's language switch. An instrument's name stays inside the admin.                                                                                                                                                                                                                                                   |
| Taken at           | On a method: the counter, Record payment on orders, business receipts. Create order's payment follows Record payment.                                                                                                                                                                                                                                                                                     |
| Used at            | Stores, online orders, or both; empty on every level means everywhere.                                                                                                                                                                                                                                                                                                                                    |
| Provider, MID, TID | A card machine's provider, merchant ID and terminal ID. The terminal ID matches payout rows to the machine.                                                                                                                                                                                                                                                                                               |
| UPI ID             | Optional; helps match the bank line.                                                                                                                                                                                                                                                                                                                                                                      |
| Pays into          | A bank from a day; a change asks the day it applies from and payments before keep theirs. It can go back to the last payment taken through the bank before, not further ([the days the books take](./general-ledger.md)). Empty: the level above's.                                                                                                                                                       |
| Money waits in     | The clearing of the level that holds the bank, made the first time it is used. Not chosen.                                                                                                                                                                                                                                                                                                                |
| Charges we expect  | Optional, empty by default: an agreed rate by way of paying (debit card, credit card, UPI on the machine, international card; a courier's collection fee) that only flags a payout whose fee differs; it never changes the books. A way with nothing typed expects nothing. A method is only a name with ledgers, so no way carries a fee of its own (a RuPay debit card is a debit card like any other). |

A UPI or QR code, a card machine or a courier can't take a payment until it, or a level above it, has a bank. Until then it is greyed in every list with the reason, switching it on is refused, and the worklist's Setup to finish lists it ("Payment methods: choose the bank account Mswipe pays into"), opening its row on this page.

The page opens with `setting.index`, and that is enough to list the bank accounts under Pays into and Straight into our bank: someone without `accounts.index` is given the accounts' names alone, never a number or a balance ([Bank accounts](./banks.md#api)).

## Where payments are marked

`GET /admin/payment-methods/choices?screen=&locationId=` gives a screen its methods (switched-off rows and rows used elsewhere left out, rows without a bank greyed) and each method's instruments.

| Screen                          | How the method is picked                                                                                                                                                                                                                                                |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Counter › Take payment          | One row per method taken at the store's counter, with a **Which** column for the machine or QR code.                                                                                                                                                                    |
| Orders › Record payment         | The method list, then a field named by kind (Paid to, Machine, Into, Courier) before the reference.                                                                                                                                                                     |
| Businesses › Record a receipt   | The same; the Cheque row is told from a transfer by its set-up key.                                                                                                                                                                                                     |
| Orders › Create order › Payment | UPI, Card and Bank transfer are one card per method, with its kind's icon, then the same field before the reference. Rows used only at a store are not listed, since a new order has no store yet; the server checks the pick against the store the order is routed to. |

With only one usable instrument it is shown, not asked. A payment keeps `methodId`, `instrumentId`, the method's printed name and the instrument's name then (`instrumentName`, such as "Pine Labs › Plutus 2"), which the admin's Payments card shows and no print does. The server checks the pick again (`resolve`) and marks the rows used. Screens fall back to their fixed lists when the methods can't be read; a card machine's payment always needs a method.

## By location

Every level is tied to its places:

- **A location on every level.** A method may be All locations. A row inside a method names where it is used (stores, Online, or both), only places inside the level above's (`placeRefusal`: `payment_method_place_needed`, `payment_method_place_outside`). A card machine (a row with a terminal ID) is one device at one store (`payment_method_machine_one_store`). The table's **Location** column reads "All locations", the stores, or Online, and a location filter sits above the tree for people with several places.
- **Who sets it up.** People who may see every location change everything. Anyone else (a store manager) gets the methods and only the rows at their own stores, each under the nearest row they see (`shownToStore`), can add a machine or QR code inside a method at their stores, and can't add or change a method or mark a row Online (`payment_method_owner_only`, `payment_method_not_your_store`). A row that is there already is theirs to change only when every one of its places is a store of theirs: its name and place, the bank it pays into, going back to the bank above, and removing it all ask the same rule (`mayChange`), and each answers with the person's own view. The view says so (`scoped`, `mayEdit`, `places`). On the server the list and the choices follow the locations the person may see, and every change is refused for someone who works at no location (`403 location_out_of_scope`; [the place guard](../backend/security-and-identity.md)).
- **The list follows where the payment is taken.** `GET /admin/payment-methods/choices?screen=&locationId=` takes the store the payment was taken at (absent: not at a store, so only rows marked Online and rows used everywhere), never the order's ships-from location (`usedHere`). A method whose rows are all elsewhere is still offered there with no list, posting to its own bank. Transfers offer the banks used at that store, or everywhere.
- **Where was this payment taken?** The shared admin pieces `app-payment-place` and `app-payment-method-picker` (`shared/ui/payment-method-picker`) are used by Record payment, business receipts and Create order: staff tied to one store, or anyone whose header chip is on a store, use that store unasked; on All locations the pop-up asks first (the stores and "Not at a store", the person's last answer kept on the device). Each payment keeps `placeLocationId` and `placeName` (null: not at a store); the server checks the place (`payment_place_not_yours`, `payment_place_unknown`) and, when none is sent, uses the person's chip store (`placeOf`).
- **A store's default, and the last one used.** A row can be the default at its stores (one per method per store, `defaultAt`; ticking one clears the others there, in the same step). Lists mark it (`isDefault`) and preselect it, after the person's own last choice at that place (kept on their device); the counter preselects it too. When a store has machines, a plain Card can't be marked without one.
- **Moving a machine.** A used row whose place changes asks the day it moves (`movesOn`), at the earliest the day after its last payment; its earlier places are kept (`placesBefore`) and every rule reads the place on the day (`ownPlaceOn`, `usedAtOf(rows, id, day)`), so payments and payouts before the move keep the old store.
- **A location switched off or closed.** Its rows are off with it (`location_off`) and leave Setup to finish (`rowsNeedingBank(rows, activeLocationIds)`).
- **Day-end and reports.** The counter summary adds card and UPI by machine and QR code taken at the store that day (`byInstrument`, from `listMarkedReceived`), and the report builder has a **Payments by location, method and machine** source (`payments`).

## Fee invoices and charges

A provider's row (a card machine provider, a courier, or a gateway's own row such as CCAvenue) has a **Fee invoices and charges** card. **Fee invoices from** names the supplier who sends the provider's monthly invoice; that supplier's State decides the GST on the provider's charges (IGST at a location in another State, CGST and SGST in the same), and **Charges go to** names the ledger the charges are booked to (`POST /admin/payment-methods/:id/fees`; a row inherits both from the nearest level above that has them). The supplier list is every supplier, not only the first page. The server takes only an active supplier (`payment_method_fee_supplier_unknown`) and an expense ledger an expense bill could book to: active, open to hand postings, not a partner's appropriation ledger (`payment_method_charges_ledger_not_expense`), so a bank or control ledger can never receive a payout's charges; blank keeps the default. The GST on a provider's charge with no rate agreed for it is the rate `RS-HSN-RATES` gives a payment fee (SAC 997158) on the payment's day (`paymentFeeGstRate`); with no entry in force there is none. The monthly invoices themselves are matched on the **Fee invoices** tab of Settlements ([Bank accounts](./banks.md#fee-invoices)).

## Payouts

Settlements › Import payout file lists the gateways, card machine providers and couriers (`GET /admin/payment-methods/providers?kind=gateway|card|cashOnDelivery`): a gateway's own rows and the UPI providers paid out the same way, or rows holding their own bank or rows inside, with their machines and the bank their payouts reach today. Picking one names the payout and fills Paid into. A card machine file's terminal ID column matches each batch to its machine at whatever store, and to that machine's card sales on the batch's day. Each batch clears its machine's own clearing; a courier's remittance clears the courier's.

## In the books

Each level that holds its own bank gets its own clearing ledger (role `payment_method_clearing_<row>`, also `payment_method_clearing`) inside **Money on its way to the bank**, a group under current assets that comes with version 9 of the shared chart. Gateway clearings are made there too once the books have the group. Version 5 of each balance sheet lists the group ledger by ledger under other current assets, and finds a method clearing made while the books lacked the group by its shared role. The shared UPI and card clearing and Payment gateway clearing hold the payments that carry no method row.

Where money lands shows the UPI, bank transfer and courier rows as words: each method's own setting decides.
