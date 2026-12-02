// The limits of what people type in the Ads › Pilot screens (`web/pages/ads/pilot/*`: Launch, Pilote, Tree, Hub): a
// campaign's name, the ad's media count and main text, the Messenger welcome text and questions, a new lead form's
// name, the AI idea, the daily budget in dollars, the age range, the owner's guard (max raise, « ask me above ») and a
// new daily budget set from the Hub. Checked by the server (`core/modules/adslaunch.ts › LaunchSpec`, `ads.launch.copy`,
// `adsmgr.ts › GuardInput`, `ads.ctl.act`, `adstree.ts › ads.tree.campaign`) and applied by the web forms. One place:
// change them here only.
//
// Differs, kept on purpose (not here): the headline box stops at 80 while the server takes 255; the bid box starts at
// 0.1 $ while the server takes anything above 0; the DZD bid limit box takes 0 (= no limit, sent as null) while the
// server takes 1 – 1 000 000.

export const ADS_PILOT_LIMITS = {
  /** a Meta campaign's name (`LaunchSpec › name`, `ads.tree.campaign › name`) */
  campaignNameMax: 200,
  /** photos/videos in one ad (`LaunchSpec › mediaIds`) */
  mediaMax: 10,
  /** the ad's main text (`LaunchSpec › text.primary`) */
  primaryTextMax: 2000,
  /** Messenger welcome: the text and each quick question (`LaunchSpec › welcome`) */
  welcomeTextMax: 300,
  welcomeQuestionMax: 80,
  /** a new lead form's name (`LaunchSpec › newForm.name`) */
  newFormNameMax: 100,
  /** the idea given to the AI text writer (`ads.launch.copy › idea`) */
  ideaMax: 400,
  /** the daily budget in dollars at launch (`LaunchSpec › budgetUsd`) */
  budgetUsdMin: 1,
  budgetUsdMax: 10_000,
  /** the age range (`LaunchSpec › ageMin`, `ageMax`) */
  ageMin: 18,
  ageMax: 65,
  /** the owner's guard: biggest raise in % and « ask me above N $ » (`adsmgr.ts › GuardInput`) */
  maxRaisePctMin: 5,
  maxRaisePctMax: 200,
  yesAboveUsdMin: 1,
  yesAboveUsdMax: 100_000,
  /** a new daily budget in dollars set from the Hub (`ads.ctl.act › usd`) */
  dailyUsdMin: 1,
  dailyUsdMax: 100_000,
} as const;
