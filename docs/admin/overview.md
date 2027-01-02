---
title: Admin orientation
wide: true
description: The front door of the admin section, with what the admin application is, its menu group by group with the page that documents each screen, and where a developer starts before changing it.
status: implemented
audience: [beginner, frontend, operator]
last_verified: '2027-01-02'
search_keywords: admin back office menu sidebar screens map where is dashboard insights users customers products accounts cash payroll purchases stock orders media blog shipping events store front settings
source_of_truth:
    - apps/admin/src/app
    - apps/admin/src/app/shared/data/menu.ts
    - apps/admin/src/app/routes
    - apps/admin/src/app/core
    - apps/api/src/admin
---

# Admin orientation

The admin application is the private workspace of the people who run the shop. It covers the catalogue, orders, stock, purchases, the books, cash, payroll, people, content and settings. It is an Angular single-page application with lazy-loaded feature routes, and it reads and writes through the API.

This section is for the people who use the admin and for the developers who change it. This page is its map: the pages of the section, then every screen of the menu with the page that describes it, then where a developer starts under [For developers](#for-developers). Step-by-step instructions for everyday tasks are in the [Guides](../guides/overview.md), and the project's words are defined in the [Glossary](../reference/glossary.md).

## Pages in this section

### Home, worklist and search

| Page                                   | What it answers                                                                                               |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| [Admin home page](./home-dashboard.md) | How the home page reads its figures, who may see each widget, and which rules periods and stock states follow |
| [Worklist](./worklist.md)              | How the Worklist gathers what waits on the person signed in, and which permission puts each row there         |
| [Admin search](./search.md)            | How the header search finds pages, tabs and Brand Kit sections, and how a page is added to it                 |
| [Exports](./exports.md)                | How the Export menu on lists and reports makes CSV, Excel and PDF files                                       |

### Orders and customers

| Page                                                          | What it answers                                                                                            |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| [Orders list and order page](./orders-list-and-order-page.md) | What the orders list filters and shows, and what each card of the order page does                          |
| [Create order](./create-order.md)                             | How staff place an order: the buyer, the cart, the checkout, the payment cards and what Place order checks |
| [Order routing](./order-routing.md)                           | How an order's ships-from location is chosen, and how a location is assigned by hand                       |
| [Customers](./customers.md)                                   | How staff look after shop customers: the list, the customer page, the ledger and gift cards                |
| [Businesses and zones](./businesses-and-zones.md)             | How business customers and suppliers are kept, and how a price zone sets what a business pays              |

### Catalogue

| Page                                                                         | What it answers                                                                                           |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| [Products](./products.md)                                                    | What each tab of the product form holds, how options make variants, and what Go Live checks               |
| [Attributes](./attributes.md)                                                | How the reusable lists behind product options are kept, and what a change does to the products using them |
| [Catalogue setup](./catalogue-setup.md)                                      | How categories, add-on templates and redirects organise the catalogue                                     |
| [Product list bulk actions and drafts](./product-bulk-actions-and-drafts.md) | How ticks, the seven bulk actions, the Status switch and drafts of changes work                           |
| [Bundles and orders with sets](./bundles.md)                                 | How a set is built, priced, stocked from its pieces, sold and packed                                      |
| [Swatch cuts and look previews](./swatch-cuts.md)                            | How an option's look is shown while it is chosen, and how a swatch cut becomes a picture of its own       |

### Stock and purchases

| Page                                            | What it answers                                                                                                              |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| [Purchases and stock](./purchases-and-stock.md) | How suppliers, purchase orders, purchase entries, returns, counts, held pieces and opening stock work                        |
| [Locations](./locations.md)                     | How warehouses, stores and offices are kept, who works at or only looks at one, and how every route is marked with its place |

### Content and shop front

| Page                                                                                | What it answers                                                                                   |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| [Page Builder](./page-builder.md)                                                   | How the shop's pages are arranged from layouts stored as data, reviewed, scheduled and put live   |
| [Reviews, FAQ, questions and home banners](./storefront-content.md)                 | How staff moderate reviews and questions, write FAQ entries and set the home banners              |
| [Coupons](./coupons.md)                                                             | How a coupon is built and checked, who may use it, and how coupons combine                        |
| [Blog screens](./blog.md)                                                           | What the post list, the post form, and the blog categories and tags hold                          |
| [Videos](./videos.md)                                                               | How the YouTube feed and a product's videos are refreshed, checked and shown                      |
| [Legal pages](./pages.md)                                                           | How the four legal pages are written per language, versioned and read by the shop                 |
| [Media page](./media-page.md)                                                       | How the file manager works: views, moving, renaming, Trash, uploading, sharing and storage        |
| [Theme options and Storefront settings](./theme-options-and-storefront-settings.md) | Which shop-wide choices the Store Front screens control, and what the shop reads from them        |
| [Brand Kit](./brand-kit.md)                                                         | What each Brand Kit field stores, and how logos and colours reach the admin, the API and the shop |

### Messages

| Page                                                 | What it answers                                                                                    |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| [Inbox and mailboxes](./inbox-and-mailboxes.md)      | How staff read and answer the shop's Gmail mailboxes, and how Contact Us messages reach them       |
| [Communications](./communications.md)                | Which messages and channels can be switched, and which rules the API applies to each switch        |
| [Notification settings](./notifications-settings.md) | What decides whether one message goes: templates per channel, the levels of switch, the plan limit |
| [Offer SMS hours](./offer-sms-hours.md)              | When offer SMS may reach each country, and how a change is made                                    |

### Insights

| Page                               | What it answers                                                                                     |
| ---------------------------------- | --------------------------------------------------------------------------------------------------- |
| [Business insights](./insights.md) | How sales are summarised into daily rows, how every chart reads them, and who may see which figures |

### People and settings

| Page                                                           | What it answers                                                                                     |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| [Users, roles and the audit trail](./users-roles-and-audit.md) | How staff are invited and given roles, how permissions resolve, and how the audit trail is read     |
| [Stores](./stores.md)                                          | How the stores on the shop's Contact Us page are kept, and what a store needs before it shows       |
| [Shipping screens](./shipping.md)                              | How staff set up shipping charges: rule sets, where rules apply, couriers and orders sent abroad    |
| [Currencies and payment method](./currencies-and-payments.md)  | How exchange rates and the PayPal markup are set, and which gateway takes each currency             |
| [Language settings](./languages.md)                            | How a language is added, switched or removed for the admin and the shop                             |
| [Date rules](./date-rules.md)                                  | Which days each date box takes, and how far back and ahead staff may date an entry                  |
| [Countries we don't offer](./countries-not-offered.md)         | Which countries every country and phone-code list leaves out, and what the API refuses              |
| [Document formats](./document-formats.md)                      | How every printable document is laid out, built and drawn as HTML and PDF                           |
| [Document numbering](./document-numbering.md)                  | How each number series counts, what its format is, and how opening numbers are set                  |
| [Image profiles](./image-profiles.md)                          | What a profile tells the image worker to make, and why an edit never changes a picture already made |

### Building the admin

| Page                                                        | What it answers                                                                                     |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| [Admin routing and shell](./routing-and-shell.md)           | How guards, layouts, lazy routes and feature families make up the workspace                         |
| [Admin forms, tables, and CRUD](./forms-tables-and-crud.md) | Which conventions forms, data tables, validation and actions follow                                 |
| [Admin state and data](./state-and-data.md)                 | Who owns which state, where data comes from, and what the interceptors and runtime configuration do |
| [Admin styles and dark mode](./styles-and-dark-mode.md)     | How the stylesheet is built, which named colours keep text readable, and how dark mode loads        |
| [Admin contributor recipes](./contributor-recipes.md)       | Which steps a route, a list, a form, an API action and a permission take                            |
| [Admin application atlas](./application-atlas)              | Which capabilities the admin has, as an interactive map filtered by status                          |

## How the menu works

The sidebar is defined in one file, `shared/data/menu.ts`, and filtered by the permissions of the person signed in:

- A group appears when the person holds at least one of the group's permissions, and each entry inside it when they hold that entry's own.
- Every page also asks for a permission in its route, so opening a page by its address without it shows the No access page. See [Routing and shell](./routing-and-shell#guard-behaviour).
- The API checks every request again. Hiding a screen is a convenience, never the protection.
- **Dashboard** and **Worklist** show to everyone signed in; what they list depends on the person's permissions.

The header carries a search box that finds any screen by name ([Admin search](./search.md)), the location pill, the language switch and the person's own account. A round "+" at the bottom right opens Add Product and Add Order from any page.

## The menu, group by group

The groups are listed in the order of the sidebar. The last column of each table links the page that documents the screen.

### Dashboard, Insights, Inbox and Worklist

| Menu entry    | What it is for                                                                                         | Page                                            |
| ------------- | ------------------------------------------------------------------------------------------------------ | ----------------------------------------------- |
| **Dashboard** | The home page: the day's figures in widgets, each shown to those allowed to see it                     | [Admin home page](./home-dashboard.md)          |
| **Insights**  | Charts and reports: Overview, Sales, Products & stock, Customers, Money, Deep dive, My boards, Reports | [Business insights](./insights.md)              |
| **Inbox**     | The shop's Gmail mailboxes, read and answered inside the admin                                         | [Inbox and mailboxes](./inbox-and-mailboxes.md) |
| **Worklist**  | Everything waiting on the person signed in, across the admin                                           | [Worklist](./worklist.md)                       |

### Users

| Menu entry    | What it is for                                              | Page                                                       |
| ------------- | ----------------------------------------------------------- | ---------------------------------------------------------- |
| **Add User**  | Invite a member of staff                                    | [Users, roles and audit](./users-roles-and-audit.md)       |
| **All Users** | Staff accounts, their role, extra permissions and locations | [Users, roles and audit](./users-roles-and-audit.md)       |
| **Roles**     | Roles and the permissions each one gives                    | [Users, roles and audit](./users-roles-and-audit.md#roles) |

### Customers

| Menu entry          | What it is for                                                             | Page                                              |
| ------------------- | -------------------------------------------------------------------------- | ------------------------------------------------- |
| **Add Customer**    | Create a customer account on the customer's behalf                         | [Customers](./customers.md)                       |
| **All Customers**   | Customer accounts, with the recycle bin                                    | [Customers](./customers.md#all-customers)         |
| **Customer Ledger** | One customer's orders                                                      | [Customers](./customers.md#customer-ledger)       |
| **Gift cards**      | Gift cards sold and given                                                  | [Gift cards](../business-flows/gift-cards.md)     |
| **Businesses**      | Businesses that buy from or sell to the shop: details, credit and standing | [Businesses and zones](./businesses-and-zones.md) |
| **Zones**           | Price zones: what each business pays                                       | [Businesses and zones](./businesses-and-zones.md) |

### Products

| Menu entry                             | What it is for                                                               | Page                                                                                      |
| -------------------------------------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| **Add Product**                        | The product form                                                             | [Products](./products.md)                                                                 |
| **All Products**                       | The product list, its bulk actions and Go Live                               | [Product list bulk actions and drafts](./product-bulk-actions-and-drafts.md)              |
| **Bundles**                            | Sets built from other products                                               | [Bundles](./bundles.md)                                                                   |
| **Bundle price methods**               | The ways a set's price is worked out                                         | [Bundles](./bundles.md)                                                                   |
| **Gift card**                          | The gift card product: occasions, designs, amounts                           | [Gift cards](../business-flows/gift-cards.md#the-admin)                                   |
| **Drafts**                             | Unfinished product work saved with Save as draft                             | [Product list bulk actions and drafts](./product-bulk-actions-and-drafts.md)              |
| **Attributes**                         | Reusable lists of values (Colour, Size) that product options are picked from | [Attributes](./attributes.md)                                                             |
| **Measurements**, **Add-on Templates** | Priced add-ons and the measurements they ask for                             | [Catalogue setup](./catalogue-setup.md#add-on-templates-and-measurements)                 |
| **Redirects**                          | Where old shop addresses lead                                                | [Catalogue setup](./catalogue-setup.md#redirects)                                         |
| **Search words**                       | Words and spellings that find products in the shop's search                  | [Storefront search](../storefront/search.md)                                              |
| **Categories**                         | The category tree, with each category's HSN, returns and shipping defaults   | [Catalogue setup](./catalogue-setup.md#categories)                                        |
| **Tags**                               | Words staff put on products to group them; never shown on the shop           | [Catalogue setup](./catalogue-setup.md#tags)                                              |
| **Questions and answers**              | Shoppers' questions on products, answered by staff                           | [Reviews, FAQ, questions and home banners](./storefront-content.md#questions-and-answers) |

### Accounts

| Menu entry                       | What it is for                                                                     | Page                                                                                                                                 |
| -------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| **Overview**                     | Eight cards of balances and what is waiting for someone                            | [Accounts menu, lists and Overview](../accounts/accounts-lists.md#overview)                                                          |
| **Day book**                     | Every posted voucher of a day or a period                                          | [Accounts menu, lists and Overview](../accounts/accounts-lists.md#day-book)                                                          |
| **Sales and purchases**          | Sales and purchase documents as lists                                              | [Accounts menu, lists and Overview](../accounts/accounts-lists.md#sales-and-purchases)                                               |
| **Vouchers**                     | Receipts, payments, journals and the other vouchers, and the voucher form          | [Accounts menu, lists and Overview](../accounts/accounts-lists.md#vouchers-tabs)                                                     |
| **Ledgers**                      | The chart of accounts and each ledger's entries                                    | [General ledger](../accounts/general-ledger.md)                                                                                      |
| **Bank accounts**                | Bank accounts, statements and reconciliation                                       | [Bank accounts](../accounts/banks.md)                                                                                                |
| **Settlements**                  | Gateway, card machine and courier payouts                                          | [Settlements](../accounts/settlements.md)                                                                                            |
| **Shipping: charged and paid**   | Delivery partners' bills against what customers were charged                       | [Delivery partners' bills](../accounts/delivery-bills.md)                                                                            |
| **GST returns**                  | The returns of each GSTIN, from the books                                          | [GST returns](../accounts/gst-returns.md)                                                                                            |
| **Input credit check (GSTR-2B)** | Purchase credit checked against the GSTR-2B statement                              | [GST returns](../accounts/gst-returns.md)                                                                                            |
| **GST reports**                  | Every GST report in one list, with which a GSTIN files                             | [GST returns](../accounts/gst-returns.md)                                                                                            |
| **TDS payable**                  | Tax deducted on payments, its challans and returns                                 | [TDS](../accounts/tds.md)                                                                                                            |
| **Government corrections**       | Corrections filed with, or demanded by, the government for a period already filed  | [Government corrections](../accounts/government-corrections.md)                                                                      |
| **E-invoices**, **E-way bills**  | E-invoices and e-way bills, made by hand or through a provider                     | [E-invoice and e-way bill](../gst-edocs/overview.md)                                                                                 |
| **Rent and recurring entries**   | Drafts made on their day each month, for someone to check and post                 | [Accounts menu, lists and Overview](../accounts/accounts-lists.md)                                                                   |
| **Fixed assets**                 | The asset register and depreciation                                                | [Fixed assets](../accounts/fixed-assets.md)                                                                                          |
| **Reports**                      | Financial statements, outstanding amounts and the report library                   | [Financial statements](../accounts/financial-statements.md), [Reports and report builder](../accounts/reports-and-report-builder.md) |
| **Periods and locks**            | Closing and locking months, and closing the year                                   | [Periods and locks](../accounts/periods-and-locks.md), [Year close](../accounts/year-close.md)                                       |
| **Keyed late**                   | Entries keyed long after they happened, and parcels that left before their invoice | [Keyed late](../accounts/keyed-late.md)                                                                                              |
| **Import**                       | Bringing the books in when the company starts on the software                      | [Books import and export](../accounts/books-import-and-export.md)                                                                    |

### Cash

| Menu entry                                       | What it is for                                                  | Page                                                   |
| ------------------------------------------------ | --------------------------------------------------------------- | ------------------------------------------------------ |
| **Today's sheet**, **Cash sheets**               | Each cash box's day: opened by a count, closed by a blind count | [Cash](../accounts/cash.md#the-days-sheet)             |
| **Petty expenses**                               | Small expenses paid from a box                                  | [Cash](../accounts/cash.md#petty-expenses-and-refills) |
| **Expense claims**                               | Staff's own-pocket spending, approved and paid back             | [Cash](../accounts/cash.md#expense-claims)             |
| **Differences to resolve**                       | Counts that did not match the books                             | [Cash](../accounts/cash.md#settling-a-difference)      |
| **Exchange at the counter**, **Counter summary** | Returns and exchanges at the till, and the counter's day        | [Counter sales](../accounts/counter.md)                |

### Payroll

| Menu entry                             | What it is for                                       | Page                                                                 |
| -------------------------------------- | ---------------------------------------------------- | -------------------------------------------------------------------- |
| **My attendance**                      | A person's own attendance and leave                  | [Attendance and leave](../payroll/attendance-and-leave.md)           |
| **My commission**                      | A salesman's own commission                          | [Sales commission](../accounts/sales-commission.md)                  |
| **Employees**, **Salary structures**   | Employees and how their pay is made up               | [Employees and pay](../payroll/employees-and-pay.md)                 |
| **Attendance and leave**               | A location's month of attendance, leave and holidays | [Attendance and leave](../payroll/attendance-and-leave.md)           |
| **Payroll runs**                       | The month's payroll, from draft to payslips          | [Payroll runs and payslips](../payroll/payroll-runs-and-payslips.md) |
| **Increments**, **Advances and loans** | Pay revisions, advances and their recovery           | [Employees and pay](../payroll/employees-and-pay.md)                 |
| **Sales commission**                   | Commission earned on counter bills                   | [Sales commission](../accounts/sales-commission.md)                  |
| **Statutory returns**                  | PF, ESI, professional tax and salary TDS             | [Statutory returns and tax](../payroll/statutory-returns-and-tax.md) |

The area as a whole is introduced on [Payroll overview](../payroll/overview.md).

### Purchases and Stock

| Menu entry                                                                     | What it is for                                            | Page                                                                     |
| ------------------------------------------------------------------------------ | --------------------------------------------------------- | ------------------------------------------------------------------------ |
| **Purchase orders**, **Purchase entries**, **Purchase returns**, **Suppliers** | Buying from suppliers, receiving goods, sending them back | [Purchases and stock](./purchases-and-stock.md)                          |
| **Expense bills**                                                              | Bills for services and expenses, with their GST credit    | [Expense bills](../accounts/expense-bills.md)                            |
| **Opening stock**                                                              | The stock the books start with                            | [Purchases and stock](./purchases-and-stock.md#opening-stock)            |
| **All stock**, **Held stock**, **Movements**, **Reports**, **Reorder list**    | What is on hand, held and free to sell, and its history   | [Purchases and stock](./purchases-and-stock.md)                          |
| **Approvals**                                                                  | Stock adjustments waiting for a second person             | [Purchases and stock](./purchases-and-stock.md#stock-adjustments)        |
| **Stock counts**                                                               | Counting stock and settling the differences               | [Purchases and stock](./purchases-and-stock.md#stock-counts-by-location) |
| **Stock by location**, **Transfers**                                           | Stock at each location and moves between them             | [Stock transfers](../accounts/transfers.md)                              |

### Orders

| Menu entry       | What it is for                         | Page                                                          |
| ---------------- | -------------------------------------- | ------------------------------------------------------------- |
| **All Orders**   | The order list and each order's page   | [Orders list and order page](./orders-list-and-order-page.md) |
| **Create Order** | An order taken by staff for a customer | [Create order](./create-order.md)                             |

How a paid order becomes a delivered parcel is on [Order fulfilment](../business-flows/order-fulfilment.md); the rules of ordering by staff are on [Admin ordering, zones and payments](../business-flows/admin-ordering-and-zones.md).

### Content and selling

| Menu entry                        | What it is for                                                       | Page                                                                        |
| --------------------------------- | -------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| **Media**                         | The file manager: photos, versions, folders, Trash                   | [Media page](./media-page.md)                                               |
| **Blog**                          | All Blogs, Categories and Tags                                       | [Blog screens](./blog.md)                                                   |
| **Pages**                         | The four legal pages                                                 | [Pages](./pages.md)                                                         |
| **Shipping**                      | Overview, Rule sets, Where rules apply, Couriers, Orders sent abroad | [Shipping](./shipping.md)                                                   |
| **Coupons**                       | Coupon codes and their rules                                         | [Coupons](./coupons.md)                                                     |
| **Events**                        | All Events, New Launch and New Sale                                  | [Launch and sale events](../business-flows/events.md)                       |
| **currencies**                    | The currencies the shop shows and their rates                        | [Currencies and Payment method](./currencies-and-payments.md)               |
| **Reviews**                       | Product reviews, moderated by staff                                  | [Reviews, FAQ, questions and home banners](./storefront-content.md#reviews) |
| **FAQ's**                         | Shop-wide questions and answers                                      | [Reviews, FAQ, questions and home banners](./storefront-content.md#faqs)    |
| **Taxes**, **Points**, **Refund** | Scaffold screens; see [Limitations](#limitations)                    |                                                                             |

### Store Front

| Menu entry              | What it is for                                       | Page                                                                                                                           |
| ----------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| **Page Builder**        | The layout of the home page and other built pages    | [Page Builder](./page-builder.md)                                                                                              |
| **Theme Options**       | A form for the shop's look and wording               | [Theme options and Storefront settings](./theme-options-and-storefront-settings.md#theme-options)                              |
| **Home banners**        | The home hero and promo banners                      | [Reviews, FAQ, questions and home banners](./storefront-content.md#home-banners)                                               |
| **Storefront settings** | Search order, the YouTube channel and the share menu | [Theme options and Storefront settings](./theme-options-and-storefront-settings.md#storefront-settings), [Videos](./videos.md) |

### Settings

| Menu entry                   | What it is for                                                                          | Page                                                                                                   |
| ---------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| **General**                  | A scaffold form; its Online payment gateways tab chooses the gateway for each currency  | [Currencies and Payment method](./currencies-and-payments.md)                                          |
| **Brand Kit**                | Logos, the shop's name, social profiles, loaders, the admin's theme colour              | [Brand Kit](./brand-kit.md)                                                                            |
| **Stores**                   | The physical stores shown on Contact Us                                                 | [Stores](./stores.md)                                                                                  |
| **Mailboxes**                | The Gmail mailboxes the Inbox reads                                                     | [Inbox and mailboxes](./inbox-and-mailboxes.md)                                                        |
| **Languages**                | The languages of the admin and the shop                                                 | [Languages](./languages.md)                                                                            |
| **Countries we don't offer** | The countries left out of every country and phone-code list                             | [Countries we don't offer](./countries-not-offered.md)                                                 |
| **Image profiles**           | The shapes and sizes the image worker makes                                             | [Image profiles](./image-profiles.md)                                                                  |
| **Communications**           | Which channels carry each message                                                       | [Communications](./communications.md)                                                                  |
| **Gift cards**               | Gift card amounts and rules                                                             | [Gift cards](../business-flows/gift-cards.md)                                                          |
| **Purchases and stock**      | Settings for buying and stock                                                           | [Purchases and stock](./purchases-and-stock.md)                                                        |
| **Date rules**               | How late an entry may be keyed, how far ahead a plan may be, how far back staff may go  | [Date rules](./date-rules.md)                                                                          |
| **Shop details**             | The phone and email documents print, and where the names, GSTIN and address are changed | [Purchases and stock](./purchases-and-stock.md)                                                        |
| **Company**                  | The kind of business, its numbers, owners, books start and turnover                     | [Accounts templates](../accounts/accounts-templates.md#company-setup)                                  |
| **GST registrations**        | Each GSTIN with its dated terms                                                         | [GST returns](../accounts/gst-returns.md#which-returns-a-gstin-files)                                  |
| **Document numbering**       | Number series for every document                                                        | [Document numbering](./document-numbering.md)                                                          |
| **Cash boxes**               | Cash boxes, notes and coins, and the cash rules                                         | [Cash](../accounts/cash.md)                                                                            |
| **Payment methods**          | Ways of paying, with their machines, QR codes and couriers                              | [Payment methods](../accounts/payment-methods.md)                                                      |
| **Audit trail**              | Who changed what, across the admin                                                      | [Users, roles and audit](./users-roles-and-audit.md#audit-trail)                                       |
| **Payroll rules**            | Payroll rules as dated versions                                                         | [Payroll rules](../accounts/payroll-rules.md)                                                          |
| **Accounts templates**       | Charts of accounts, tax rule sets and report templates                                  | [Accounts templates](../accounts/accounts-templates.md), [Tax rule sets](../accounts/tax-rule-sets.md) |
| **Locations**                | Warehouses, stores and offices, and who works where                                     | [Locations](./locations.md)                                                                            |
| **Order routing**            | Where an online order ships from                                                        | [Order routing](./order-routing.md)                                                                    |
| **E-invoice and e-way bill** | How e-documents are made, and the provider                                              | [E-invoice and e-way bill](../gst-edocs/overview.md)                                                   |
| **Features**                 | Switches for whole features, such as tax invoices                                       | [Accounts templates](../accounts/accounts-templates.md#feature-switches)                               |
| **Document Formats**         | The printed look of every document                                                      | [Document formats](./document-formats.md)                                                              |
| **Notification settings**    | Channel switches and the template of each message                                       | [Notification settings](./notifications-settings.md)                                                   |
| **Offer SMS hours**          | When offer SMS go to each country                                                       | [Offer SMS hours](./offer-sms-hours.md)                                                                |
| **Insights**                 | Settings of the Insights area                                                           | [Business insights](./insights.md)                                                                     |
| **Commission rules**         | Rule sets for sales commission and where they apply                                     | [Sales commission](../accounts/sales-commission.md#rule-sets)                                          |

## For developers

Read these in order before changing the admin:

1. [Application atlas](./application-atlas): filter features by status.
2. [Routing and shell](./routing-and-shell): follow a URL through guards, layouts and feature routes.
3. [State and data](./state-and-data): queries, stores, interceptors and data sources.
4. [Forms, tables, and CRUD](./forms-tables-and-crud): the established interaction patterns.
5. [Styles and dark mode](./styles-and-dark-mode.md): the style layers, named colours and dark mode.
6. [Contributor recipes](./contributor-recipes): add a feature step by step.

### Mental model

A request for a screen passes the router and its guards, lands in a shell, and loads one feature. The feature reads through a query and a typed gateway, from the API or, on the scaffold screens, from a static file.

```mermaid
flowchart LR
    Operator["Operator"] --> Router["Angular Router"]
    Router --> Guard["Authentication and permission guards"]
    Guard --> Shell["Content or full-page shell"]
    Shell --> Feature["Lazy feature route"]
    Feature --> Query["TanStack query"]
    Query --> Gateway["Typed gateway or service"]
    Gateway --> Source{"Data source"}
    Source --> API["Saha Textile API"]
    Source --> JSON["Static JSON files in public/assets/data"]
```

### Capabilities

These parts of the application serve every screen.

| Capability       | How it works                                                                                                                              |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Route graph      | Authentication, two shells, a permission guard on every page, a fallback and about fifty lazy feature families                            |
| Admin shell      | Header, sidebar, footer, loader, page wrapper and the floating Quick add button                                                           |
| Authentication   | Cookie sessions, password and PIN sign-in, recovery, invites and the idle lock                                                            |
| Account Security | PIN, password and session management at `/account`                                                                                        |
| Authority        | One role and extra permissions for each person, against the permission registry; see [Users, roles and audit](./users-roles-and-audit.md) |
| Locations        | The location pill and the screens that follow the person's locations; see [Users, roles and audit](./users-roles-and-audit.md#locations)  |
| Tables and forms | Shared search, pagination, selection that survives paging, actions and permission-aware UI                                                |
| Languages        | Every screen in English and Bengali, and one Language switch on each form with language-bound fields; see [Languages](./languages.md)     |
| Header search    | Finds admin pages, Storefront settings tabs and Brand Kit sections from the header box; see [Admin search](./search.md)                   |
| Exports          | CSV, Excel and PDF from lists; see [Exports](./exports.md)                                                                                |
| Theme colour     | One colour for every admin screen, set in the Brand Kit and read by every style; see [Brand Kit](./brand-kit.md#admin-theme-colour)       |

### Feature families

The content shell lazy-loads one family per first URL segment: dashboard, insights, account, role, admin-user, customer, attribute, measurement, addon-template, tag, redirect, search-term, storefront-setting, blog, page, tax, category, shipping, media, event, coupon, product, currency, gift-cards, customer-ledger, point, setting, accounts, cash, transfers, worklist, payroll, order-status, order, theme-option, page-builder, home-banners, review, faq, inbox, notification, refund, purchase-entries, expense-bills, stock-counts, opening-stock, stock, purchase-returns, purchase-orders, suppliers, businesses, zones and qna. The full shell holds `error`; `auth` is matched before both shells.

### Directory ownership

| Directory                | Owns                                                                               | Should not own               |
| ------------------------ | ---------------------------------------------------------------------------------- | ---------------------------- |
| `routes/`, `*.routes.ts` | URL composition and lazy boundaries                                                | Domain rules                 |
| `layout/`                | Admin chrome and page shells                                                       | Feature CRUD logic           |
| `features/`              | Operator workflows and presentation                                                | Hard-coded transport         |
| `core/<area>/`           | Typed gateways to the API, one folder per area                                     | Presentation                 |
| `core/insights/`         | The Insights gateway, `InsightsState` and chart colours                            | Page layout                  |
| `data-access/queries/`   | Remote cache keys and read lifecycles                                              | Form-local state             |
| `data-access/services/`  | Typed transport methods                                                            | Authorization policy         |
| `core/state/`            | Session, menu, settings, loader and cart state; whether a form has read its record | Copies of remote collections |
| `shared/ui/`             | Tables, fields, upload controls, modals, pagination                                | Feature orchestration        |
| `shared/directives/`     | Reusable presentation behaviour                                                    | Access control               |

:::danger UI permissions are not authorization
Hiding an action improves usability but does not secure it. The API authenticates the actor and authorizes the resource and action on every request.
:::

### Before making an admin change

- Identify the feature route and its shell.
- Trace every displayed record to its query and service.
- Confirm whether the action is a real write or has no backend.
- Reuse shared table, form and upload components.
- Design writes around shared contracts, error recovery and auditability.

## Limitations

- **Taxes**, **Points** and **Refund** in the menu, the Order statuses screen, **Theme Options**, **Settings › General** (apart from its **Online payment gateways** tab) and the country and state lists read static JSON files shipped with the admin. Actions on those screens that have no endpoint change nothing on the server. Theme Options and Settings › General say so in a notice at the top, and offer no Save except on the tab that saves. The points block of the customer ledger reads no balance, and its buttons save nothing.
- The route guards and the menu shape what a person sees; the API enforces every permission again on each request.

## Where to go next

- [Guides](../guides/overview.md): everyday tasks in these screens, step by step.
- [Accounts and tax](../accounts/overview.md) and [Payroll and attendance](../payroll/overview.md): the Accounts, Cash and Payroll menu groups in full.
- [Business and commerce journey atlas](../business-flows/overview.mdx): the journeys the screens take part in.
- [Frontend engineering system](../frontend/engineering-system.mdx): the rules the admin shares with the storefront.
- [Backend platform atlas](../backend/overview.mdx): the API behind every screen.
