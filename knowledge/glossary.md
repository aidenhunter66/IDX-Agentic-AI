# Real Estate Data Glossary

Terminology for real estate data analysis, written for this project as a stand-in for the
Real Estate Data Analyst Primer. Where a term maps to a column in our MySQL tables
(rets_property for active listings, california_sold for closed sales), the column is named.

## Listing timing

### DOM (Days on Market)
DOM means Days on Market: the number of days a property has been listed for sale. It usually
counts from the date the listing went live (or the listing contract date) until the seller
accepts an offer and the home goes under contract, or until today if it is still active.
Low DOM means homes are selling quickly (a hot market); high DOM means homes are sitting.
In our data: california_sold.DaysOnMarket (days from listing to contract for sold homes) and
rets_property.DaysOnMarket (days on market at the time of the data pull for active listings).
Our Week 5 market summaries report the median and average DOM per city.

### CDOM (Cumulative Days on Market)
CDOM means Cumulative Days on Market: total days on market across relistings. If a home is
withdrawn and relisted, DOM may reset to zero but CDOM keeps counting, so CDOM is the more honest
measure of how long a property has really been for sale. The RESO field is CumulativeDaysOnMarket.

### Listing contract date
The date the seller signed the listing agreement with the brokerage (ListingContractDate).

### Purchase contract date
The date the seller accepted a buyer's offer (california_sold.PurchaseContractDate). The time
between this and the close date is the escrow period.

### Close date
The date the sale is finalized and ownership transfers (california_sold.CloseDate).

## Price measures

### List price, original list price, close price
List price (ListPrice, rets_property.L_SystemPrice) is the current asking price.
Original list price (OriginalListPrice) is the asking price when the home was first listed.
Close price (ClosePrice) is the final price the buyer actually paid.
A gap between original list price and list price means the seller made price reductions.

### List-to-close ratio (sale-to-list ratio)
The list-to-close ratio, also called the sale-to-list ratio or close-to-list ratio, compares
what a home sold for with what it was listed for:
  list-to-close ratio = ClosePrice / ListPrice x 100%
A ratio of 100% means the home sold exactly at asking price. Above 100% (for example 104%)
means buyers paid over asking, usually because of multiple offers, which signals a seller's
market. Below 100% (for example 96%) means homes are selling under asking and buyers have
negotiating power. Using OriginalListPrice instead of ListPrice shows the discount from the
first asking price, including any price cuts. Our Week 5 market summaries show this as
"Sale-to-list: X% of asking (median)" plus the share of homes that sold over asking.

### Price per square foot ($/sqft)
Price divided by finished living area: ClosePrice / LivingArea for sold homes, or
L_SystemPrice / LM_Int2_3 for active listings. It lets you compare homes of different sizes.

### Median vs average price
The median is the middle value when prices are sorted; the average (mean) is the sum divided by
the count. A few very expensive sales pull the average up, so the median is the standard
measure of a typical home price.

### Price reduction
A drop in list price while the home is on the market. In rets_property, PreviousListPrice
compared with L_SystemPrice shows a reduction.

## Valuation

### Comps (comparable sales)
Comps are recently sold homes similar to a subject property: same area, similar size, type,
bedrooms and age, usually sold within the last 3 to 6 months. Agents and appraisers use comps
to estimate what a home is worth. Our Week 7 recommendation engine estimates a comp price as
the average $/sqft of same-city sales within +/-20% of the size in the last 6 months, times the
home's square footage.

### CMA (Comparative Market Analysis)
A report an agent prepares using comps to recommend a list price or offer price.

### Appraisal
An independent professional estimate of a home's value, usually required by the lender. If the
appraisal comes in below the contract price, the buyer may need to renegotiate or pay the gap.

### Cap rate (capitalization rate)
Cap rate is a return measure for investment (income) property:
  cap rate = net operating income (NOI) / property value x 100%
NOI is yearly rent minus operating expenses (taxes, insurance, maintenance, management), before
mortgage payments. A $1,000,000 property with $50,000 NOI has a 5% cap rate. Higher cap rates
mean higher return but usually higher risk or a weaker location.

### Gross rent multiplier (GRM)
Price divided by yearly gross rent. A quick screen for rental properties.

## Market conditions

### Months of supply (months of inventory)
How many months it would take to sell all current active listings at the recent sales pace:
  months of supply = active listings / average closed sales per month
Under about 4 months is a seller's market, 4 to 6 months is balanced, over 6 months is a
buyer's market. Our Week 5 summaries compute it from rets_property active listings and
california_sold monthly sales.

### Absorption rate
The share of inventory that sells each month (the inverse of months of supply). A 25% absorption
rate means about a quarter of active listings sell each month.

### Seller's market vs buyer's market
A seller's market has low inventory, low DOM, and homes selling at or above asking
(list-to-close ratio at or over 100%). A buyer's market has high inventory, rising DOM, more
price reductions, and sales under asking.

### Inventory
The number of active listings for sale at a point in time.

## Transaction terms

### Escrow
Escrow is the period, and the neutral third party, between an accepted offer and closing. The
escrow company holds the buyer's deposit and funds, collects documents, and releases money and
title only when every condition of the contract is met. In California escrow typically lasts
about 30 to 45 days.

### Earnest money deposit (EMD)
A good-faith deposit (often 1% to 3% of the price) the buyer places in escrow after the offer is
accepted. It is applied to the purchase at closing.

### Contingency
A condition that must be met for the sale to go through, such as an inspection contingency,
appraisal contingency, or loan contingency. If it isn't met, the buyer can usually cancel and
keep their deposit.

### Listing statuses
Active (for sale), Active Under Contract or Pending (offer accepted, in escrow), Closed (sold),
Withdrawn, Expired, and Canceled. RESO's standard field is StandardStatus; rets_property also
has L_Status.

### HOA (homeowners association)
An association that manages a community's shared areas and rules, funded by a monthly HOA fee
(AssociationFee). Common in condos, townhomes, and planned communities.

### APN (assessor's parcel number)
The ID the county assessor gives each parcel of land (ParcelNumber).

## Data standards

### MLS (Multiple Listing Service)
A database of listings shared by brokers in a region so they can cooperate on sales. Each listing
has an MLS number (rets_property.L_DisplayId).

### IDX (Internet Data Exchange)
The rules and data feeds that let brokers display other brokers' MLS listings on their own
websites. This project's active listings come from an IDX feed.

### RESO and the RESO Data Dictionary
RESO (Real Estate Standards Organization) publishes the Data Dictionary, a standard set of field
names (ListPrice, ClosePrice, DaysOnMarket, LivingArea, BedroomsTotal...) so data from different
MLSs uses the same names. california_sold uses RESO names almost entirely.

### RETS and RESO Web API
RETS was the older standard protocol for transferring MLS data; the RESO Web API is the modern
replacement. Trestle (by Cotality, formerly CoreLogic) is a platform that delivers MLS data
through these standards.
