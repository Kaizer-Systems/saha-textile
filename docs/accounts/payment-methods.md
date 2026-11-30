---
title: Payment methods
description: Settings › Payment methods, where every way a customer pays is set up as rows of a fixed kind holding card machines, QR codes and couriers at any depth, each with its own bank; the lists payment screens offer from it, payouts matched by terminal ID, and the clearing accounts in Money on its way to the bank.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2026-11-30'
search_keywords: payment methods instruments card machine pos terminal id tid merchant id mid pine labs mswipe upi qr code google pay phonepe courier cash on delivery shiprocket pays into bank clearing money on its way to the bank record payment business receipt counter take payment which settlements payout file setup to finish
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

The wallet, on account and set-off are made by the app and are not rows here.

## Rows that arrive set up

On first use the page seeds Cash, UPI (with "UPI ID on our invoices" for online orders), Card, Bank transfer, Cheque, Cash on delivery (off, with Shiprocket inside) and Online payment gateways. Where money lands' UPI bank becomes UPI's Pays into, and its cash-on-delivery bank becomes Shiprocket's, from the day of seeding. A row with payments is switched off, never deleted, and its kind is fixed.

## A row's settings

| Setting            | Where it lives                                                                                                                                                             |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Name               | A method's name is printed ("Paid by Card"), so it has English and বাংলা under the form's language switch. An instrument's name stays inside the admin.                    |
| Taken at           | On a method: the counter, Record payment on orders, business receipts. Create order's payment follows Record payment.                                                      |
| Used at            | Stores, online orders, or both; empty on every level means everywhere.                                                                                                     |
| Provider, MID, TID | A card machine's provider, merchant ID and terminal ID. The terminal ID matches payout rows to the machine.                                                                |
| UPI ID             | Optional; helps match the bank line.                                                                                                                                       |
| Pays into          | A bank from a day; a change asks the day it applies from and payments before keep theirs. Empty: the level above's.                                                        |
| Money waits in     | The clearing of the level that holds the bank, made the first time it is used. Not chosen.                                                                                 |
| Charges we expect  | By way of paying (debit card, credit card, UPI on the machine, international card; a courier's collection fee). A counter card payment is expected at the debit-card rate. |

A UPI or QR code, a card machine or a courier can't take a payment until it, or a level above it, has a bank. Until then it is greyed in every list with the reason, switching it on is refused, and the worklist's Setup to finish lists it ("Payment methods: choose the bank account Mswipe pays into"), opening its row on this page.

## Where payments are marked

`GET /admin/payment-methods/choices?screen=&locationId=` gives a screen its methods (switched-off rows and rows used elsewhere left out, rows without a bank greyed) and each method's instruments.

| Screen                          | What changes                                                                                                                                                                                                                                                            |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Counter › Take payment          | One row per method taken at the store's counter, with a **Which** column for the machine or QR code.                                                                                                                                                                    |
| Orders › Record payment         | The method list, then a field named by kind (Paid to, Machine, Into, Courier) before the reference.                                                                                                                                                                     |
| Businesses › Record a receipt   | The same; the Cheque row is told from a transfer by its set-up key.                                                                                                                                                                                                     |
| Orders › Create order › Payment | UPI, Card and Bank transfer are one card per method, with its kind's icon, then the same field before the reference. Rows used only at a store are not listed, since a new order has no store yet; the server checks the pick against the store the order is routed to. |

With only one usable instrument it is shown, not asked. A payment keeps `methodId`, `instrumentId`, the method's printed name and the instrument's name then (`instrumentName`, such as "Pine Labs › Plutus 2"), which the admin's Payments card shows and no print does. The server checks the pick again (`resolve`) and marks the rows used. Screens fall back to their fixed lists when the methods can't be read; a card machine's payment always needs a method.

## Payouts

Settlements › Import payout file lists the card machine providers and couriers (`GET /admin/payment-methods/providers?kind=`): rows holding their own bank or rows inside, with their machines and the bank their payouts reach today. Picking one names the payout and fills Paid into. A card machine file's terminal ID column matches each batch to its machine at whatever store, and to that machine's card sales on the batch's day. Each batch clears its machine's own clearing; a courier's remittance clears the courier's.

## In the books

Each level that holds its own bank gets its own clearing ledger (role `payment_method_clearing_<row>`, also `payment_method_clearing`) inside **Money on its way to the bank**, a group under current assets added by the shared chart's version 9. Gateway clearings (revision 8) are made there too once the books have the group. Version 5 of each balance sheet lists the group ledger by ledger under other current assets, and finds a method clearing made before the update by its shared role. The shared UPI and card clearing and Payment gateway clearing stay for payments taken before.

Where money lands shows the UPI, bank transfer and courier rows as words: each method's own setting decides now.
