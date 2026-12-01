# Database Schema

The project's MySQL database has two tables: rets_property (active listings) and california_sold (sold homes).
Join them with CAST(rets_property.L_ListingID AS UNSIGNED) = california_sold.ListingKey, or by city / ZIP for market-level analysis.

## rets_property overview

rets_property holds the ACTIVE listings (homes for sale now). Its core search fields use IDX's legacy names (L_SystemPrice, L_Keyword2, LM_Dec_3, LM_Int2_3, L_City); other fields use RESO names. It has 55,212 rows and 126 columns.

## rets_property columns

All 126 columns in rets_property:
id, L_ListingID, L_DisplayId, L_Address, L_Zip, LM_char10_70, L_AddressStreet, L_City,
L_State, L_Class, L_Type_, L_Keyword2, LM_Dec_3, L_Keyword1, L_Keyword5, L_Keyword7,
L_SystemPrice, LM_Int2_3, ModificationTimestamp, ListingContractDate, LMD_MP_Latitude, LMD_MP_Longitude, LA1_UserFirstName, LA1_UserLastName,
L_Status, LO1_OrganizationName, L_Remarks, L_Photos, PhotoTime, PhotoCount, Flooring, ViewYN,
PoolPrivateYN, DaysOnMarket, AssociationFeeFrequency, AttachedGarageYN, SubdivisionName, YearBuilt, FireplaceYN, MainLevelBedrooms,
NewConstructionYN, HighSchoolDistrict, AssociationFee, Fencing, up_date, active_check, latlonfill, LivingAreaUnits,
LivingAreaSource, LotSizeUnits, ElevationUnits, HumanModifiedYN, AdditionalParcelsYN, SeniorCommunityYN, HeatingYN, Appliances,
AssociationYN, LandLeaseYN, DaysOnMarketReplicationIncreasingYN, CoolingYN, GarageYN, PropertyAttachedYN, SpaYN, DaysOnMarketReplication,
CumulativeDaysOnMarket, BathroomsHalf, NumberOfUnitsTotal, OpenParkingSpaces, StoriesTotal, EntryLevel, PreviousListPrice, LotSizeAcres,
LotSizeSquareFeet, LotSizeArea, StatusChangeTimestamp, MajorChangeTimestamp, PriceChangeTimestamp, OriginalEntryTimestamp, OnMarketDate, BackOnMarketDate,
DaysOnMarketReplicationDate, ListAgentOfficePhone, ListOfficeEmail, ListAgentEmail, ListAgentDirectPhone, ListAgentAOR, ListAgentFullName, CoListAgentFullName,
ListAgentKey, ParcelNumber, UniversalParcelId, TaxLot, CountyOrParish, PostalCity, CountrySubdivision, AssociationName,
AssociationFee2Frequency, AssociationAmenities, CommonInterest, CommonWalls, PropertySubTypeAdditional, StandardStatus, PreviousStandardStatus, StructureType,
PropertyCondition, ArchitecturalStyle, Cooling, Heating, WaterSource, Roof, View, FireplaceFeatures,
SpecialListingConditions, InteriorFeatures, PatioAndPorchFeatures, PoolFeatures, CommunityFeatures, SecurityFeatures, SpaFeatures, LotFeatures,
ListingTerms, Disclosures, EntryLocation, OccupantType, RoomType, PhotosChangeTimestamp.

## rets_property field types and meanings

