import { AFTER_SHARED_SQL, GRANTS_SQL, SHARED_SQL } from './platform/shared';
import schema001 from './migrations/001_schema';
import m002 from './migrations/002_orders';
import m003 from './migrations/003_confirmation';
import m004 from './migrations/004_stats';
import m005 from './migrations/005_catalog';
import m006 from './migrations/006_customers';
import m007 from './migrations/007_suivi';
import m008 from './migrations/008_sav';
import m009 from './migrations/009_delivery';
import m010 from './migrations/010_cash';
import m011 from './migrations/011_admin';
import m012 from './migrations/012_ads';
import m013 from './migrations/013_tickets';
import m014 from './migrations/014_own_tracking';
import m015 from './migrations/015_profile';
import m016 from './migrations/016_dellal';
import m017 from './migrations/017_ui';
import m018 from './migrations/018_marketers';
import m019 from './migrations/019_cm';
import m020 from './migrations/020_upsell';
import m021 from './migrations/021_notify';
import m022 from './migrations/022_picking';
import m023 from './migrations/023_sav_satisfaction';
import m024 from './migrations/024_stock';
import m025 from './migrations/025_claims_api';
import m026 from './migrations/026_caisses';
import m027 from './migrations/027_courier_payments';
import m028 from './migrations/028_zr_services';
import m029 from './migrations/029_custom_caisses';
import m030 from './migrations/030_landing';
import m031 from './migrations/031_landing_auto';
import m032 from './migrations/032_safety';
import m033 from './migrations/033_product_details';
import m034 from './migrations/034_product_log';
import m035 from './migrations/035_landing_images';
import m036 from './migrations/036_password_reset';
import m037 from './migrations/037_spy';
import m038 from './migrations/038_user_managers';
import m039 from './migrations/039_sheet_rows';
import m040 from './migrations/040_sheet_memory';
import m041 from './migrations/041_product_options';
import m042 from './migrations/042_archive';
import m043 from './migrations/043_protection';
import m044 from './migrations/044_trust';
import m045 from './migrations/045_agencies';
import m046 from './migrations/046_groups';
import m047 from './migrations/047_landing_w320';
import m048 from './migrations/048_partner_lead';
import m049 from './migrations/049_pixels';
import m050 from './migrations/050_multi_pixels';
import m051 from './migrations/051_fp';
import m052 from './migrations/052_depot_alerts';
import m053 from './migrations/053_push';
import m054 from './migrations/054_dispatch';
import m055 from './migrations/055_livreur';
import m056 from './migrations/056_pilot';
import m057 from './migrations/057_risk_confirms';
import m058 from './migrations/058_can_affect';
import m059 from './migrations/059_courier_fees';
import m060 from './migrations/060_pick_undo';
import m061 from './migrations/061_variant_pricing';
import m062 from './migrations/062_variant_logistics';
import m063 from './migrations/063_product_services';
import m064 from './migrations/064_variant_photo';
import m065 from './migrations/065_receipt_unit_cost';
import m066 from './migrations/066_management_plans';
import m067 from './migrations/067_agency_plan_terms';
import m068 from './migrations/068_payment_bonus_rules';
import m069 from './migrations/069_seller_bonus_offers';
import m070 from './migrations/070_lahja';
import m071 from './migrations/071_lahja_comment';
import m072 from './migrations/072_product_guides';
import m073 from './migrations/073_guide_translations';
import m074 from './migrations/074_landing_variant_photos';
import m075 from './migrations/075_broken_stock';
import m076 from './migrations/076_shared_blacklist';
import m077 from './migrations/077_dellal_auto_order';
import m078 from './migrations/078_ad_currency';
import m079 from './migrations/079_cm_tests';
import m080 from './migrations/080_lead_forms';
import m081 from './migrations/081_cm_planner';
import m082 from './migrations/082_social_manager';
import m083 from './migrations/083_ad_issues';
import m084 from './migrations/084_wa_campaigns';
import m085 from './migrations/085_meta_catalog';
import m086 from './migrations/086_tiktok_catalog';
import m087 from './migrations/087_pilot_ads';
import m088 from './migrations/088_dellal_photos';
import m089 from './migrations/089_product_photos';
import m090 from './migrations/090_catalog_results';
import m091 from './migrations/091_partners';
import m092 from './migrations/092_automations';
import m093 from './migrations/093_rename_memory';
import m094 from './migrations/094_landed_costs';
import m095 from './migrations/095_batches';
import m096 from './migrations/096_pos';
import m097 from './migrations/097_making';
import m098 from './migrations/098_pay';
import m099 from './migrations/099_created_by';
import m100 from './migrations/100_photo_pages';
import m101 from './migrations/101_promo_codes';
import m102 from './migrations/102_product_type';
import m103 from './migrations/103_studio';
import m104 from './migrations/104_landing_hd';
import m105 from './migrations/105_montage';
import m106 from './migrations/106_variant_title_ar';
import m107 from './migrations/107_media_name';
import m108 from './migrations/108_landing_visits';
import m109 from './migrations/109_pilot_checks';
import m110 from './migrations/110_guide_photos';
import m111 from './migrations/111_product_ready';
import m112 from './migrations/112_meta_more_events';
import m113 from './migrations/113_audience_phones';
import m114 from './migrations/114_pilot_checks_kpi';
import m115 from './migrations/115_customer_import';
import m116 from './migrations/116_chat_window';
import m117 from './migrations/117_landing_lists';
import m118 from './migrations/118_ad_groups';
import m119 from './migrations/119_ads_tree';
import m120 from './migrations/120_link_use';
import m121 from './migrations/121_visit_events';
import m122 from './migrations/122_depot_alert_label';
import m123 from './migrations/123_inbox';
import m129 from './migrations/129_abandoned_checkout';
import m130 from './migrations/130_order_came';
import m128 from './migrations/128_agency_sav';
import m124 from './migrations/124_spy_manual_price';
import m125 from './migrations/125_conf_phone';
import m126 from './migrations/126_taken_at';
import m127 from './migrations/127_stopdesk_gone';
import m131 from './migrations/131_spy_page_read';
import m132 from './migrations/132_spy_tags';
import m133 from './migrations/133_spy_videos';
import m134 from './migrations/134_rdv';
import m135 from './migrations/135_claims_courier';
import m136 from './migrations/136_reorder_links';
import m137 from './migrations/137_order_faults';
import m138 from './migrations/138_rappel_action';
import m139 from './migrations/139_fee_taken';
import m140 from './migrations/140_ad_links';
import m141 from './migrations/141_pay_takebacks';
import m142 from './migrations/142_spy_per_product';
import m143 from './migrations/143_commune_links';
import m144 from './migrations/144_stock_recounts';
import m145 from './migrations/145_spy_pages';
import m146 from './migrations/146_page_purchase';
import m147 from './migrations/147_zr_swap_ok';
import m148 from './migrations/148_stock_approval';
import m149 from './migrations/149_reorder';
import m150 from './migrations/150_agency_pay_jobs';
import m151 from './migrations/151_agency_charges';
import m152 from './migrations/152_order_managers';
import m153 from './migrations/153_pay_term_void';
import m154 from './migrations/154_pay_history';
import m155 from './migrations/155_phone_checks';
import m156 from './migrations/156_whatsapp_ad_click';
import m157 from './migrations/157_call_recordings';
import m158 from './migrations/158_instagram_history_cleanup';
import m159 from './migrations/159_call_recordings_phone_at';
import m160 from './migrations/160_sav_missing';
import m161 from './migrations/161_meta_comment_notes';
import m162 from './migrations/162_meta_comment_previews';
import m163 from './migrations/163_cm_post_links';
import m164 from './migrations/164_exchange_tickets';
import m165 from './migrations/165_fault_per_ticket';
import m166 from './migrations/166_cm_comment_gone';
import m167 from './migrations/167_chat_profile';
import m168 from './migrations/168_marketing_pay';
import m169 from './migrations/169_hook_seen';
import m170 from './migrations/170_action_once';
import m171 from './migrations/171_svc_leads';
import m172 from './migrations/172_upsell_no_swap';
import m173 from './migrations/173_phone2_index';
import m174 from './migrations/174_atelier_shots';
import m175 from './migrations/175_svc_rdv';
import m176 from './migrations/176_svc_nego';
import m177 from './migrations/177_answer_turns';

