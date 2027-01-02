---
title: Business insights
wide: true
description: How Admin › Insights summarises sales into daily rows, how every chart reads them, who may see which figures, and how the chart frame, boards, builder and pivot are put together.
status: implemented
audience: [frontend, backend, operator]
last_verified: '2026-12-31'
source_of_truth:
    - packages/contracts/src/insights.ts
    - packages/contracts/src/insights-customer-map.ts
    - packages/contracts/src/insights-globe.ts
    - packages/core-domain/src/ports/insights-globe.port.ts
    - packages/adapters-db-mongo/src/repositories/insights-globe.repository.ts
    - packages/adapters-db-mongo/src/models/postal-place.model.ts
    - apps/admin/src/app/shared/ui/order-atlas
    - scripts/geo/build-order-atlas.mjs
    - packages/core-domain/src/insights
    - packages/core-domain/src/ports/insights.repository.ts
    - packages/adapters-db-mongo/src/repositories/insights.repository.ts
    - packages/adapters-db-mongo/src/models/insights.model.ts
    - apps/api/src/insights
    - apps/api/src/worker/media-worker.ts
    - apps/admin/src/app/core/insights
    - apps/admin/src/app/features/insights
    - apps/admin/src/app/shared/ui/ins-chart
    - apps/admin/src/app/shared/ui/ins-menu
    - apps/admin/src/app/features/setting/insights-settings
    - packages/core-domain/src/reports/report-shape.ts
    - packages/core-domain/src/reports/report-engine.ts
    - packages/contracts/src/reports.ts
    - apps/api/src/insights/insights-report-sources.ts
    - apps/admin/src/app/core/accounts/insight-reports.ts
    - apps/admin/src/app/features/accounts/reports
---

# Business insights

Admin › Insights (`/insights`) is where the business owner and the Administrator role see how the business is doing. It has three layers: **Everyday** charts that anyone can read, each with two lines in plain words; the **Deep dive**, a set of analytical charts grouped by the question each one answers; and the **builders** — a chart builder, boards a person arranges, and a pivot report. This page is for developers changing a chart, a figure or the summaries behind them, and for administrators deciding who sees what.

## How the numbers are made

Charts never scan orders. Every paid order line becomes one **summary row** in the `analyticsDailyAggregates` collection (grain `sales`), every returned line one row of grain `returns`, and every line of an issued credit note one row of grain `credits`. A row holds the day in India, everything a chart can group or filter by (`dims`) and the summed parts every figure is worked out from (`metrics`).

```mermaid
flowchart LR
    Orders[(orders, payments, returns, credit notes)] -->|the same transaction| List[(insightOrderChanges: orders to work out again)]
    Orders -->|buildSalesRows, buildCreditRows| Rows[(analyticsDailyAggregates: sales, returns and credits rows)]
    List --> Worker[insights-refresh every 2 min\ninsights-nightly 02:30 IST]
    Worker --> Rows
    API[Insights service] -->|refresh on read when older than 2 min| Rows
    Rows --> API
    API --> Admin[Admin › Insights]
```