- id (int): primary key (auto-increment)
- L_ListingID (varchar(255)): MLS system listing ID; joins to california_sold.ListingKey
- L_DisplayId (varchar(255)): MLS number shown to users ("MLS#")
- L_Address (varchar(100)): street address
- L_Zip (varchar(20)): ZIP code
- LM_char10_70 (varchar(50))
- L_AddressStreet (varchar(50))
- L_City (varchar(50)): city
- L_State (varchar(50)): state
- L_Class (varchar(50)): property class (all rows are Residential)
- L_Type_ (varchar(50)): property subtype: SingleFamilyResidence, Condominium, Townhouse, ...
- L_Keyword2 (int): bedrooms
- LM_Dec_3 (decimal(4,1)): bathrooms (decimal, e.g. 2.5)
- L_Keyword1 (varchar(50)): lot size (text)
- L_Keyword5 (int)
- L_Keyword7 (varchar(50))
- L_SystemPrice (int): current list price in dollars
- LM_Int2_3 (int): living area in square feet
- ModificationTimestamp (datetime): last modified time
- ListingContractDate (date): date the listing agreement was signed
- LMD_MP_Latitude (decimal(18,15)): latitude
- LMD_MP_Longitude (decimal(19,15)): longitude
- LA1_UserFirstName (varchar(50)): listing agent first name
- LA1_UserLastName (varchar(50)): listing agent last name
- L_Status (varchar(50)): listing status (Active)
- LO1_OrganizationName (varchar(100)): listing brokerage
- L_Remarks (mediumtext): listing description written by the agent
- L_Photos (longtext): JSON array of photo URLs
- PhotoTime (timestamp)
- PhotoCount (int): number of photos
- Flooring (varchar(100))
- ViewYN (varchar(50)): has a view ('1' = yes)
- PoolPrivateYN (varchar(50)): private pool ('1' = yes)
- DaysOnMarket (int): days on market at data pull
- AssociationFeeFrequency (varchar(50))
- AttachedGarageYN (varchar(50))
- SubdivisionName (varchar(100))
- YearBuilt (int): year built
- FireplaceYN (varchar(50)): has a fireplace
- MainLevelBedrooms (int)
- NewConstructionYN (varchar(50))
- HighSchoolDistrict (varchar(100))
- AssociationFee (int): monthly HOA fee
- Fencing (varchar(100))
- up_date (timestamp)
- active_check (timestamp)
- latlonfill (int)
- LivingAreaUnits (varchar(16))
- LivingAreaSource (varchar(64))
- LotSizeUnits (varchar(32))
- ElevationUnits (varchar(16))
- HumanModifiedYN (tinyint(1))
- AdditionalParcelsYN (tinyint(1))
- SeniorCommunityYN (tinyint(1))
- HeatingYN (tinyint(1))
- Appliances (text)
- AssociationYN (tinyint(1))
- LandLeaseYN (tinyint(1))
- DaysOnMarketReplicationIncreasingYN (tinyint(1))
- CoolingYN (tinyint(1))
- GarageYN (tinyint(1))
- PropertyAttachedYN (tinyint(1))
- SpaYN (tinyint(1))
- DaysOnMarketReplication (int)
- CumulativeDaysOnMarket (int)
- BathroomsHalf (int)
- NumberOfUnitsTotal (int)
- OpenParkingSpaces (int)
- StoriesTotal (int)
- EntryLevel (int)
- PreviousListPrice (decimal(12,0)): prior list price (price reductions)
- LotSizeAcres (decimal(10,4))
- LotSizeSquareFeet (decimal(14,2))
- LotSizeArea (decimal(14,2))
- StatusChangeTimestamp (datetime)
- MajorChangeTimestamp (datetime)
- PriceChangeTimestamp (datetime)
- OriginalEntryTimestamp (datetime)
- OnMarketDate (date)
- BackOnMarketDate (date)
- DaysOnMarketReplicationDate (date)
- ListAgentOfficePhone (varchar(32))
- ListOfficeEmail (varchar(191))
- ListAgentEmail (varchar(191))
- ListAgentDirectPhone (varchar(32))
- ListAgentAOR (varchar(64))
- ListAgentFullName (varchar(128))
- CoListAgentFullName (varchar(128))
- ListAgentKey (varchar(64))
- ParcelNumber (varchar(64))
- UniversalParcelId (varchar(64))
- TaxLot (varchar(64))
- CountyOrParish (varchar(128))
- PostalCity (varchar(128))
- CountrySubdivision (varchar(64))
- AssociationName (varchar(128))
- AssociationFee2Frequency (varchar(32))
- AssociationAmenities (text)
- CommonInterest (varchar(64))
- CommonWalls (varchar(64))
- PropertySubTypeAdditional (varchar(128))
- StandardStatus (varchar(32)): RESO standard status
- PreviousStandardStatus (varchar(32))
- StructureType (varchar(64))
- PropertyCondition (varchar(64))
- ArchitecturalStyle (varchar(128)): architectural style
- Cooling (varchar(128))
- Heating (varchar(128))
- WaterSource (varchar(128))
- Roof (varchar(64))
- View (varchar(128)): view types (Mountains, Ocean, ...)
- FireplaceFeatures (text)
- SpecialListingConditions (text)
- InteriorFeatures (text)
- PatioAndPorchFeatures (text)
- PoolFeatures (text)
- CommunityFeatures (text)
- SecurityFeatures (text)
- SpaFeatures (text)
- LotFeatures (text)
- ListingTerms (text)
- Disclosures (text)
- EntryLocation (varchar(128))
- OccupantType (varchar(64))
- RoomType (text)
- PhotosChangeTimestamp (datetime)