/** The only thing the core needs from a database: run SQL, and run a function in a transaction. */
export interface Db {
  query<T = any>(sql: string, params?: unknown[]): Promise<T[]>;
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
}

export const MIGRATIONS: [string, string][] = [['001_schema', schema001], ['002_orders', m002], ['003_confirmation', m003], ['004_stats', m004], ['005_catalog', m005], ['006_customers', m006], ['007_suivi', m007], ['008_sav', m008], ['009_delivery', m009], ['010_cash', m010], ['011_admin', m011], ['012_ads', m012], ['013_tickets', m013], ['014_own_tracking', m014], ['015_profile', m015], ['016_dellal', m016], ['017_ui', m017], ['018_marketers', m018], ['019_cm', m019], ['020_upsell', m020], ['021_notify', m021], ['022_picking', m022], ['023_sav_satisfaction', m023], ['024_stock', m024], ['025_claims_api', m025], ['026_caisses', m026], ['027_courier_payments', m027], ['028_zr_services', m028], ['029_custom_caisses', m029], ['030_landing', m030], ['031_landing_auto', m031], ['032_safety', m032], ['033_product_details', m033], ['034_product_log', m034], ['035_landing_images', m035], ['036_password_reset', m036], ['037_spy', m037], ['038_user_managers', m038], ['039_sheet_rows', m039], ['040_sheet_memory', m040], ['041_product_options', m041], ['042_archive', m042], ['043_protection', m043], ['044_trust', m044], ['045_agencies', m045], ['046_groups', m046], ['047_landing_w320', m047], ['048_partner_lead', m048], ['049_pixels', m049], ['050_multi_pixels', m050], ['051_fp', m051], ['052_depot_alerts', m052], ['053_push', m053], ['054_dispatch', m054], ['055_livreur', m055], ['056_pilot', m056], ['057_risk_confirms', m057], ['058_can_affect', m058], ['059_courier_fees', m059], ['060_pick_undo', m060], ['061_variant_pricing', m061], ['062_variant_logistics', m062], ['063_product_services', m063], ['064_variant_photo', m064], ['065_receipt_unit_cost', m065], ['066_management_plans', m066], ['067_agency_plan_terms', m067], ['068_payment_bonus_rules', m068], ['069_seller_bonus_offers', m069], ['070_lahja', m070], ['071_lahja_comment', m071], ['072_product_guides', m072], ['073_guide_translations', m073], ['074_landing_variant_photos', m074], ['075_broken_stock', m075], ['076_shared_blacklist', m076], ['077_dellal_auto_order', m077], ['078_ad_currency', m078], ['079_cm_tests', m079], ['080_lead_forms', m080], ['081_cm_planner', m081], ['082_social_manager', m082], ['083_ad_issues', m083], ['084_wa_campaigns', m084], ['085_meta_catalog', m085], ['086_tiktok_catalog', m086], ['087_pilot_ads', m087], ['088_dellal_photos', m088], ['089_product_photos', m089], ['090_catalog_results', m090], ['091_partners', m091], ['092_automations', m092], ['093_rename_memory', m093], ['094_landed_costs', m094], ['095_batches', m095], ['096_pos', m096], ['097_making', m097], ['098_pay', m098], ['099_created_by', m099], ['100_photo_pages', m100], ['101_promo_codes', m101], ['102_product_type', m102], ['103_studio', m103], ['104_landing_hd', m104], ['105_montage', m105], ['106_variant_title_ar', m106], ['107_media_name', m107], ['108_landing_visits', m108], ['109_pilot_checks', m109], ['110_guide_photos', m110], ['111_product_ready', m111], ['112_meta_more_events', m112], ['113_audience_phones', m113], ['114_pilot_checks_kpi', m114], ['115_customer_import', m115], ['116_chat_window', m116], ['117_landing_lists', m117], ['118_ad_groups', m118], ['119_ads_tree', m119], ['120_link_use', m120], ['121_visit_events', m121], ['122_depot_alert_label', m122], ['123_inbox', m123], ['124_spy_manual_price', m124], ['125_conf_phone', m125], ['126_taken_at', m126], ['127_stopdesk_gone', m127], ['128_agency_sav', m128], ['129_abandoned_checkout', m129], ['130_order_came', m130], ['131_spy_page_read', m131], ['132_spy_tags', m132], ['133_spy_videos', m133], ['134_rdv', m134], ['135_claims_courier', m135], ['136_reorder_links', m136], ['137_order_faults', m137], ['138_rappel_action', m138], ['139_fee_taken', m139], ['140_ad_links', m140], ['141_pay_takebacks', m141], ['142_spy_per_product', m142], ['143_commune_links', m143], ['144_stock_recounts', m144], ['145_spy_pages', m145], ['146_page_purchase', m146], ['147_zr_swap_ok', m147], ['148_stock_approval', m148], ['149_reorder', m149], ['150_agency_pay_jobs', m150], ['151_agency_charges', m151], ['152_order_managers', m152], ['153_pay_term_void', m153], ['154_pay_history', m154], ['155_phone_checks', m155], ['156_whatsapp_ad_click', m156], ['157_call_recordings', m157], ['158_instagram_history_cleanup', m158], ['159_call_recordings_phone_at', m159], ['160_sav_missing', m160], ['161_meta_comment_notes', m161], ['162_meta_comment_previews', m162], ['163_cm_post_links', m163], ['164_exchange_tickets', m164], ['165_fault_per_ticket', m165],['166_cm_comment_gone', m166],['167_chat_profile', m167],['168_marketing_pay', m168],['169_hook_seen', m169],['170_action_once', m170],['171_svc_leads', m171],['172_upsell_no_swap', m172],['173_phone2_index', m173],['174_atelier_shots', m174],['175_svc_rdv', m175],['176_svc_nego', m176],['177_answer_turns', m177],];