- `buildSalesRows(order, ctx)` in core is pure: the same order always gives the same rows, so a rewrite is safe. `buildCreditRows(notes, sales)` is pure in the same way. A changed order's rows are written in place by their ids, and rows of lines that have left it are removed by `dims.orderId`.
- Each summary row is a copy that follows its sources by a queued refresh. Whatever saves an order, a payment, a return, a credit note, a debit note, a refund voucher or a payment dispute adds the order to the list of changed orders, `insightOrderChanges`, in the same transaction (`withOrderListed` in `packages/adapters-db-mongo/src/repositories/insight-order-changes.ts`). A category given another parent lists the orders that sold from it and from the categories under it (`categoriesMoved`), so what sold before the move is counted where the category stands now. A product filed under another main category lists the orders with a line of it that has no category of its own, such as a piece of a set (`productRefiled`); a line that kept the category of its sale day stays counted there. The order itself is not touched, so its revision stands. A change to an order of any age is seen, and a change that is saved late is listed late: no clock is compared.
- A refresh works the list off in batches. For each batch it reads the list rows of the orders, reads the orders and what they are worked out from, the category tree included, and then, in one transaction, deletes exactly those list rows and writes the summary rows. A list row can be deleted once only, so two refreshes at once never write one order twice, and a slow refresh never writes an older reading over a newer one: it gives its rows up and reads the list again.
- The worker's `insights-refresh` job runs every two minutes. The API refreshes on read when the summaries are more than two minutes old, one refresh at a time, so today's figures stay close to live.
- `insights-nightly` first lists every order placed or saved in the last 35 days and every paid order that has no rows at all (written by something other than the app's own stores, such as an import or a back-dated order), then works the list off. It also removes the rows of orders that have been deleted. Both are found with one `$lookup` each, through the `{ grain, dims.orderId }` index.
- A delivery address that names its State only in words takes the State code its PIN or city gives in the postal-places reference, so "West Bengal" and "WB" count as one State; the words are kept only when nothing else is known. Rows that hold a State in words where its code is known are corrected by **Rebuild the figures**.
- **Rebuild the figures** in Settings › Insights lists every order and writes its rows again. Figures stay on screen while it runs. A change of which category level is a kind, or of which attributes are fabric, colour and occasion, asks for the same by itself, because those are written into the rows: the request is saved in one transaction with the settings (`everyOrderFor` on the `refresh` document), and the next refresh of any kind lists every order.
- A piece a stock-out note leaves out of an order is not sold: a line's row holds only the pieces that go, with their share of the money, the coupon and the cost, and a line left out whole has no row.
- When a customer's first order is cancelled, or an earlier one is paid, the refresh marks their other orders again, so exactly one order is a new customer's.
- Stock figures (restock, ageing, cover, sell-through, stock-outs) read the stock ledger and cost layers directly; they are bounded by a range or the variants in question. Money in stock counts what is not on sale in the shop as well; what can run out or be ordered again is only what is on sale, and **Running out soon** counts what is free to sell (on hand less held and kept for orders), since a piece kept for an order is counted as sold already. The daily balance, the ageing and the cover count what is on hand. A saree's daily balance starts at its first stock movement, so the days before it came in are never sold-out days.
- A return counts once its goods are received, on the day it was asked for; a supplier's return on the day the goods have gone back, and a running cost on its own day. A purchase order still a draft is not on order.
- How an order was paid (`dims.payment`) is its largest received payment, with an online payment named by its gateway. A set-off payment (a refund set against a business account's unpaid invoice) is never counted, because no money came in: an order with no other payment reads On account when it was placed on account, otherwise Not paid.

### The number dictionary

Each figure is defined once in `core-domain/src/insights/measures.ts` (`measureValue`) and used everywhere:

| Figure                    | Meaning                                                                                                                |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Sales                     | What customers paid for goods after discounts, including GST, less cancelled orders                                    |
| Orders, pieces, customers | Distinct orders, pieces sold, customers counted once in the dates (or in each day, week or month of a chart over time) |
| Average bill              | Sales ÷ orders                                                                                                         |
| Margin                    | Sales without GST less the first-in, first-out cost of the pieces                                                      |
| Margin %                  | Margin ÷ sales without GST                                                                                             |
| Discounts, GST, cost      | The summed parts                                                                                                       |

### Fabric sold by the metre

Stock keeps fabric in tenths of a metre, and an order line does too. A sales row holds two quantities:

- `pieces`: how many were bought. A cut of fabric is one piece and a set's own line is none. Best sellers, orders and the average bill read it.
- `measured`: pieces, or metres of fabric. Whatever sets sales against stock reads it (days left, when to order again, sell-through, weeks of stock, how steady a seller is), and so do the price band, the discount and the price and volume bridge, which are per piece or per metre.

The repository hands stock, stock on order, goods received and supplier figures over in the same unit, and the screens write metres as metres.

### Profit, step by step

"Did we make money?" on the Money tab walks from what customers paid to profit (`insightProfit` in `core-domain/src/insights/credit-rows.ts`), and the steps add up to the profit exactly. Price cuts, Parcels not delivered and Delivery paid are drawn only in dates that had some.

| Step                  | Meaning                                                                                                              |
| --------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Customers paid        | Sales of the dates                                                                                                   |
| Returns               | Money given back for goods that came back                                                                            |
| Price cuts            | Money given back where a lower price was agreed after the sale                                                       |
| Parcels not delivered | Money given back for parcels that came back undelivered or were lost, less what couriers paid for the ones they lost |
| GST                   | GST on the sales, less the GST inside everything given back                                                          |
| Cost of sarees        | Cost of the pieces sold, less the cost of pieces that came back to stock or are held as damaged                      |
| Delivery paid         | Delivery charged to customers, less its GST and what was given back of it                                            |
| Couriers              | What the couriers charged for the dates                                                                              |
| Payment charges       | Gateway and PayPal fees                                                                                              |
| Packing               | The packing cost per order from Settings › Insights                                                                  |
| Running costs         | Salaries, rent and other expenses in the books                                                                       |
| Profit                | What is left                                                                                                         |

- Every issued credit note counts once, on its own date. Its lines are filtered and grouped by the sale they give back on. A courier's payment counts on the day it was received.
- A cancelled credit note, and one a debit note undid, counts for nothing.
- A credit note for pieces cancelled before they left counts for nothing here, because those pieces have left the order's lines and so its sales. The delivery line of a credit note is taken off Delivery paid, as delivery charged is left out of sales.
- With a filter on, couriers, running costs and the gateways' charges are left out, because the books keep them for the whole shop only. PayPal's fees are read from that part's own payments. The card says so, and its last step reads "Left before couriers and running costs".
- Parcels paid for from petty cash (the Courier and postage head) count with the couriers.
- Pieces written off keep their cost in the profit: they were bought and are gone.
- The Returns charts elsewhere count what comes back at its part of the sold line's total, on the day the return was asked for, so they can differ from this step.

A line's GST is what its issued tax invoice charges on that line. Issuing or cancelling an invoice lists its order for the next refresh in the same write. Before there is an invoice, `chargesNoGst` (`core-domain/src/insights/sale-tax.ts`) applies the invoice's own rules:

1. A seller under composition charges none.
2. Goods going abroad, while Settings › Shipping has export on, carry none under a letter of undertaking in force that day. With export off, a sale to a buyer abroad is taxed like any other.
3. Otherwise it is the tax or the rate the line stored, else the rate RS-HSN-RATES gives for the HSN and the price (per piece, or per metre of fabric) on the order's day, as installed for the company. The HSN is the line's, else the one the piece is sold under: its variant's, its product's, or its main category's. With none known no GST is taken out of the line.

No rate is fixed in code.

### What one order leaves

"What one order leaves behind" on the Deep dive works out an average order from India and one from abroad:

- **Couriers**: what the couriers' posted bills charge for that market's own parcels, over the orders those bills name. When no bill names a parcel, one average stands for both markets and the card says so.
- **Payment charges**: PayPal's fees from each payment. What the books hold as gateway charges beyond PayPal's is spread over the orders from India.
- **Delivery paid** is a step of its own, as in "Did we make money?". A person who can't see Accounts is told that the courier and gateway steps are left out.

Money is always rupees. Foreign orders count at the rupee amount the shop received; the currency is a filter. Average bill and margin % are ratios: they are never stacked or drawn as a pie.

## Who sees what

| Code              | Allows                                                                                               |
| ----------------- | ---------------------------------------------------------------------------------------------------- |
| `insights.index`  | Open Insights; the Administrator sees every tab, other roles the tabs Settings › Insights gives them |
| `insights.create` | Save charts, boards and timeline notes                                                               |
| `insights.export` | Export tables as CSV or Excel                                                                        |
| `insights.manage` | Settings › Insights, including tab access per role and Rebuild                                       |

Cost, margin and profit also need `stock.cost`; running costs and profit also need `accounts.index`. The API applies every check: a tab a person may not see is hidden in the admin and its data is refused by the API (`InsightsContext.allow`). Customer lists show only what the person may already see in Customers.

## The admin side

- **Chart frame** (`app-ins-chart`): loads ECharts 6.1 on first use, with only the chart types Insights draws (`core/insights/echarts-loader.ts`). It redraws in the other colours when the body's dark class changes, keeps the old picture dimmed while new figures load, and adds the keyboard layer ECharts lacks: ← → move between items, Enter picks one, the menu key or Shift+F10 opens the item menu. A press held on a mark opens the menu on a phone.
- **Colours** come from the admin's named colours (`--ins-s1…s8` series, `--ins-q1…q7` ramp, `--ins-grid`, `--ins-axis`, `--ins-surface`), read by `ChartTokensStore`. Dark mode needs no second set. The **Colours + patterns** switch adds stripes and dots to every chart (ECharts decals), so every part of a chart can be told apart without colour. It is on unless a person turns it off; the choice is kept per signed-in person on that browser (`saha-textile-insights-patterns:<admin user id>` in local storage). The **?** beside it explains it on hover or keyboard focus.
- **Widget registry** (`features/insights/widgets.ts`): every Everyday (E1–E15) and Deep dive (D1–D33) chart is one definition — the API answer it reads, its own switches, its picture, its table view, its empty state and what a click on a mark filters. Tabs, the Deep dive and boards all draw from it, so a chart looks the same everywhere.
- **Filter bar**: ready-made dates (This quarter, This financial year and Last financial year are the company's books year, from Settings › Company › **Financial year starts**, resolved on the API), the festival seasons set in Settings › Insights, a custom range through the shared period picker, Compare with, More filters (choices are the values the shop's sales hold for the dates picked), and chips for what is filtered or left out. The page address holds all of it (`InsightsState`), so a copied link opens the same view. "Make this my default" keeps a person's usual dates on their device.
- **Show these orders**: on a saree or a State, with the Orders permission, the menu opens the orders list on the page's dates and that one saree or State; on a band of "Kinds, month by month", on that kind and that month's dates (cut to the page's). The orders list reads `from`, `to`, `productId`, `state` and `kindId` from its address, says what it is narrowed to above the table and offers "Show all orders" to clear it. A kind keeps the orders with a line filed under that kind's category or one below it: the line's main category, or its first category when it names none, as the summaries file a sale.
- **Rings**: "What sells, by kind" can also be drawn as rings. Each kind is an inner ring in its own colour, its types sit on the ring outside it and ring width is the sales. Switching between pie, rose, bars, boxes and rings morphs one into the other; a click on a kind splits it into its types, a click on a type filters the page to it.
- **Share %**: "Best sellers" counts in ₹, Pieces or Share %. Share % draws each saree as its share of all the sales in the dates picked, and the table and the plain-words lines follow it.
- **Kinds, month by month** (Sales tab, under "Sales over time"): every month of the dates picked as a bar, stacked by kind of saree, with the same ₹ · Pieces · Share % switch. Share % draws each kind as its part of that month, so every bar reaches 100%. The eight kinds that sold the most over the dates keep a band of their own, in name order and in the colours "What sells, by kind" gives them; smaller kinds and sales filed under no kind add up to "Other", in grey. Each place in the stack is one series with a fixed id, so on a switch every bar grows or shrinks to its new height, and a kind that leaves (a filter, other dates) takes its band with it. The table view lists the months with a column per kind. It reads one `breakdown` by month split by kind (`measure` sales, or pieces for Pieces); a click on a band filters the page to its kind.
- **Best sellers race**: **Play month by month** on "Best sellers" (with a one-line hint under the title) steps through the months of the dates picked, from the first with sales to the last, one a second, the month shown below the bars. Each frame is that month's own top ten: bars swap places as the ranking changes, a saree that makes a month's top ten enters, and one that drops out of it leaves. Pause holds it, it stops on the last month, and Back to the chart returns to the ordinary picture. With reduced motion the bars jump without moving. The race reads one `breakdown` by saree split by month, with `perSplit` (each month keeps its own top ten) and `withKind` (each row names the saree's kind, so a bar keeps its kind's colour).
- **Right-click menu** (`app-ins-menu`): the Media page's menu look under the `ins-` prefix. On a mark it offers opening the saree, showing its orders, filtering the whole page to it, leaving it out, splitting a kind into its types, comparing, another chart shape, the table, adding to a board, copying the number, downloading the picture and a plain-words explanation.
- **The filter line**: a card the filter bar does not narrow says "The page's filters don't change this card: it counts the whole shop." while a filter is on (`ins_whole_shop`, set on its definition in `widgets.ts`). "What ₹100 of stock earns" says that its margin is from this part of the sales and its stock is each kind's whole stock.
- **What this shows**: every report card has one grey line under its title (`ins_<id>_what`, English and বাংলা), on the tabs, the Deep dive and boards. Deep dive cards keep their Read it and Act lines below the chart.
- **Cards**: every report card has an edge (`--ins-grid`), a soft shadow and rounded corners, and the theme's `.card-hover` lifts it under the cursor; a card in full screen stays put.
- **Notes on Sales over time**: after **Add a note** the button reads "Pinning a note: click a day" and a hint bar says what to do and who will see the note, with Cancel. A click inside the plot picks the day (the frame converts the click's x position on the time axis; a click outside the plot, on the legend or the zoom bar, picks nothing) and the words box takes the cursor. The API takes a note from the books' first day to today in India (`insightNote.day`, [Date rules](./date-rules.md)).
- **Menu and addresses**: each of the eight tabs has its own address (`/insights/overview`, `/insights/sales`, …; `/insights` opens the Overview) and its own entry under Insights in the side menu. The menu keeps the group holding the page open by matching the whole path (the longest entry path the address starts with, `menuTrail` in `layout/sidebar/sidebar.ts`) and marks the entry with the query and fragment ignored, so Insights' dates in the address do not unmark it. Accounts, Cash and Payroll groups stay open the same way.
- **Delivery days** (D29): from the day a parcel left to the day it was delivered, by zone. A parcel kept as delivered before it left counts with its days below zero, so a day written wrong is seen and put right.
- **Returns and undelivered parcels by State** (D30): the States of one country. The **Country** list on the card lists the company's own country from Settings › Shipping first (never a fixed country), then every other country with orders in the dates chosen, most orders first, each with its number of orders. The card starts at the country the filter bar names, else the company's own; a country picked on the card holds for that card until the filter bar's country changes. With sales but no return and no parcel back in the dates it says "No returns or undelivered parcels in these dates." instead of drawing empty bars.
- **Dropdowns**: the board's Dates, "Did the sale pay off?"'s sale event, the Country of Returns and undelivered parcels, the chart builder's Split by colour and Second number, and the ＋ Filter conditions (Keep rows that match, field, test) are the theme dropdown (select2); its search box follows the admin-wide rule.
- **Plain-words strip** (`say.ts`): one good thing, one thing to watch and one thing to do today, written from the numbers with fixed sentences in English and বাংলা.

## The customer map

"Our customers, State by State" opens the **Customers** tab (`app-ins-customer-map`, `features/insights/customer-map/`). It shows who buys from where without age or gender, which the shop records neither of. Each State with customers is a square on the same tile map as "Where orders come from" (`STATE_TILES`), and **Abroad** is one more square at the bottom right, marked AB.

- **Colour by**: Come back again (the share of a State's customers who ordered more than once), Average bill, Business buyers (customers with a GSTIN) and Shop in বাংলা (the language the shop was used in). The scale under the map runs from the lowest to the highest figure on the map; the dot on a square is its number of customers.
- **A square opens** (click, or ← → and Enter on the map) into its customers in four splits: new or coming back, business or individual, the language (বাংলা first, then the others by customers), and how they sign in. Below them are its top four cities and one sentence written from the numbers with fixed sentences, like the plain-words strip: few come back, mostly বাংলা, many businesses, or they come back well, checked in that order. Abroad also lists its countries with their customers. The square with the most customers opens first.
- **Where a customer belongs**: where most of their orders in the dates picked were **delivered**, by the delivery address the summaries hold. The billing address and the GST invoice address never count, so a buyer abroad with an Indian address for GST counts abroad. A tie goes to the place of their latest order; orders to India without a known State don't count, and a customer with no known place is left off the map.
- **The rules behind each figure** (core `customerMapTally`):
    - Came back: more than one paid order up to the end of the dates: two or more in the dates, or one in the dates that was not their first.
    - Business: a GSTIN on any of their orders in the dates.
    - Language: the language most of their shop orders were placed in (a tie: their latest), else the language on their account, else English. Orders staff placed don't count.
    - Sign-in, one way each: Google when they linked it, else Facebook, else a password, else a code by email; No shop account for an order staff placed for a business or a buyer whose account is gone.
    - City: the city most of their orders to that place went to, written as on the latest; capitals and spaces don't make two cities.
    - Average bill: all their sales in the dates ÷ all their orders in the dates.
- **Reads**: `GET /admin/insights/customers/map` (`insights.index` and the Customers tab) takes the page's dates and filter bar. It reads the sales summaries once (`customerMapFacts`): one entry per order with its delivery place, and the order's language and GSTIN joined from the order itself, then each customer's account, linked providers and password record (its id only). At most 200,000 customers are read.

## Where orders come from: the order globe

The Overview tab carries a large card, "Where orders come from" (`app-ins-globe`, `features/insights/globe/`), with a globe of where orders ship to. It opens on the continents, one number each: its orders in the dates picked. Drag turns the globe; Ctrl or ⌘ with the mouse wheel zooms, and the plain wheel keeps scrolling the page. A click on a number or a shape goes in, and the same globe turns and zooms to the next level:

1. **World**: continents only, shaded by their orders, with no country borders. Pointing at a continent brightens it and draws its outline.
2. **Continent**: its countries with their borders and their numbers; other continents are dimmed.
3. **Country**: its States, loaded when the country opens. Neighbouring countries stay as dim outlines.
4. **State**: numbers at its cities.
5. **City**: one number per postal code (PIN code in India) at its position. A city whose orders have no postal position (in a country whose postal codes are not published, such as the UAE) opens straight to its orders.
6. **Postal code**: each order as a dot around the code's position, and the orders in a table under the globe, newest first. Pointing at a dot marks its row and the other way round; a row opens the order.

**‹ Back** and the breadcrumb step out one level at a time. The card has its own dates (Last 30 days, This quarter, This financial year, and Custom range on the shared period picker); new dates change the numbers in place at the level shown. A custom range shows on the card's chip, and the Custom range link keeps its name. The globe's reads never cover the page with the admin's loading overlay: the globe and its panel say they are loading in place. The page's filter bar applies at every level. With reduced motion the globe moves straight to each view.

- **Panel**: pointing at a number, or Tab onto it, opens that place's orders beside it, latest first, in a panel at most 300 px tall that scrolls. A row reads the order number, its amount, the buyer, and the day and time in India with the status (2 Dec, 10:25 pm · Delivered); the order table under the globe writes its dates the same way. Each row opens the order; **Open all N in Orders** opens the orders list on the place and the dates. The arrow keys move between rows, Escape closes it.
- **Where an order counts**: where it ships to, by its delivery address. The billing address and the GST invoice address never count, so a foreign order billed to an Indian address for GST counts abroad. An order with no delivery address (a counter sale) counts at the store it was sold from, by that location's PIN code and city.
- **Places**: each sales summary row carries the order's continent and a `place` (the map's State code, the city, the postal code as the reference keys it, the postal code's position and the city's position). They come from the `postalPlaces` reference: the postal code first (UK and Irish codes by their outward part, Canadian by the first three characters, US ZIPs by five digits), else the city's name, else what the address says. A city is the nearest town of 15,000 people or more in the postal code's State.
- **Reads**: `GET /admin/insights/globe/places` (`insights.index` and the Overview tab) takes `level` and the place above it as `atContinent`, `atCountry`, `atState`, `atCity` (the filter bar keeps `country`, `state` and `city` for its own filters), and answers each place's orders, with positions for cities and postal codes. `GET /admin/insights/globe/orders` also needs `order.index`, as Admin › Orders does, and answers the place's newest orders (40 for the panel, 100 for the table), how many it has, and the countries they ship to. Open all reads `from`, `to`, `country` (one code or several), `city` and `postalCode` into the orders list, which matches them against delivery addresses.
- **Drawing** (`shared/ui/order-atlas`): `OrderAtlas` draws the map on a canvas with d3-geo from TopoJSON files (topojson-client) and puts the numbers, the panel (`OrderListPanel`) and the table over it as HTML, so they are real buttons with names and keyboard use. It takes its words, number formats and data source from the page; `app-order-atlas` wraps it for Angular and builds it again when the words read differently: a language switch, or the language file arriving after a first visit drew the card. The stage keeps its night-sky colours (`--ins-globe-*` in `pages/_insights-globe.scss`) in light and dark mode; the card, panel and table use the named admin colours.
- **Map files**: `continents`, `countries` and `admin1/<country>` TopoJSON files, read from the address in the admin's `config.json` (`mapsUrl`, the environment's Spaces CDN address of `maps/order-atlas`), whose `manifest.json` names the current version. They are built by `scripts/geo/build-order-atlas.mjs`: see [Addresses and country data](../business-flows/addresses-and-geo-data#map-files-for-the-order-globe). A deploy writes `mapsUrl` from the environment's own `SPACES_CDN_URL`, and its release steps load the postal places from the same bucket once per map version (see [Release steps](../deployment/release-steps.md#postal-places)). Each environment's bucket needs the files uploaded once per version with `scripts/geo/upload-order-atlas.mjs`.

## Builders

- **Chart builder** (`/insights/builder`): pick what to count, what to group by and what to split by. `allowedTypes` greys out the types that would mislead and `recommendedType` marks the clearest (★). A second number is drawn as its own chart beside the first, never on a second scale. **Save as report** (for those who see Accounts) saves the chart as a report in Accounts › Reports on the order-lines source, its split as the Columns field, and opens it; a chart with filter-bar filters is not offered, because the report builder's conditions work on names, not the filter bar's ids.
- **Chart builder sources**: "Look at" offers sales (order lines), orders, customers, returns, stock, purchases and running costs. Sales, orders and customers read the daily summaries through `breakdown`. Returns, stock, purchases and running costs are read through `source-breakdown`, which asks for the source:
    - **Returns** are the `returns` summary rows: value and pieces returned, by month, day, kind, type, saree, State, country, market, channel, payment, new or returning, price band, fabric, colour, occasion, supplier and reason for the return. A return belongs to the day it was asked for, and counts once its goods are received. The reason is written into the row when the row is built; a row that holds none reads "Not known" until its order's rows are built again. The filter bar applies.
    - **Stock** is what is on the shelf, one fact per cost layer with pieces left: pieces in stock, and stock value at cost (needs `stock.cost`), by kind, type, saree, supplier, where it is kept and time on the shelf (up to 30 days, 31–90, 91–180, over 6 months, counted from the day the layer arrived). Stock with no purchase record is not counted.
    - **Purchases** are the lines of posted purchase entries billed in the dates: spend at cost (needs `stock.cost`) and pieces bought, by month, day, supplier, kind, type and saree.
    - **Running costs** are the expense ledgers of the books by month, kind of cost and cost, without what the Money tab names on its own (goods sold, courier, gateway and bank charges). They need `accounts.index`, so the source is greyed without it.
    - The filter bar narrows each source by the fields it is described by (`INSIGHT_SOURCE_FILTERS`). Returns know everything their sale is described by. Stock and purchases know the goods: kind, type, saree, fabric, colour, occasion, price band (from the variant's selling price, its sale price when it has one) and supplier. Running costs come from the books and know none of them. A filter, or a value left out, that the source doesn't know is ignored, and the hint line under **Group by** names it ("Filters that don't apply here: …"). Every source keeps the rules of types: no pie of an average, no stacking of percentages.
- **＋ Filter**: opens the report builder's conditions, joined by all, any or none and nested up to three deep (`app-ins-conditions`). The fields depend on the source: place, channel, payment, currency, price band, weekday, hour and month for sales, orders, customers and returns (plus reason for returns; an [order keyed later](./create-order.md#the-order-date) has a day and no hour); supplier, where it is kept and time on the shelf for stock; supplier and month for purchases; kind of cost, cost and month for running costs. Conditions on places and words are compared without regard to case (a State by its short code); numbers compare as numbers. They travel as `conditions` (JSON) on the read, are checked against the source's fields, and apply on top of the filter bar: as a database filter on the sales and returns summaries, and in memory on stock, purchase and book facts (`conditionsPass`). A chart with conditions is not offered as a report.
- **Dragging**: a field in the list can be dropped on the Across, Show or Split by colour shelf as well as clicked. A number goes only to Show, a grouping to Across or Split by colour; keyboard users click.
- **100 = the first period**: with a second number over time (a day, week, month, quarter or financial year), the builder offers one chart for both, each indexed to the first period that has something in it (that period is 100, a dashed line marks it). One scale serves both numbers, so the lines never cross because of where two scales start.
- **Boards** (`/insights/boards`): a person's own page of charts on a 12-column grid in four sizes (small 3, medium 6, large 8, full 12 columns), moved with the ⋮⋮ handle (CDK drag-drop). A board follows the page's dates or keeps its own, opens to its maker, roles or everyone, and can be the person's Insights home. **Shop screen** shows it full screen and refreshes its figures every five minutes.
- **Reports** (`/insights/reports`): the sales summaries as a pivot — rows, columns and a figure, heat colours, kinds that open into their types, "Chart this" into the builder, and Export.

## The Accounts report builder as a pivot

The report builder in Accounts › Reports reads the Insights summaries as well as the books, and works as a pivot. Beside its conditions (all / any / none, three deep), saved reports, sharing and Export, it has these parts:

- **Insights sources**, read through `InsightsReportSources` in the API: sales order lines, orders, customers and returns from the daily summaries (brought up to date first, at most 50,000 lines a report), stock as it stands today, purchases by supplier, and shipments delivered. They are offered to people who hold `insights.index`, see the Insights **Reports** tab and may see the source's own area (`INSIGHT_REPORT_AREAS`: `order.index` for order lines, orders, returns and shipments, `customer.index`, `stock.index`, `purchase.index`); a saved report shared with someone outside that area says so instead of showing rows; cost, margin, stock value at cost and spend stay empty without `stock.cost`, and customers are named only for people who may see Customers.
- **Salesman** is a column of the order lines and orders sources: the name a counter bill keeps for its salesman, empty on other orders. Grouping orders by it gives sales by salesman. A summary row takes it from its order each time the order is rebuilt into the summaries, a changed salesman included; a row written before the column was kept has none until its order is next rebuilt (the nightly refresh rebuilds the orders of the last 35 days).
- **Sum up as** per value column (`aggregates`): sum, count, average, lowest, highest or distinct. A word or date column shows in a grouped report only when it is counted. A percent is always worked out from its sums.
- **Date groups** (`buckets`): a grouped date reads as its day, week (from Monday), month, quarter or financial year. Quarters and years are the company's books year, from Settings › Company › **Financial year starts** (the setting's default, April, until the profile is saved); a year is named by the calendar year it starts in, and Q1 is its first three months. The API passes the start month to `runReport` (a spec with a quarter or year group is refused without one, `report_year_start_missing`); the admin turns a group back into days with the same month (`bucketRange`).
- **Quarters and years in Insights breakdowns**: the summaries are grouped by quarter or financial year when read, from each row's month and the company's year start (`yearFields` in the Mongo adapter), so a change of the setting applies to every past row at once. The `dims.fy` and `dims.quarter` values stored on each row assume an April start and are not read. The Deep tab's season wheel rings the books years from their first month: the API sends `startMonth` with the rings and the chart and its table label the months from it (from April for the default year).
- **Columns** (`pivot`): a grouped list spreads one column's values (at most 24) across the table. Each figure repeats per value as `<figure>@<value>`, with its own total; the table shows two header rows and heat colours, using the Insights pivot table's classes.
- **▸** opens a kind into its types (when the report is grouped by kind first); **right-click a number** for the rows behind it, the same report as a plain list with the row's groups and Columns value as conditions.
- **Chart this** opens the chart builder on the report's first group, first figure and Columns field, for the same days (order lines and orders only).

A saved report that names none of the three reads as a plain grouped list: `aggregates` defaults to sums, `buckets` to no date groups and `pivot` to no Columns field. `report-shape.ts` holds the pure helpers (`bucketOf`, `summarise`, `pivotValues`).

Saved charts, boards and notes live in `insightCharts`, `insightBoards` and `insightNotes`; settings in `insightSettings`. The lists name who made a chart or a board as that person is called now; the name kept with it shows only once the account is gone. Each save carries a revision, and a save over someone else's newer change is refused with "Someone else saved this first". Every refusal of these pages is said in the reader's language, on the page that asked (`pageProblem` with `INSIGHTS_PAGES`).

## Settings › Insights

- **Festival seasons**: names in every language, from and to. They are the date chips, the shaded bands on time charts and the festival-lift chart. Both days are picked in one box: any past year, or ahead as far as the planning horizon ([Date rules](./date-rules.md)), the end on or after the start and a year after it at the most. The API judges the seasons a save adds or changes by the same limits.
- **Fabric, colour and occasion**: which product attributes play each part. Nothing changes on the products.
- **Which level of the categories is a kind**, packing cost per order, and the demand-score weights.
- **Who sees which tab**, per role.

## Adding a chart

1. If it needs new figures, add a route to `InsightsSalesService` or `InsightsStockService` reading the repository port, with its response schema in `contracts/src/insights.ts` and the path in `InsightReads` (`core/insights/insights.gateway.ts`).
2. Write the option builder beside the others in `features/insights/charts/` (pure function, words through `w(key)`, colours through the tokens).
3. Add its definition to `WIDGETS` and, if it belongs on a tab, to `TAB_CARDS`.
4. Add its words (`ins_<id>_title` plus either `_tells`/`_do` or `_read`/`_act`/`_how`) to both `en.json` and `bn.json`.
5. Cover the builder, the definition and the route with tests.
6. Add its expected figures to `apps/api/test/insights-reconcile-replica-set.test.ts`: one hand-worked month of orders, invoices, returns and stock (pieces, metres, a set, a return, an order from abroad, a second place) that every Insights route, chart, report source and the home page are checked against.

## Limitations

- D33, **Visitor to buyer**, is drawn in grey: the shop doesn't count visits or product views.
- The map is a tile map of the States, one square each, not a drawn map.

## Related pages

- [Exports](./exports): the Export menu every chart table uses.
- [Styles and dark mode](./styles-and-dark-mode): the `--ins-*` chart colours.
- Storybook › Admin › Insights: the chart frame and the right-click menu, with sample charts, and the order globe on sample map files (the continents, the countries and India's States) with a dozen made-up orders.
