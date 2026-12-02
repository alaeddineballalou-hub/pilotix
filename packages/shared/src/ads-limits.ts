// The limits of what people type in the Ads pages (`web/pages/ads/*`, apart from the Pilot screens in `ads/pilot/*`):
// a WhatsApp campaign's name, message, audience days and daily pace, a Meta catalogue list's name, a lead form's
// duplicate days, an influencer's name and note, the marketers' payment rules and price, the month's dollar rate, and
// Spy's keywords, tags, own pages, ads per keyword and niche. Checked by the server (`core/modules/campaigns.ts ›
// AudienceInput`, `CampaignInput`, `campaigns.settings`, `metacatalog.ts › metacatalog.listSave`, `leads.ts ›
// leads.formSave`, `partners.ts › AddIn`, `partners.note`, `marketers.ts › mk.rules`, `mk.price`, `ads.ts › ads.setFx`,
// `spy.ts › KeywordInput`, `spy.keywords.save`, `spy.tagsSave`, `SettingsInput`, `spy.niche`) and applied by the web
// forms. One place: change them here only.

export const ADS_LIMITS = {
  /** a WhatsApp campaign's name and message (`campaigns.ts › CampaignInput › name`, `body`) */
  campaignNameMax: 120,
  campaignBodyMax: 1000,
  /** « last order more than / less than N days » (`AudienceInput › minDays`, `maxDays`) */
  audienceDaysMin: 0,
  audienceDaysMax: 3650,
  /** messages sent per day (`campaigns.settings › perDay`) */
  perDayMin: 10,
  perDayMax: 100_000,
  /** a Meta catalogue list's name (`metacatalog.listSave › name`) */
  catalogListNameMax: 80,
  /** a lead form's « same phone within N days » (`leads.formSave › dupDays`) */
  formDupDaysMin: 0,
  formDupDaysMax: 60,
  /** an influencer's name and note (`partners.ts › AddIn › name`, `note`; `partners.note`) */
  partnerNameMax: 120,
  partnerNoteMax: 300,
  /** the marketers' payment rules: threshold as a share of the margin (0.01 = 1 %) and « × the price » (`mk.rules`) */
  mkSeuilMin: 0.01,
  mkSeuilMax: 1,
  mkMultMin: 0,
  mkMultMax: 100,
  /** a marketer's price per success, DA (`mk.price › price`) */
  mkPriceMin: 0,
  mkPriceMax: 10_000_000,
  /** the month's dollar rate, DA for 1 USD (`ads.setFx › rate`) */
  fxRateMin: 1,
  fxRateMax: 10_000,
  /** a Spy keyword, and how many a product keeps (`spy.ts › KeywordInput › q`, `spy.keywords.save › keywords`) */
  spyKeywordMin: 2,
  spyKeywordMax: 60,
  spyKeywordsMax: 12,
  /** the shop's own Spy tags: a tag's label and how many (`spy.tagsSave`) */
  spyTagMax: 30,
  spyTagsMax: 12,
  /** Spy › Réglages: the shop's own pages and ads kept per keyword (`spy.ts › SettingsInput`) */
  spyOwnPagesMax: 2000,
  spyPerKeywordMin: 5,
  spyPerKeywordMax: 100,
  /** a product's niche (`spy.niche › niche`) */
  spyNicheMax: 40,
} as const;