/** Applies migrations not applied yet. `exec` runs a multi-statement SQL script. */
/**
 * Applies the migrations not applied yet, then (unless `legacy`: an old per-shop schema being moved) converts what they
 * made to shared tables (platform/shared.ts): every shop's rows in the same tables, each filtered to its own shop.
 */
export async function migrate(db: Db, exec: (sql: string) => Promise<void>, opts: { legacy?: boolean } = {}): Promise<string[]> {
  await exec('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
  const done = new Set((await db.query<{ name: string }>('SELECT name FROM schema_migrations')).map((r) => r.name));
  const applied: string[] = [];
  for (const [name, sql] of MIGRATIONS) {
    if (done.has(name)) continue;
    await exec(sql);
    await db.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
    applied.push(name);
  }
  if (!opts.legacy) await exec(TENANTIZE_SQL);
  return applied;
}

/** The shared tables' functions and role, then the conversion of anything not converted yet (shop #1 owns the rows already there). */
export const TENANTIZE_SQL = `${SHARED_SQL}
${GRANTS_SQL}
DO $px$ DECLARE p integer := 1; BEGIN
  IF to_regclass('platform.shops') IS NOT NULL THEN
    SELECT coalesce((SELECT id FROM platform.shops WHERE primary_shop ORDER BY id LIMIT 1), 1) INTO p;
  END IF;
  PERFORM public.px_tenantize(p);
END $px$;
${AFTER_SHARED_SQL}`;

// ---------------------------------------------------------------- small helpers
export const num = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));
export const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
export const iso = (v: unknown): string => new Date(v as string).toISOString();
export const isoOrNull = (v: unknown): string | null => (v ? new Date(v as string).toISOString() : null);

/** Builds a WHERE clause step by step with numbered parameters. */
export class Where {
  parts: string[] = [];
  params: unknown[] = [];
  /** add('o.status = ?', v) — each ? becomes the next $n */
  add(sql: string, ...values: unknown[]) {
    let s = sql;
    for (const v of values) {
      this.params.push(v);
      s = s.replace('?', `$${this.params.length}`);
    }
    this.parts.push(s);
    return this;
  }
  /** a parameter placeholder for use in ORDER BY / LIMIT etc. */
  p(v: unknown) {
    this.params.push(v);
    return `$${this.params.length}`;
  }
  get sql() {
    return this.parts.length ? `WHERE ${this.parts.join(' AND ')}` : '';
  }
}