## california_sold overview

california_sold holds CLOSED sales (sold homes) used for market stats and comps. Its columns use RESO-standard names (ClosePrice, CloseDate, DaysOnMarket, LivingArea, ...). It has 98,552 rows and 46 columns.

## california_sold columns

All 46 columns in california_sold:
ListingKey, ViewYN, WaterfrontYN, BasementYN, PoolPrivateYN, OriginalListPrice, CloseDate, ClosePrice,
ListAgentFirstName, ListAgentLastName, Latitude, Longitude, UnparsedAddress, PropertyType, LivingArea, ListPrice,
DaysOnMarket, ListOfficeName, BuyerOfficeName, ListAgentFullName, BuyerAgentFirstName, BuyerAgentLastName, AttachedGarageYN, ParkingTotal,
PropertySubType, LotSizeAcres, SubdivisionName, YearBuilt, BathroomsTotalInteger, City, BedroomsTotal, PurchaseContractDate,
ListingContractDate, StateOrProvince, MiddleOrJuniorSchool, FireplaceYN, Stories, HighSchool, Levels, MainLevelBedrooms,
NewConstructionYN, GarageSpaces, HighSchoolDistrict, PostalCode, AssociationFee, LotSizeSquareFeet.

## california_sold field types and meanings

- ListingKey (bigint): listing ID; joins to rets_property.L_ListingID
- ViewYN (varchar(255))
- WaterfrontYN (varchar(255))
- BasementYN (varchar(255))
- PoolPrivateYN (varchar(255))
- OriginalListPrice (double): first asking price
- CloseDate (varchar(255)): date the sale closed (YYYY-MM-DD)
- ClosePrice (double): final sale price
- ListAgentFirstName (varchar(255))
- ListAgentLastName (varchar(255))
- Latitude (double)
- Longitude (double)
- UnparsedAddress (varchar(255)): street address
- PropertyType (varchar(255)): Residential
- LivingArea (double): living area in square feet
- ListPrice (double): list price when it went under contract
- DaysOnMarket (bigint): days from listing to contract
- ListOfficeName (varchar(255))
- BuyerOfficeName (varchar(255))
- ListAgentFullName (varchar(255))
- BuyerAgentFirstName (varchar(255))
- BuyerAgentLastName (varchar(255))
- AttachedGarageYN (varchar(255))
- ParkingTotal (double)
- PropertySubType (varchar(255)): SingleFamilyResidence, Condominium, Townhouse, ...
- LotSizeAcres (double): lot size in acres
- SubdivisionName (varchar(255))
- YearBuilt (double): year built
- BathroomsTotalInteger (double): bathrooms
- City (varchar(255)): city
- BedroomsTotal (double): bedrooms
- PurchaseContractDate (varchar(255)): date the offer was accepted
- ListingContractDate (varchar(255)): date the listing started
- StateOrProvince (varchar(255))
- MiddleOrJuniorSchool (varchar(255))
- FireplaceYN (varchar(255))
- Stories (double)
- HighSchool (varchar(255))
- Levels (varchar(255))
- MainLevelBedrooms (double)
- NewConstructionYN (varchar(255))
- GarageSpaces (double)
- HighSchoolDistrict (varchar(255))
- PostalCode (varchar(255)): ZIP code
- AssociationFee (double): monthly HOA fee
- LotSizeSquareFeet (double)
